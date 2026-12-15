import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { NotificationProvider } from '../providers/notification.ts';

export interface SchedulerReminderRecord {
  id: string;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  templateName?: string;
  messagePreview: string;
  scheduledFor: string;
  status: string;
  retryCount: number;
}

export interface SchedulerDealRecord {
  id: string;
  status: string;
  outstandingPaise: number;
  customerPhone?: string;
}

export interface SchedulerCustomerRecord {
  id: string;
  optedOutReminders: boolean;
}

export interface SchedulerMerchantRecord {
  id: string;
  ownerUid: string;
  storeName?: string;
  timezone: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  autoRemindersEnabled: boolean;
}

export interface AutoReminderScheduleConfig {
  enabled: boolean;
  daysBeforeDue: number;
  scheduledTimes: string[];
}

export interface SchedulerAutoDueDealRecord {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  productName: string;
  outstandingPaise: number;
  paymentDueDate: string;
  status: string;
}

export interface SchedulerStore {
  listMerchants(merchantId?: string): Promise<SchedulerMerchantRecord[]>;
  listRunnableReminders(merchantId: string, reminderId?: string): Promise<SchedulerReminderRecord[]>;
  getDeal(merchantId: string, dealId: string): Promise<SchedulerDealRecord | null>;
  getLatestActivePaymentLink?(
    merchantId: string,
    dealId: string,
  ): Promise<{ paymentLinkUrl: string; amountPaise: number } | null>;
  getScheduleConfig?(merchantId: string): Promise<Partial<AutoReminderScheduleConfig> | null>;
  listAutoDueDeals?(merchantId: string): Promise<SchedulerAutoDueDealRecord[]>;
  ensureReminderIfAbsent?(
    merchantId: string,
    reminderId: string,
    data: Record<string, unknown>,
  ): Promise<boolean>;
  deleteReminderIfStillScheduled?(merchantId: string, reminderId: string): Promise<boolean>;
  markWorkflowNotified?(merchantId: string, stepId: string): Promise<void>;
  getCustomer(merchantId: string, customerId: string): Promise<SchedulerCustomerRecord | null>;
  updateReminder(merchantId: string, reminderId: string, data: Record<string, unknown>): Promise<void>;
  createNotificationLog(merchantId: string, logId: string, data: Record<string, unknown>): Promise<void>;
  createAuditLog(merchantId: string, logId: string, data: Record<string, unknown>): Promise<void>;
  serverTimestamp(): unknown;
}

export interface SchedulerRunSummary {
  merchantsChecked: number;
  processed: number;
  dispatched: number;
  skippedSettled: number;
  cancelledOptOut: number;
  deferredQuietHours: number;
  deferredFutureDate: number;
  failed: number;
  lastError?: string;
}

function parseMinutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export const DEFAULT_AUTO_REMINDER_TIMES = ['10:00', '18:00'];

export function normalizeScheduleConfig(
  raw?: Partial<AutoReminderScheduleConfig> | null,
): AutoReminderScheduleConfig {
  const enabled = raw?.enabled !== false;
  const rawDays = Number(raw?.daysBeforeDue);
  const daysBeforeDue =
    Number.isFinite(rawDays) && rawDays >= 0 ? Math.min(14, Math.trunc(rawDays)) : 2;
  const normalizedTimes = Array.from(
    new Set(
      (Array.isArray(raw?.scheduledTimes) ? raw.scheduledTimes : DEFAULT_AUTO_REMINDER_TIMES)
        .map((t) => {
          const mins = parseMinutes(String(t || ''));
          if (mins === null) return null;
          const h = String(Math.floor(mins / 60)).padStart(2, '0');
          const m = String(mins % 60).padStart(2, '0');
          return `${h}:${m}`;
        })
        .filter((t): t is string => Boolean(t)),
    ),
  )
    .sort()
    .slice(0, 8);

  return {
    enabled,
    daysBeforeDue,
    scheduledTimes: normalizedTimes.length > 0 ? normalizedTimes : [...DEFAULT_AUTO_REMINDER_TIMES],
  };
}

export function getDateIsoInTimezone(timezone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Kolkata' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  }
}

export function getTimeHHmmInTimezone(timezone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  }
}

