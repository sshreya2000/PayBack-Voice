import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { NotificationProvider } from '../providers/notification.ts';
import type {
  DealWorkflowStepRecord,
  WorkflowStepStatus,
  WorkflowStepType,
} from '../../src/types/domain.ts';
import { getMerchantReminderScheduleConfig } from './schedulerRunner.ts';

export interface WorkflowStepInput {
  stepType: WorkflowStepType;
  title: string;
  itemSummary?: string;
  scheduledDate?: string | null;
  scheduledTime?: string | null;
  amountRupees?: number | null;
  notes?: string | null;
}

export interface WorkflowEngineStore {
  getMerchantSummary(merchantId: string): Promise<{ storeName: string; ownerUid: string }>;
  listWorkflows(merchantId: string, dealId?: string): Promise<DealWorkflowStepRecord[]>;
  getWorkflow(merchantId: string, stepId: string): Promise<DealWorkflowStepRecord | null>;
  saveWorkflow(merchantId: string, stepId: string, data: Record<string, unknown>): Promise<void>;
  updateWorkflow(merchantId: string, stepId: string, data: Record<string, unknown>): Promise<void>;
  saveReminder(merchantId: string, reminderId: string, data: Record<string, unknown>): Promise<void>;
  updateReminderIfExists(
    merchantId: string,
    reminderId: string,
    data: Record<string, unknown>,
  ): Promise<void>;
  createNotificationLog(merchantId: string, logId: string, data: Record<string, unknown>): Promise<void>;
  createAuditLog(merchantId: string, logId: string, data: Record<string, unknown>): Promise<void>;
  serverTimestamp(): unknown;
}

export function buildWorkflowMilestoneMessage(params: {
  storeName: string;
  customerName: string;
  stepType: WorkflowStepType;
  title: string;
  itemSummary?: string;
  amountPaise: number;
  scheduledDate?: string;
  paymentLinkUrl?: string;
}): string {
  const rupeesText =
    params.amountPaise > 0
      ? `₹${Math.round(params.amountPaise / 100).toLocaleString('en-IN')}`
      : '';
  const dateText = params.scheduledDate || 'today';
  const linkSuffix = params.paymentLinkUrl ? ` Pay via UPI: ${params.paymentLinkUrl}` : '';

  if (params.stepType === 'PAYMENT_ADVANCE') {
    return `Namaste ${params.customerName}, reminder from ${params.storeName} regarding your advance payment${rupeesText ? ` of ${rupeesText}` : ''} (${params.title}) scheduled for ${dateText}.${linkSuffix}`;
  }
  if (params.stepType === 'PAYMENT_BALANCE') {
    return `Namaste ${params.customerName}, reminder from ${params.storeName} regarding your balance payment${rupeesText ? ` of ${rupeesText}` : ''} (${params.title}) due on ${dateText}.${linkSuffix}`;
  }
  if (params.stepType === 'DELIVERY_HANDOVER') {
    const itemNote = params.itemSummary ? ` (${params.itemSummary})` : '';
    return `Namaste ${params.customerName}, update from ${params.storeName}: your scheduled handover/delivery — ${params.title}${itemNote} — is planned for ${dateText}.${linkSuffix}`;
  }
  return `Namaste ${params.customerName}, scheduled follow-up from ${params.storeName}: ${params.title} (${dateText}).${linkSuffix}`;
}

