import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  getMerchantReminderScheduleConfig,
  runDueRemindersTick,
  saveMerchantReminderScheduleConfig,
  syncAutoDueRemindersForMerchant,
} from '../services/schedulerRunner.ts';
import {
  createDealWorkflowSteps,
  notifyWorkflowStepNow,
  updateWorkflowStep,
} from '../services/workflowEngine.ts';

const notificationSchema = z.object({
  recipientPhone: z.string().max(32).optional(),
  recipientEmail: z.string().max(160).optional(),
  telegramChatId: z.string().max(64).optional(),
  customerName: z.string().min(1).max(120),
  eventType: z.enum([
    'PAYMENT_LINK',
    'PAYMENT_REMINDER',
    'DEAL_CONFIRMATION',
    'PAYMENT_RECEIPT',
    'REMINDER_CANCELLED',
  ]),
  subject: z.string().max(200).optional(),
  messageBody: z.string().min(1).max(1200),
  paymentLinkUrl: z.string().max(500).optional(),
  amountText: z.string().max(80).optional(),
});

const scheduleConfigSchema = z.object({
  enabled: z.boolean().default(true),
  daysBeforeDue: z.number().int().min(0).max(14).default(2),
  scheduledTimes: z
    .array(z.string().regex(/^\d{1,2}:\d{2}$/))
    .min(1)
    .max(8),
});

const workflowFromDealSchema = z.object({
  dealId: z.string().min(1).max(128),
  customerId: z.string().max(128).optional().default(''),
  customerName: z.string().min(1).max(120),
  customerPhone: z.string().max(32).optional().default(''),
  steps: z
    .array(
      z.object({
        stepType: z.enum(['PAYMENT_ADVANCE', 'PAYMENT_BALANCE', 'DELIVERY_HANDOVER', 'FOLLOW_UP', 'OTHER']),
        title: z.string().trim().min(1).max(140),
        itemSummary: z.string().trim().max(200).optional(),
        scheduledDate: z.string().max(32).nullable().optional(),
        scheduledTime: z.string().max(10).nullable().optional(),
        amountRupees: z.number().nonnegative().nullable().optional(),
        notes: z.string().max(300).nullable().optional(),
      }),
    )
    .min(1)
    .max(12),
});

const workflowPatchSchema = z.object({
  status: z.enum(['PENDING', 'SCHEDULED', 'NOTIFIED', 'COMPLETED', 'CANCELLED']).optional(),
  scheduledDate: z.string().max(32).optional(),
  scheduledTime: z.string().max(10).optional(),
  notes: z.string().max(300).optional(),
});

