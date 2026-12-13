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
  timezone: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  autoRemindersEnabled: boolean;
}

export interface SchedulerStore {
  listMerchants(merchantId?: string): Promise<SchedulerMerchantRecord[]>;
  listRunnableReminders(merchantId: string, reminderId?: string): Promise<SchedulerReminderRecord[]>;
  getDeal(merchantId: string, dealId: string): Promise<SchedulerDealRecord | null>;
  getLatestActivePaymentLink?(
    merchantId: string,
    dealId: string,
  ): Promise<{ paymentLinkUrl: string; amountPaise: number } | null>;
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

export function getDateIsoInTimezone(timezone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Kolkata' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  }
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

  let hhmmStr: string;
  try {
    hhmmStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  } catch {
    hhmmStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  }

  const curMin = parseMinutes(hhmmStr);
  if (curMin === null) return false;

  if (startMin > endMin) {
    // Overnight quiet hours (e.g. 21:00 -> 09:00)
    return curMin >= startMin || curMin < endMin;
  }
  return curMin >= startMin && curMin < endMin;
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

    const allRunnable = await params.store.listRunnableReminders(merchant.id, params.reminderId);
    const reminders = params.reminderId
      ? allRunnable.filter((r) => r.id === params.reminderId)
      : allRunnable;
    if (reminders.length === 0) continue;

    const todayIso = getDateIsoInTimezone(merchant.timezone, now);
    const quietNow =
      !params.ignoreQuietHours &&
      isWithinQuietHours(merchant.quietHoursStart, merchant.quietHoursEnd, merchant.timezone, now);

    let merchantSent = 0;
    let merchantSkipped = 0;

    for (const rem of reminders) {
      summary.processed += 1;

      if (!params.ignoreScheduledDate && rem.scheduledFor && rem.scheduledFor.slice(0, 10) > todayIso) {
        summary.deferredFutureDate += 1;
        continue;
      }

      const deal = await params.store.getDeal(merchant.id, rem.dealId);
      const isSettledOrClosed =
        !deal ||
        deal.outstandingPaise <= 0 ||
        ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(deal.status);

      if (isSettledOrClosed) {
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
          timezone: String(d.timezone || 'Asia/Kolkata'),
          quietHoursStart: String(d.quietHoursStart || '21:00'),
          quietHoursEnd: String(d.quietHoursEnd || '09:00'),
          autoRemindersEnabled: d.autoRemindersEnabled !== false,
        };
      });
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