export function diffDaysIso(fromDateIso: string, toDateIso: string): number | null {
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((fromDateIso || '').trim());
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((toDateIso || '').trim());
  if (!fromMatch || !toMatch) return null;
  const fromUtc = Date.UTC(Number(fromMatch[1]), Number(fromMatch[2]) - 1, Number(fromMatch[3]));
  const toUtc = Date.UTC(Number(toMatch[1]), Number(toMatch[2]) - 1, Number(toMatch[3]));
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

export function isReminderDueNow(
  scheduledFor: string,
  todayIso: string,
  currentHHmm: string,
): boolean {
  const raw = (scheduledFor || '').trim();
  if (!raw) return true;
  const datePart = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return true;
  if (datePart > todayIso) return false;
  if (datePart < todayIso) return true;
  const timeMatch = /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ](\d{2}:\d{2})/.exec(raw);
  if (timeMatch && timeMatch[1] > currentHHmm) {
    return false;
  }
  return true;
}

export function isWithinQuietHours(
  quietStart: string,
  quietEnd: string,
  timezone: string,
  now: Date = new Date(),
): boolean {
  const startMin = parseMinutes(quietStart);
  const endMin = parseMinutes(quietEnd);
  if (startMin === null || endMin === null || startMin === endMin) {
    return false;
  }

  let hhmmStr = getTimeHHmmInTimezone(timezone, now);

  const curMin = parseMinutes(hhmmStr);
  if (curMin === null) return false;

  if (startMin > endMin) {
    // Overnight quiet hours (e.g. 21:00 -> 09:00)
    return curMin >= startMin || curMin < endMin;
  }
  return curMin >= startMin && curMin < endMin;
}