export async function createDealWorkflowSteps(params: {
  store: WorkflowEngineStore;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  steps: WorkflowStepInput[];
  defaultScheduledTimes?: string[];
  notificationChannel?: 'WHATSAPP_MOCK' | 'WHATSAPP_CLOUD';
}): Promise<DealWorkflowStepRecord[]> {
  if (!params.steps.length) return [];

  const merch = await params.store.getMerchantSummary(params.merchantId);
  const storeName = merch.storeName || 'PayBack Voice';
  const defaultTime = params.defaultScheduledTimes?.[0] || '10:00';
  const created: DealWorkflowStepRecord[] = [];
  const safeDealSeg = params.dealId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'deal';

  for (let i = 0; i < params.steps.length; i++) {
    const step = params.steps[i];
    const stepOrder = i + 1;
    const stepId = `wf_${safeDealSeg}_${stepOrder}_${crypto.randomBytes(3).toString('hex')}`;
    const cleanDate =
      typeof step.scheduledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(step.scheduledDate.trim())
        ? step.scheduledDate.trim()
        : '';
    const cleanTime =
      typeof step.scheduledTime === 'string' && /^\d{2}:\d{2}$/.test(step.scheduledTime.trim())
        ? step.scheduledTime.trim()
        : cleanDate
          ? defaultTime
          : '';
    const amountPaise =
      typeof step.amountRupees === 'number' && Number.isFinite(step.amountRupees) && step.amountRupees > 0
        ? Math.round(step.amountRupees * 100)
        : 0;
    const title = String(step.title || 'Agreement Milestone').trim().slice(0, 140);
    const itemSummary = String(step.itemSummary || '').trim().slice(0, 200);
    const notes = String(step.notes || '').trim().slice(0, 300);

    let linkedReminderId = '';
    const status: WorkflowStepStatus = cleanDate ? 'SCHEDULED' : 'PENDING';

    if (cleanDate) {
      linkedReminderId = `wfrem_${stepId}`;
      const scheduledFor = cleanTime ? `${cleanDate}T${cleanTime}` : cleanDate;
      const messagePreview = buildWorkflowMilestoneMessage({
        storeName,
        customerName: params.customerName,
        stepType: step.stepType,
        title,
        itemSummary,
        amountPaise,
        scheduledDate: cleanDate,
      });
      await params.store.saveReminder(params.merchantId, linkedReminderId, {
        merchantId: params.merchantId,
        ownerUid: params.ownerUid || merch.ownerUid || params.merchantId,
        dealId: params.dealId,
        customerId: params.customerId || '',
        customerName: params.customerName.slice(0, 120),
        customerPhone: (params.customerPhone || '').slice(0, 32),
        channel: params.notificationChannel || 'WHATSAPP_MOCK',
        templateName: `WORKFLOW_${step.stepType}`,
        messagePreview: messagePreview.slice(0, 1000),
        scheduledFor,
        status: 'SCHEDULED',
        retryCount: 0,
        lastError: '',
        approvedByUid: params.ownerUid || params.merchantId,
        createdAt: params.store.serverTimestamp(),
        updatedAt: params.store.serverTimestamp(),
      });
    }

    const record: DealWorkflowStepRecord = {
      id: stepId,
      merchantId: params.merchantId,
      ownerUid: params.ownerUid || merch.ownerUid || params.merchantId,
      dealId: params.dealId,
      customerId: params.customerId || '',
      customerName: params.customerName.slice(0, 120),
      customerPhone: (params.customerPhone || '').slice(0, 32),
      stepOrder,
      stepType: step.stepType,
      title,
      itemSummary,
      scheduledDate: cleanDate,
      scheduledTime: cleanTime,
      amountPaise,
      status,
      linkedReminderId,
      notes,
      completedAt: '',
    };

    await params.store.saveWorkflow(params.merchantId, stepId, {
      ...record,
      createdAt: params.store.serverTimestamp(),
      updatedAt: params.store.serverTimestamp(),
    });
    created.push(record);
  }

  const auditId = `aud_${crypto.randomBytes(8).toString('hex')}`;
  await params.store.createAuditLog(params.merchantId, auditId, {
    merchantId: params.merchantId,
    ownerUid: params.ownerUid || params.merchantId,
    actorUid: params.ownerUid || params.merchantId,
    actorEmail: '',
    actorRole: 'MERCHANT_OWNER',
    category: 'DEAL',
    action: 'WORKFLOW_SCHEDULED',
    entityType: 'DealWorkflow',
    entityId: params.dealId,
    summary: `Recorded ${created.length} business workflow milestone(s) for ${params.customerName}.`.slice(
      0,
      500,
    ),
    createdAt: params.store.serverTimestamp(),
  });

  return created;
}