export function createReminderAndWorkflowRouter(container: AppContainer): Router {
  const router = Router();
  const {
    providers,
    adminAuth,
    adminDb,
    schedulerStore,
    workflowStore,
    requireAuth,
    serverTimestamp,
    getNotificationChannel,
  } = container;

  router.post('/api/v1/notifications/dispatch', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = notificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid notification dispatch request.', details: parsed.error.flatten() });
      return;
    }
    const result = await providers.notification.dispatch(parsed.data);
    res.json(result);
  });

  router.post('/api/v1/internal/reminders/run', async (req: Request, res: Response) => {
    const configuredSecret = (process.env.CLOUD_SCHEDULER_SECRET || '').trim();
    const providedSecret = String(req.headers['x-scheduler-secret'] || '').trim();
    if (configuredSecret) {
      const a = Buffer.from(configuredSecret, 'utf8');
      const b = Buffer.from(providedSecret, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Unauthorized: invalid scheduler secret.' });
        return;
      }
    } else {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        res.status(401).json({
          error: 'Unauthorized: configure CLOUD_SCHEDULER_SECRET or pass Bearer OIDC/Firebase token.',
        });
        return;
      }
      try {
        await adminAuth.verifyIdToken(authHeader.slice('Bearer '.length).trim());
      } catch {
        res.status(401).json({ error: 'Unauthorized: invalid scheduler token.' });
        return;
      }
    }

    try {
      const summary = await runDueRemindersTick({
        store: schedulerStore,
        notificationProvider: providers.notification,
      });
      res.json({ status: 'OK', ...summary });
    } catch (err: unknown) {
      console.error('Cloud Scheduler reminder run failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run scheduled reminders.',
      });
    }
  });

  router.get('/api/v1/reminders/schedule-config', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const cfg = await getMerchantReminderScheduleConfig(adminDb, req.user!.uid);
      const merchants = await schedulerStore.listMerchants(req.user!.uid);
      let synced = { createdCount: 0, removedCount: 0 };
      if (merchants[0]) {
        synced = await syncAutoDueRemindersForMerchant({
          store: schedulerStore,
          merchant: merchants[0],
          notificationChannel: getNotificationChannel(),
        });
      }
      res.json({ ...cfg, synced });
    } catch (err: unknown) {
      console.error('Failed to read reminder schedule config:', err);
      res.status(500).json({ error: 'Failed to load reminder schedule configuration.' });
    }
  });

  router.put('/api/v1/reminders/schedule-config', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = scheduleConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid reminder schedule configuration.',
        details: parsed.error.flatten(),
      });
      return;
    }
    try {
      const saved = await saveMerchantReminderScheduleConfig(
        adminDb,
        req.user!.uid,
        parsed.data,
        serverTimestamp,
      );
      const merchants = await schedulerStore.listMerchants(req.user!.uid);
      let synced = { createdCount: 0, removedCount: 0 };
      if (merchants[0]) {
        synced = await syncAutoDueRemindersForMerchant({
          store: schedulerStore,
          merchant: merchants[0],
          notificationChannel: getNotificationChannel(),
        });
      }
      if (saved.enabled) {
        void runDueRemindersTick({
          store: schedulerStore,
          notificationProvider: providers.notification,
          merchantId: req.user!.uid,
        }).catch((err) => console.error('Immediate auto-reminder sync after schedule save failed:', err));
      }
      res.json({ ...saved, synced });
    } catch (err: unknown) {
      console.error('Failed to save reminder schedule config:', err);
      res.status(500).json({ error: 'Failed to save reminder schedule configuration.' });
    }
  });

  router.post('/api/v1/reminders/run-due', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const ignoreQuietHours = Boolean(req.body?.ignoreQuietHours);
      const ignoreScheduledDate = Boolean(req.body?.ignoreScheduledDate);
      const reminderId =
        typeof req.body?.reminderId === 'string' && req.body.reminderId.trim()
          ? req.body.reminderId.trim()
          : undefined;
      const summary = await runDueRemindersTick({
        store: schedulerStore,
        notificationProvider: providers.notification,
        merchantId: req.user!.uid,
        reminderId,
        ignoreQuietHours,
        ignoreScheduledDate,
      });
      res.json({ status: 'OK', ...summary });
    } catch (err: unknown) {
      console.error('Merchant reminder tick failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process due reminders.',
      });
    }
  });

  router.get('/api/v1/workflows', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const dealId =
        typeof req.query.dealId === 'string' && req.query.dealId.trim()
          ? req.query.dealId.trim()
          : undefined;
      const steps = await workflowStore.listWorkflows(req.user!.uid, dealId);
      res.json({ steps });
    } catch (err: unknown) {
      console.error('Failed to list business workflows:', err);
      res.status(500).json({ error: 'Failed to load business workflows.' });
    }
  });

  router.post('/api/v1/workflows/from-deal', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = workflowFromDealSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid business workflow payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const scheduleCfg = await getMerchantReminderScheduleConfig(adminDb, req.user!.uid);
      const created = await createDealWorkflowSteps({
        store: workflowStore,
        merchantId: req.user!.uid,
        ownerUid: req.user!.uid,
        dealId: parsed.data.dealId,
        customerId: parsed.data.customerId,
        customerName: parsed.data.customerName,
        customerPhone: parsed.data.customerPhone,
        steps: parsed.data.steps,
        defaultScheduledTimes: scheduleCfg.scheduledTimes,
        notificationChannel: getNotificationChannel(),
      });
      res.status(201).json({ steps: created });
    } catch (err: unknown) {
      console.error('Failed to create business workflow steps:', err);
      res.status(500).json({ error: 'Failed to create scheduled business workflows.' });
    }
  });

  router.patch('/api/v1/workflows/:stepId', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = workflowPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid workflow update payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const updated = await updateWorkflowStep({
        store: workflowStore,
        merchantId: req.user!.uid,
        stepId: String(req.params.stepId || ''),
        ...parsed.data,
      });
      if (!updated) {
        res.status(404).json({ error: 'Workflow step not found.' });
        return;
      }
      res.json({ step: updated });
    } catch (err: unknown) {
      console.error('Failed to update workflow step:', err);
      res.status(500).json({ error: 'Failed to update workflow milestone.' });
    }
  });

  router.post('/api/v1/workflows/:stepId/notify', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const stepId = String(req.params.stepId || '');
      const existing = await workflowStore.getWorkflow(req.user!.uid, stepId);
      if (!existing) {
        res.status(404).json({ error: 'Workflow step not found.' });
        return;
      }
      const activeLink = existing.dealId
        ? await schedulerStore.getLatestActivePaymentLink?.(req.user!.uid, existing.dealId)
        : null;
      const result = await notifyWorkflowStepNow({
        store: workflowStore,
        notificationProvider: providers.notification,
        merchantId: req.user!.uid,
        stepId,
        paymentLinkUrl: activeLink?.paymentLinkUrl,
      });
      res.json(result);
    } catch (err: unknown) {
      console.error('Failed to notify workflow milestone:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to notify workflow milestone.',
      });
    }
  });

  return router;
}