export async function syncAutoDueRemindersForMerchant(params: {
  store: SchedulerStore;
  merchant: SchedulerMerchantRecord;
  notificationChannel: 'WHATSAPP_CLOUD' | 'WHATSAPP_MOCK';
  now?: Date;
}): Promise<{ createdCount: number; removedCount: number }> {
  const { store, merchant } = params;
  const now = params.now ?? new Date();
  if (!store.listAutoDueDeals || !store.ensureReminderIfAbsent) {
    return { createdCount: 0, removedCount: 0 };
  }

  const todayIso = getDateIsoInTimezone(merchant.timezone, now);
  const compactDate = todayIso.replace(/-/g, '');
  const scheduleConfig = normalizeScheduleConfig(
    store.getScheduleConfig ? await store.getScheduleConfig(merchant.id) : null,
  );

  const desiredTodayIds = new Set<string>();
  let createdCount = 0;

  if (merchant.autoRemindersEnabled !== false && scheduleConfig.enabled) {
    const dueDeals = await store.listAutoDueDeals(merchant.id);
    for (const deal of dueDeals) {
      if (
        deal.outstandingPaise <= 0 ||
        !['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(deal.status)
      ) {
        continue;
      }
      const daysUntilDue = diffDaysIso(todayIso, deal.paymentDueDate);
      if (daysUntilDue === null || daysUntilDue < 0 || daysUntilDue > scheduleConfig.daysBeforeDue) {
        continue;
      }
      const cust = deal.customerId ? await store.getCustomer(merchant.id, deal.customerId) : null;
      if (cust?.optedOutReminders) continue;

      const rupeesStr = `₹${Math.round(deal.outstandingPaise / 100).toLocaleString('en-IN')}`;
      const duePhrase =
        daysUntilDue === 0
          ? 'is due today'
          : daysUntilDue === 1
            ? 'is due tomorrow'
            : `is due in ${daysUntilDue} days (${deal.paymentDueDate})`;
      const storeLabel = merchant.storeName || 'our store';
      const messagePreview = `Namaste ${deal.customerName}, gentle reminder that your balance of ${rupeesStr} for ${deal.productName} with ${storeLabel} ${duePhrase}.`;
      const safeDealSegment = deal.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'deal';

      for (const hhmm of scheduleConfig.scheduledTimes) {
        const reminderId = `auto_${safeDealSegment}_${compactDate}_${hhmm.replace(':', '')}`;
        desiredTodayIds.add(reminderId);
        const created = await store.ensureReminderIfAbsent(merchant.id, reminderId, {
          merchantId: merchant.id,
          ownerUid: merchant.ownerUid || merchant.id,
          dealId: deal.id,
          customerId: deal.customerId || '',
          customerName: deal.customerName.slice(0, 120),
          customerPhone: (deal.customerPhone || '').slice(0, 32),
          channel: params.notificationChannel,
          templateName: daysUntilDue === 0 ? 'DUE_TODAY_AUTO' : 'DUE_SOON_AUTO',
          messagePreview: messagePreview.slice(0, 1000),
          scheduledFor: `${todayIso}T${hhmm}`,
          status: 'SCHEDULED',
          retryCount: 0,
          lastError: '',
          approvedByUid: merchant.ownerUid || merchant.id,
          createdAt: store.serverTimestamp(),
          updatedAt: store.serverTimestamp(),
        });
        if (created) createdCount += 1;
      }
    }
  }

  let removedCount = 0;
  if (store.deleteReminderIfStillScheduled) {
    const runnable = await store.listRunnableReminders(merchant.id);
    for (const rem of runnable) {
      if (rem.status !== 'SCHEDULED' || !rem.id.startsWith('auto_')) continue;
      const belongsToToday = rem.scheduledFor.slice(0, 10) === todayIso || rem.id.includes(`_${compactDate}_`);
      if (!scheduleConfig.enabled || merchant.autoRemindersEnabled === false || (belongsToToday && !desiredTodayIds.has(rem.id))) {
        const removed = await store.deleteReminderIfStillScheduled(merchant.id, rem.id);
        if (removed) removedCount += 1;
      }
    }
  }

  return { createdCount, removedCount };
}

export async function runDueRemindersTick(params: {
  store: SchedulerStore;
  notificationProvider: NotificationProvider;
  merchantId?: string;
  reminderId?: string;
  ignoreQuietHours?: boolean;
  ignoreScheduledDate?: boolean;
  now?: Date;
}): Promise<SchedulerRunSummary> {
  const now = params.now ?? new Date();
  const summary: SchedulerRunSummary = {
    merchantsChecked: 0,
    processed: 0,
    dispatched: 0,
    skippedSettled: 0,
    cancelledOptOut: 0,
    deferredQuietHours: 0,
    deferredFutureDate: 0,
    failed: 0,
  };

  const merchants = await params.store.listMerchants(params.merchantId);
  summary.merchantsChecked = merchants.length;

  for (const merchant of merchants) {
    if (!merchant.autoRemindersEnabled && !params.merchantId) {
      continue;
    }

    const todayIso = getDateIsoInTimezone(merchant.timezone, now);
    const currentHHmm = getTimeHHmmInTimezone(merchant.timezone, now);

    if (!params.reminderId) {
      await syncAutoDueRemindersForMerchant({
        store: params.store,
        merchant,
        notificationChannel:
          params.notificationProvider.providerName === 'WHATSAPP_CLOUD'
            ? 'WHATSAPP_CLOUD'
            : 'WHATSAPP_MOCK',
        now,
      });
    }

    const allRunnable = await params.store.listRunnableReminders(merchant.id, params.reminderId);
    const reminders = params.reminderId
      ? allRunnable.filter((r) => r.id === params.reminderId)
      : allRunnable;
    if (reminders.length === 0) continue;

    const quietNow =
      !params.ignoreQuietHours &&
      isWithinQuietHours(merchant.quietHoursStart, merchant.quietHoursEnd, merchant.timezone, now);

    let merchantSent = 0;
    let merchantSkipped = 0;

    for (const rem of reminders) {
      summary.processed += 1;

      if (!params.ignoreScheduledDate && !isReminderDueNow(rem.scheduledFor, todayIso, currentHHmm)) {
        summary.deferredFutureDate += 1;
        continue;
      }

      const deal = await params.store.getDeal(merchant.id, rem.dealId);
      const isNonPaymentMilestone =
        rem.templateName === 'WORKFLOW_DELIVERY_HANDOVER' ||
        rem.templateName === 'WORKFLOW_FOLLOW_UP' ||
        rem.templateName === 'WORKFLOW_OTHER';
      const isSettledOrClosed =
        !deal ||
        ['CANCELLED', 'REJECTED'].includes(deal.status) ||
        (!isNonPaymentMilestone && (deal.outstandingPaise <= 0 || deal.status === 'COMPLETED'));

      if (!deal || isSettledOrClosed) {
        await params.store.updateReminder(merchant.id, rem.id, {
          status: 'SKIPPED_SETTLED',
          lastError: 'Skipped automatically: deal already settled or closed.',
          updatedAt: params.store.serverTimestamp(),
        });
        summary.skippedSettled += 1;
        merchantSkipped += 1;
        continue;
      }

      const customer = rem.customerId
        ? await params.store.getCustomer(merchant.id, rem.customerId)
        : null;
      if (customer?.optedOutReminders) {
        await params.store.updateReminder(merchant.id, rem.id, {
          status: 'CANCELLED',
          lastError: 'Cancelled automatically: customer opted out of reminders.',
          updatedAt: params.store.serverTimestamp(),
        });
        summary.cancelledOptOut += 1;
        merchantSkipped += 1;
        continue;
      }

      if (quietNow) {
        summary.deferredQuietHours += 1;
        continue;
      }

      const recipientPhone = rem.customerPhone || deal.customerPhone || '';
      const activeLink = params.store.getLatestActivePaymentLink
        ? await params.store.getLatestActivePaymentLink(merchant.id, rem.dealId)
        : null;
      const effectiveMessage =
        activeLink?.paymentLinkUrl && !rem.messagePreview.includes('http')
          ? `${rem.messagePreview} Pay via UPI: ${activeLink.paymentLinkUrl}`
          : rem.messagePreview;
      const amountRupees = Math.round((activeLink?.amountPaise ?? deal.outstandingPaise) / 100);
      const amountText = amountRupees > 0 ? `₹${amountRupees.toLocaleString('en-IN')}` : undefined;

      try {
        const dispatchRes = await params.notificationProvider.dispatch({
          recipientPhone,
          customerName: rem.customerName,
          eventType: 'PAYMENT_REMINDER',
          messageBody: effectiveMessage,
          paymentLinkUrl: activeLink?.paymentLinkUrl,
          amountText,
        });

        const notifId = `ntf_${crypto.randomBytes(6).toString('hex')}`;
        const ownerUid = rem.ownerUid || merchant.ownerUid || merchant.id;
        await params.store.createNotificationLog(merchant.id, notifId, {
          merchantId: merchant.id,
          ownerUid,
          dealId: rem.dealId,
          customerName: rem.customerName,
          recipientPhone: recipientPhone.slice(0, 32),
          channel: dispatchRes.channel === 'WHATSAPP_CLOUD' ? 'WHATSAPP_CLOUD' : 'WHATSAPP_MOCK',
          eventType: 'PAYMENT_REMINDER',
          messageBody: effectiveMessage.slice(0, 1200),
          providerMode: dispatchRes.providerMode,
          deliveryState: dispatchRes.deliveryState,
          providerMessageId: (dispatchRes.providerMessageId || '').slice(0, 128),
          createdAt: params.store.serverTimestamp(),
          updatedAt: params.store.serverTimestamp(),
        });

        if (dispatchRes.deliveryState === 'FAILED') {
          const errNote = (dispatchRes.note || 'Notification provider failed').slice(0, 300);
          await params.store.updateReminder(merchant.id, rem.id, {
            status: 'FAILED',
            retryCount: Math.min(5, (rem.retryCount || 0) + 1),
            lastError: errNote,
            updatedAt: params.store.serverTimestamp(),
          });
          summary.failed += 1;
          summary.lastError = errNote;
        } else {
          await params.store.updateReminder(merchant.id, rem.id, {
            status: 'ACCEPTED_BY_PROVIDER',
            lastError: '',
            updatedAt: params.store.serverTimestamp(),
          });
          if (rem.id.startsWith('wfrem_') && params.store.markWorkflowNotified) {
            await params.store.markWorkflowNotified(merchant.id, rem.id.slice('wfrem_'.length));
          }
          summary.dispatched += 1;
          merchantSent += 1;
        }
      } catch (err: unknown) {
        const errNote = (err instanceof Error ? err.message : 'Notification dispatch failed').slice(0, 300);
        await params.store.updateReminder(merchant.id, rem.id, {
          status: 'FAILED',
          retryCount: Math.min(5, (rem.retryCount || 0) + 1),
          lastError: errNote,
          updatedAt: params.store.serverTimestamp(),
        });
        summary.failed += 1;
        summary.lastError = errNote;
      }
    }

    if (merchantSent > 0 || merchantSkipped > 0) {
      const logId = `aud_${crypto.randomBytes(8).toString('hex')}`;
      const ownerUid = merchant.ownerUid || merchant.id;
      await params.store.createAuditLog(merchant.id, logId, {
        merchantId: merchant.id,
        ownerUid,
        actorUid: ownerUid,
        actorEmail: '',
        actorRole: 'CLOUD_SCHEDULER',
        category: 'OUTBOX',
        action: 'CLOUD_SCHEDULER_REMINDER_RUN',
        entityType: 'ReminderOutbox',
        entityId: merchant.id,
        summary: `Cloud Scheduler tick: ${merchantSent} dispatched via ${params.notificationProvider.providerName}, ${merchantSkipped} skipped (settled/opt-out).`.slice(
          0,
          500,
        ),
        createdAt: params.store.serverTimestamp(),
      });
    }
  }

  return summary;
}

export async function getMerchantReminderScheduleConfig(
  adminDb: Firestore,
  merchantId: string,
): Promise<AutoReminderScheduleConfig> {
  const snap = await adminDb
    .collection('merchants')
    .doc(merchantId)
    .collection('automationConfig')
    .doc('reminders')
    .get();
  return normalizeScheduleConfig(snap.exists ? (snap.data() as Partial<AutoReminderScheduleConfig>) : null);
}

export async function saveMerchantReminderScheduleConfig(
  adminDb: Firestore,
  merchantId: string,
  raw: Partial<AutoReminderScheduleConfig>,
  serverTimestampFn: () => unknown,
): Promise<AutoReminderScheduleConfig> {
  const normalized = normalizeScheduleConfig(raw);
  await adminDb
    .collection('merchants')
    .doc(merchantId)
    .collection('automationConfig')
    .doc('reminders')
    .set(
      {
        ...normalized,
        updatedAt: serverTimestampFn(),
      },
      { merge: true },
    );
  return normalized;
}

export function createAdminFirestoreSchedulerStore(
  adminDb: Firestore,
  serverTimestampFn: () => unknown,
): SchedulerStore {
  return {
    serverTimestamp: serverTimestampFn,
    async listMerchants(merchantId?: string) {
      if (merchantId) {
        const snap = await adminDb.collection('merchants').doc(merchantId).get();
        if (!snap.exists) return [];
        const d = snap.data() || {};
        return [
          {
            id: snap.id,
            ownerUid: String(d.ownerUid || snap.id),
            storeName: String(d.storeName || 'PayBack Voice'),
            timezone: String(d.timezone || 'Asia/Kolkata'),
            quietHoursStart: String(d.quietHoursStart || '21:00'),
            quietHoursEnd: String(d.quietHoursEnd || '09:00'),
            autoRemindersEnabled: d.autoRemindersEnabled !== false,
          },
        ];
      }
      const snap = await adminDb.collection('merchants').get();
      return snap.docs.map((docSnap) => {
        const d = docSnap.data() || {};
        return {
          id: docSnap.id,
          ownerUid: String(d.ownerUid || docSnap.id),
          storeName: String(d.storeName || 'Our Store'),
          timezone: String(d.timezone || 'Asia/Kolkata'),
          quietHoursStart: String(d.quietHoursStart || '21:00'),
          quietHoursEnd: String(d.quietHoursEnd || '09:00'),
          autoRemindersEnabled: d.autoRemindersEnabled !== false,
        };
      });
    },
    async getScheduleConfig(merchantId: string) {
      return getMerchantReminderScheduleConfig(adminDb, merchantId);
    },
    async listAutoDueDeals(merchantId: string) {
      const snap = await adminDb.collection('merchants').doc(merchantId).collection('deals').get();
      return snap.docs
        .map((docSnap) => {
          const d = docSnap.data() || {};
          return {
            id: docSnap.id,
            customerId: String(d.customerId || ''),
            customerName: String(d.customerName || 'Customer'),
            customerPhone: typeof d.customerPhone === 'string' ? d.customerPhone : '',
            productName: String(d.productName || 'Order'),
            outstandingPaise: Number(d.outstandingPaise || 0),
            paymentDueDate: String(d.paymentDueDate || '').trim(),
            status: String(d.status || ''),
          };
        })
        .filter(
          (d) =>
            d.outstandingPaise > 0 &&
            Boolean(d.paymentDueDate) &&
            ['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(d.status),
        );
    },
    async ensureReminderIfAbsent(merchantId: string, reminderId: string, data: Record<string, unknown>) {
      const ref = adminDb.collection('merchants').doc(merchantId).collection('reminders').doc(reminderId);
      const existing = await ref.get();
      if (existing.exists) return false;
      await ref.set(data);
      return true;
    },
    async deleteReminderIfStillScheduled(merchantId: string, reminderId: string) {
      const ref = adminDb.collection('merchants').doc(merchantId).collection('reminders').doc(reminderId);
      const existing = await ref.get();
      if (!existing.exists || existing.data()?.status !== 'SCHEDULED') return false;
      await ref.delete();
      return true;
    },
    async markWorkflowNotified(merchantId: string, stepId: string) {
      const ref = adminDb.collection('merchants').doc(merchantId).collection('workflows').doc(stepId);
      const snap = await ref.get();
      if (!snap.exists) return;
      const status = String(snap.data()?.status || '');
      if (status !== 'COMPLETED' && status !== 'CANCELLED') {
        await ref.update({
          status: 'NOTIFIED',
          updatedAt: serverTimestampFn(),
        });
      }
    },
    async listRunnableReminders(merchantId: string, reminderId?: string) {
      const snap = await adminDb.collection('merchants').doc(merchantId).collection('reminders').get();
      return snap.docs
        .map((docSnap) => {
          const d = docSnap.data() || {};
          return {
            id: docSnap.id,
            merchantId,
            ownerUid: String(d.ownerUid || merchantId),
            dealId: String(d.dealId || ''),
            customerId: String(d.customerId || ''),
            customerName: String(d.customerName || ''),
            customerPhone: String(d.customerPhone || ''),
            templateName: String(d.templateName || ''),
            messagePreview: String(d.messagePreview || ''),
            scheduledFor: String(d.scheduledFor || ''),
            status: String(d.status || ''),
            retryCount: Number(d.retryCount || 0),
          };
        })
        .filter((r) => {
          if (reminderId) {
            return (
              r.id === reminderId &&
              ['SCHEDULED', 'FAILED', 'PENDING_APPROVAL'].includes(r.status)
            );
          }
          return r.status === 'SCHEDULED' || (r.status === 'FAILED' && r.retryCount < 5);
        });
    },
    async getDeal(merchantId: string, dealId: string) {
      if (!dealId) return null;
      const snap = await adminDb.collection('merchants').doc(merchantId).collection('deals').doc(dealId).get();
      if (!snap.exists) return null;
      const d = snap.data() || {};
      return {
        id: snap.id,
        status: String(d.status || ''),
        outstandingPaise: Number(d.outstandingPaise || 0),
        customerPhone: typeof d.customerPhone === 'string' ? d.customerPhone : '',
      };
    },
    async getLatestActivePaymentLink(merchantId: string, dealId: string) {
      if (!dealId) return null;
      const snap = await adminDb
        .collection('merchants')
        .doc(merchantId)
        .collection('payments')
        .where('dealId', '==', dealId)
        .get();
      const candidates = snap.docs
        .map((docSnap) => docSnap.data() || {})
        .filter(
          (p) =>
            ['LINK_CREATED', 'PENDING'].includes(String(p.status || '')) &&
            typeof p.paymentLinkUrl === 'string' &&
            p.paymentLinkUrl.startsWith('http'),
        );
      if (candidates.length === 0) return null;
      const first = candidates[0];
      return {
        paymentLinkUrl: String(first.paymentLinkUrl),
        amountPaise: Number(first.amountPaise || 0),
      };
    },
    async getCustomer(merchantId: string, customerId: string) {
      if (!customerId) return null;
      const snap = await adminDb
        .collection('merchants')
        .doc(merchantId)
        .collection('customers')
        .doc(customerId)
        .get();
      if (!snap.exists) return null;
      const d = snap.data() || {};
      return {
        id: snap.id,
        optedOutReminders: Boolean(d.optedOutReminders),
      };
    },
    async updateReminder(merchantId: string, reminderId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('reminders').doc(reminderId).update(data);
    },
    async createNotificationLog(merchantId: string, logId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('notifications').doc(logId).set(data);
    },
    async createAuditLog(merchantId: string, logId: string, data: Record<string, unknown>) {
      await adminDb.collection('merchants').doc(merchantId).collection('auditLogs').doc(logId).set(data);
    },
  };
}