export async function updateWorkflowStep(params: {
  store: WorkflowEngineStore;
  merchantId: string;
  stepId: string;
  status?: WorkflowStepStatus;
  scheduledDate?: string;
  scheduledTime?: string;
  notes?: string;
}): Promise<DealWorkflowStepRecord | null> {
  const existing = await params.store.getWorkflow(params.merchantId, params.stepId);
  if (!existing) return null;

  const nextStatus = params.status || existing.status;
  const nextDate =
    params.scheduledDate !== undefined ? params.scheduledDate.trim() : existing.scheduledDate;
  const nextTime =
    params.scheduledTime !== undefined ? params.scheduledTime.trim() : existing.scheduledTime;
  const nextNotes = params.notes !== undefined ? params.notes.trim().slice(0, 300) : existing.notes;
  const completedAt =
    nextStatus === 'COMPLETED'
      ? existing.completedAt || new Date().toISOString()
      : nextStatus === 'CANCELLED'
        ? existing.completedAt
        : '';

  await params.store.updateWorkflow(params.merchantId, params.stepId, {
    status: nextStatus,
    scheduledDate: nextDate,
    scheduledTime: nextTime,
    notes: nextNotes,
    completedAt,
    updatedAt: params.store.serverTimestamp(),
  });

  if (existing.linkedReminderId) {
    if (nextStatus === 'COMPLETED' || nextStatus === 'CANCELLED') {
      await params.store.updateReminderIfExists(params.merchantId, existing.linkedReminderId, {
        status: nextStatus === 'COMPLETED' ? 'SKIPPED_SETTLED' : 'CANCELLED',
        lastError: `Workflow milestone marked ${nextStatus.toLowerCase()}.`,
        updatedAt: params.store.serverTimestamp(),
      });
    } else if (nextDate) {
      await params.store.updateReminderIfExists(params.merchantId, existing.linkedReminderId, {
        scheduledFor: nextTime ? `${nextDate}T${nextTime}` : nextDate,
        updatedAt: params.store.serverTimestamp(),
      });
    }
  }

  return {
    ...existing,
    status: nextStatus,
    scheduledDate: nextDate,
    scheduledTime: nextTime,
    notes: nextNotes,
    completedAt,
  };
}

export async function notifyWorkflowStepNow(params: {
  store: WorkflowEngineStore;
  notificationProvider: NotificationProvider;
  merchantId: string;
  stepId: string;
  paymentLinkUrl?: string;
}): Promise<{
  step: DealWorkflowStepRecord;
  dispatched: boolean;
  note: string;
}> {
  const existing = await params.store.getWorkflow(params.merchantId, params.stepId);
  if (!existing) {
    throw new Error('Workflow milestone not found.');
  }
  const merch = await params.store.getMerchantSummary(params.merchantId);
  const message = buildWorkflowMilestoneMessage({
    storeName: merch.storeName || 'Our Store',
    customerName: existing.customerName,
    stepType: existing.stepType,
    title: existing.title,
    itemSummary: existing.itemSummary,
    amountPaise: existing.amountPaise,
    scheduledDate: existing.scheduledDate,
    paymentLinkUrl: params.paymentLinkUrl,
  });

  const amountRupees = existing.amountPaise > 0 ? Math.round(existing.amountPaise / 100) : 0;
  const amountText = amountRupees > 0 ? `₹${amountRupees.toLocaleString('en-IN')}` : undefined;
  const isPaymentStep =
    existing.stepType === 'PAYMENT_ADVANCE' || existing.stepType === 'PAYMENT_BALANCE';

  const dispatchRes = await params.notificationProvider.dispatch({
    recipientPhone: existing.customerPhone,
    customerName: existing.customerName,
    eventType: isPaymentStep ? 'PAYMENT_REMINDER' : 'DEAL_CONFIRMATION',
    messageBody: message,
    paymentLinkUrl: params.paymentLinkUrl,
    amountText,
  });

  const notifId = `ntf_${crypto.randomBytes(6).toString('hex')}`;
  await params.store.createNotificationLog(params.merchantId, notifId, {
    merchantId: params.merchantId,
    ownerUid: existing.ownerUid || params.merchantId,
    dealId: existing.dealId,
    customerName: existing.customerName,
    recipientPhone: existing.customerPhone.slice(0, 32),
    channel: dispatchRes.channel === 'WHATSAPP_CLOUD' ? 'WHATSAPP_CLOUD' : 'WHATSAPP_MOCK',
    eventType: isPaymentStep ? 'PAYMENT_REMINDER' : 'DEAL_CONFIRMATION',
    messageBody: message.slice(0, 1200),
    providerMode: dispatchRes.providerMode,
    deliveryState: dispatchRes.deliveryState,
    providerMessageId: (dispatchRes.providerMessageId || '').slice(0, 128),
    createdAt: params.store.serverTimestamp(),
    updatedAt: params.store.serverTimestamp(),
  });

  const dispatched = dispatchRes.deliveryState === 'ACCEPTED_BY_PROVIDER';
  const nextStatus: WorkflowStepStatus =
    dispatched && existing.status !== 'COMPLETED' ? 'NOTIFIED' : existing.status;

  if (nextStatus !== existing.status) {
    await params.store.updateWorkflow(params.merchantId, existing.id, {
      status: nextStatus,
      updatedAt: params.store.serverTimestamp(),
    });
  }

  return {
    step: { ...existing, status: nextStatus },
    dispatched,
    note: dispatchRes.note,
  };
}

export function createAdminFirestoreWorkflowStore(
  adminDb: Firestore,
  serverTimestampFn: () => unknown,
): WorkflowEngineStore {
  return {
    serverTimestamp: serverTimestampFn,
    async getMerchantSummary(merchantId: string) {
      const snap = await adminDb.collection('merchants').doc(merchantId).get();
      const d = snap.exists ? snap.data() || {} : {};
      return {
        storeName: String(d.storeName || 'Our Store'),
        ownerUid: String(d.ownerUid || merchantId),
      };
    },
    async listWorkflows(merchantId: string, dealId?: string) {
      const col = adminDb.collection('merchants').doc(merchantId).collection('workflows');
      const snap = dealId ? await col.where('dealId', '==', dealId).get() : await col.get();
      return snap.docs
        .map((docSnap) => {
          const d = docSnap.data() || {};
          return {
            id: docSnap.id,
            merchantId: String(d.merchantId || merchantId),
            ownerUid: String(d.ownerUid || merchantId),
            dealId: String(d.dealId || ''),
            customerId: String(d.customerId || ''),
            customerName: String(d.customerName || ''),
            customerPhone: String(d.customerPhone || ''),
            stepOrder: Number(d.stepOrder || 1),
            stepType: (String(d.stepType || 'OTHER') as WorkflowStepType),
            title: String(d.title || ''),
            itemSummary: String(d.itemSummary || ''),
            scheduledDate: String(d.scheduledDate || ''),
            scheduledTime: String(d.scheduledTime || ''),
            amountPaise: Number(d.amountPaise || 0),
            status: (String(d.status || 'PENDING') as WorkflowStepStatus),
            linkedReminderId: String(d.linkedReminderId || ''),
            notes: String(d.notes || ''),
            completedAt: String(d.completedAt || ''),
          };
        })
        .sort((a, b) => {
          if (a.dealId !== b.dealId) return a.dealId.localeCompare(b.dealId);
          return a.stepOrder - b.stepOrder;
        });
    },
    async getWorkflow(merchantId: string, stepId: string) {
      const snap = await adminDb
        .collection('merchants')
        .doc(merchantId)
        .collection('workflows')
        .doc(stepId)
        .get();
      if (!snap.exists) return null;
      const d = snap.data() || {};
      return {
        id: snap.id,
        merchantId: String(d.merchantId || merchantId),
        ownerUid: String(d.ownerUid || merchantId),
        dealId: String(d.dealId || ''),
        customerId: String(d.customerId || ''),
        customerName: String(d.customerName || ''),
        customerPhone: String(d.customerPhone || ''),
        stepOrder: Number(d.stepOrder || 1),
        stepType: String(d.stepType || 'OTHER') as WorkflowStepType,
        title: String(d.title || ''),
        itemSummary: String(d.itemSummary || ''),
        scheduledDate: String(d.scheduledDate || ''),
        scheduledTime: String(d.scheduledTime || ''),
        amountPaise: Number(d.amountPaise || 0),
        status: String(d.status || 'PENDING') as WorkflowStepStatus,
        linkedReminderId: String(d.linkedReminderId || ''),
        notes: String(d.notes || ''),
        completedAt: String(d.completedAt || ''),
      };
    },
    async saveWorkflow(merchantId: string, stepId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('workflows').doc(stepId).set(data);
    },
    async updateWorkflow(merchantId: string, stepId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('workflows').doc(stepId).update(data);
    },
    async saveReminder(merchantId: string, reminderId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('reminders').doc(reminderId).set(data);
    },
    async updateReminderIfExists(merchantId: string, reminderId: string, data: Record<string, unknown>) {
      const ref = adminDb.collection('merchants').doc(merchantId).collection('reminders').doc(reminderId);
      const snap = await ref.get();
      if (snap.exists) {
        await ref.update(data);
      }
    },
    async createNotificationLog(merchantId: string, logId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('notifications').doc(logId).set(data);
    },
    async createAuditLog(merchantId: string, logId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('auditLogs').doc(logId).set(data);
    },
  };
}

export { getMerchantReminderScheduleConfig };
