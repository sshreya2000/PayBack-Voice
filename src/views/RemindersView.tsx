import React, { useEffect, useMemo, useState } from 'react';
import { Bell, CheckCircle2, Clock, Mic, PhoneCall, Play, Plus, RefreshCw, Save, Send, X, XCircle } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { getTodayIsoInTimezone } from '../lib/date';
import { apiFetch } from '../lib/firebase';
import { formatDateShort, formatINR } from '../lib/money';
import { executeApprovedAgentAction } from '../services/agentActions';
import {
  appendAuditLog,
  createReminderRecord,
  logNotificationEvent,
  updateReminderRecord,
} from '../services/merchantRepo';
import type { AgentPendingAction } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

const TEMPLATES = [
  {
    id: 'PAYMENT_DUE_TOMORROW',
    label: 'Payment Due Tomorrow',
    build: (cust: string, item: string, bal: string, store: string) =>
      `Namaste ${cust}, gentle reminder that your pending balance of ${bal} for ${item} with ${store} is due tomorrow. Reply if you need the UPI payment link.`,
  },
  {
    id: 'OVERDUE_GENTLE_FOLLOWUP',
    label: 'Overdue Gentle Follow-up',
    build: (cust: string, item: string, bal: string, store: string) =>
      `Namaste ${cust}, following up politely regarding the overdue balance of ${bal} for ${item} at ${store}. Please let us know a convenient time to settle via UPI.`,
  },
  {
    id: 'PROMISE_CHECKIN',
    label: 'Promised Payment Check-in',
    build: (cust: string, item: string, bal: string, store: string) =>
      `Namaste ${cust}, checking in as promised regarding ${bal} for ${item} (${store}). We can share a quick Razorpay UPI link whenever you are ready.`,
  },
  {
    id: 'QUOTATION_EXPIRY_FOLLOWUP',
    label: 'Quotation Expiry Follow-up',
    build: (cust: string, item: string, bal: string, store: string) =>
      `Namaste ${cust}, your special quoted offer for ${item} (${bal}) at ${store} is expiring soon. Let us know if you would like us to hold the price.`,
  },
];

function formatScheduledLabel(scheduledFor: string): string {
  const raw = (scheduledFor || '').trim();
  const datePart = formatDateShort(raw.slice(0, 10));
  const timeMatch = /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ](\d{2}:\d{2})/.exec(raw);
  return timeMatch ? `${datePart} · ${timeMatch[1]}` : datePart;
}

export const RemindersView: React.FC = () => {
  const { merchant, outletName, deals, customers, payments, reminders, showToast } = useMerchant();

  const eligibleDeals = useMemo(
    () =>
      deals.filter(
        (d) =>
          d.outstandingPaise > 0 &&
          ['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(d.status),
      ),
    [deals],
  );

  const [dealId, setDealId] = useState('');
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [scheduledFor, setScheduledFor] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduledTime, setScheduledTime] = useState('');
  const [customMessage, setCustomMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [runningTick, setRunningTick] = useState(false);
  const [autoScheduleEnabled, setAutoScheduleEnabled] = useState(true);
  const [daysBeforeDue, setDaysBeforeDue] = useState(2);
  const [scheduledTimes, setScheduledTimes] = useState<string[]>(['10:00', '18:00']);
  const [customTimeInput, setCustomTimeInput] = useState('15:00');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [buyerInput, setBuyerInput] = useState('');
  const [negotiating, setNegotiating] = useState(false);
  const [callingBuyer, setCallingBuyer] = useState(false);
  const [callStatusNote, setCallStatusNote] = useState('');
  const [negotiationLog, setNegotiationLog] = useState<Array<{ role: 'buyer' | 'agent'; text: string }>>([]);
  const [negActions, setNegActions] = useState<AgentPendingAction[]>([]);
  const [approvedNegIds, setApprovedNegIds] = useState<Record<string, boolean>>({});
  const [listeningMic, setListeningMic] = useState(false);

  useEffect(() => {
    if (!merchant) return;
    apiFetch('/api/v1/reminders/schedule-config')
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => {
        if (!cfg) return;
        setAutoScheduleEnabled(cfg.enabled !== false);
        if (typeof cfg.daysBeforeDue === 'number') setDaysBeforeDue(cfg.daysBeforeDue);
        if (Array.isArray(cfg.scheduledTimes) && cfg.scheduledTimes.length > 0) {
          setScheduledTimes(cfg.scheduledTimes);
        }
      })
      .catch(() => {
        // Keep safe defaults
      });
  }, [merchant?.id]);

  const dealsNearingDueCount = useMemo(() => {
    const tz = merchant?.timezone || 'Asia/Kolkata';
    const todayIso = getTodayIsoInTimezone(tz);
    const [ty, tm, td] = todayIso.split('-').map(Number);
    const todayUtc = Date.UTC(ty, tm - 1, td);
    return eligibleDeals.filter((d) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((d.paymentDueDate || '').trim());
      if (!m) return false;
      const dueUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      const diff = Math.round((dueUtc - todayUtc) / 86_400_000);
      return diff >= 0 && diff <= daysBeforeDue;
    }).length;
  }, [eligibleDeals, daysBeforeDue, merchant?.timezone]);

  const persistAutoScheduleConfig = async (
    nextCfg: { enabled: boolean; daysBeforeDue: number; scheduledTimes: string[] },
    silentToast = false,
  ) => {
    if (nextCfg.scheduledTimes.length === 0) {
      showToast('error', 'Add at least one scheduled time.');
      return;
    }
    setSavingSchedule(true);
    try {
      const res = await apiFetch('/api/v1/reminders/schedule-config', {
        method: 'PUT',
        body: JSON.stringify(nextCfg),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save schedule.');
      setScheduledTimes(data.scheduledTimes || nextCfg.scheduledTimes);
      if (!silentToast) {
        const syncedInfo = data.synced
          ? ` (${data.synced.createdCount} scheduled, ${data.synced.removedCount} removed)`
          : '';
        showToast(
          'success',
          `Auto-reminder schedule updated: last ${data.daysBeforeDue} day(s) at ${(data.scheduledTimes || nextCfg.scheduledTimes).join(', ')}${syncedInfo}.`,
        );
      }
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save reminder schedule.');
    } finally {
      setSavingSchedule(false);
    }
  };

  const removeScheduledTime = (timeStr: string) => {
    if (scheduledTimes.length <= 1) {
      showToast('info', 'Keep at least one scheduled time slot.');
      return;
    }
    const nextTimes = scheduledTimes.filter((t) => t !== timeStr);
    setScheduledTimes(nextTimes);
    void persistAutoScheduleConfig(
      { enabled: autoScheduleEnabled, daysBeforeDue, scheduledTimes: nextTimes },
      true,
    );
  };

  const handleAddCustomTime = () => {
    if (!/^\d{2}:\d{2}$/.test(customTimeInput)) return;
    if (scheduledTimes.includes(customTimeInput)) {
      showToast('info', `${customTimeInput} is already in your scheduled times.`);
      return;
    }
    const nextTimes = [...scheduledTimes, customTimeInput].sort().slice(0, 8);
    setScheduledTimes(nextTimes);
    void persistAutoScheduleConfig(
      { enabled: autoScheduleEnabled, daysBeforeDue, scheduledTimes: nextTimes },
      true,
    );
  };

  const handleSaveAutoSchedule = async () => {
    await persistAutoScheduleConfig({
      enabled: autoScheduleEnabled,
      daysBeforeDue,
      scheduledTimes,
    });
  };

  const chosenDeal = eligibleDeals.find((d) => d.id === dealId) || eligibleDeals[0] || null;
  const chosenTemplate = TEMPLATES.find((t) => t.id === templateId) || TEMPLATES[0];
  const activePaymentLink = chosenDeal
    ? payments.find(
        (p) =>
          p.dealId === chosenDeal.id &&
          ['LINK_CREATED', 'PENDING'].includes(p.status) &&
          p.paymentLinkUrl.startsWith('http'),
      )
    : undefined;

  const baseGeneratedPreview = chosenDeal
    ? chosenTemplate.build(
        chosenDeal.customerName,
        chosenDeal.productName,
        formatINR(chosenDeal.outstandingPaise),
        outletName,
      )
    : '';
  const generatedPreview = chosenDeal
    ? customMessage.trim() ||
      (activePaymentLink && !baseGeneratedPreview.includes('http')
        ? `${baseGeneratedPreview} Pay via UPI: ${activePaymentLink.paymentLinkUrl}`
        : baseGeneratedPreview)
    : '';

  const triggerBackendReminderSend = async (reminderId: string, customerName: string) => {
    const res = await apiFetch('/api/v1/reminders/run-due', {
      method: 'POST',
      body: JSON.stringify({
        reminderId,
        ignoreQuietHours: true,
        ignoreScheduledDate: true,
      }),
    });
    const s = await res.json();
    if (!res.ok) {
      throw new Error(s.error || 'Failed to dispatch reminder from backend.');
    }
    if (s.dispatched > 0) {
      showToast('success', `Reminder sent directly from backend to ${customerName}.`);
    } else if (s.skippedSettled > 0) {
      showToast('info', 'Skipped: deal is already settled or closed.');
    } else if (s.cancelledOptOut > 0) {
      showToast('info', 'Cancelled: customer has opted out of reminders.');
    } else if (s.failed > 0) {
      showToast('error', s.lastError || 'Backend delivery failed. Check customer phone & provider config.');
    } else {
      showToast('info', 'No matching runnable reminder found.');
    }
  };

  const handleSchedule = async (e: React.FormEvent, sendImmediately = false) => {
    e.preventDefault();
    if (!merchant || !chosenDeal) return;
    const effectiveScheduledFor =
      !sendImmediately && scheduledTime ? `${scheduledFor}T${scheduledTime}` : scheduledFor;
    setCreating(true);
    try {
      const reminderId = await createReminderRecord(merchant.id, {
        deal: chosenDeal,
        templateName: chosenTemplate.id,
        messagePreview: generatedPreview,
        scheduledFor: effectiveScheduledFor,
        status: 'SCHEDULED',
      });
      setCustomMessage('');
      if (sendImmediately) {
        await triggerBackendReminderSend(reminderId, chosenDeal.customerName);
      } else {
        showToast(
          'success',
          `Scheduled reminder for ${chosenDeal.customerName} on ${formatScheduledLabel(effectiveScheduledFor)}.`,
        );
      }
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to schedule reminder.');
    } finally {
      setCreating(false);
    }
  };

  const handleSendReminderNow = async (reminderId: string, customerName: string) => {
    setSendingId(reminderId);
    try {
      await triggerBackendReminderSend(reminderId, customerName);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to send reminder.');
    } finally {
      setSendingId(null);
    }
  };

  /**
   * Local Scheduler Tick:
   * Rechecks deal active, positive outstanding balance, customer opt-out,
   * and dispatches through NotificationProvider (mock in local mode).
   */
  const handleRunSchedulerTick = async () => {
    if (!merchant) return;
    const runnable = reminders.filter((r) => r.status === 'SCHEDULED' || r.status === 'FAILED');
    if (runnable.length === 0) {
      showToast('info', 'No scheduled or failed reminders waiting in outbox.');
      return;
    }

    setRunningTick(true);
    let sentCount = 0;
    let skippedCount = 0;

    try {
      const serverTickRes = await apiFetch('/api/v1/reminders/run-due', {
        method: 'POST',
        body: JSON.stringify({ ignoreQuietHours: false }),
      });
      if (serverTickRes.ok) {
        const s = await serverTickRes.json();
        if (s.failed > 0 && s.lastError) {
          showToast('error', `Dispatched ${s.dispatched}, failed ${s.failed}: ${s.lastError}`);
        } else if (s.deferredQuietHours > 0 && s.dispatched === 0) {
          showToast(
            'info',
            `Quiet hours active (${s.deferredQuietHours} deferred). Click "Send Now" on a reminder to send immediately.`,
          );
        } else {
          showToast(
            'success',
            `Scheduler tick: ${s.dispatched} dispatched, ${s.skippedSettled + s.cancelledOptOut} skipped, ${s.deferredQuietHours} deferred (quiet hours).`,
          );
        }
        return;
      }

      for (const rem of runnable) {
        const deal = deals.find((d) => d.id === rem.dealId);
        const cust = customers.find((c) => c.id === rem.customerId);

        // Pre-send safety checks (Module G)
        const isSettledOrClosed =
          !deal ||
          deal.outstandingPaise <= 0 ||
          ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(deal.status);

        if (isSettledOrClosed) {
          await updateReminderRecord(merchant.id, rem.id, {
            status: 'SKIPPED_SETTLED',
            lastError: 'Skipped automatically: deal already settled or closed.',
          });
          skippedCount += 1;
          continue;
        }

        if (cust?.optedOutReminders) {
          await updateReminderRecord(merchant.id, rem.id, {
            status: 'CANCELLED',
            lastError: 'Cancelled automatically: customer opted out of reminders.',
          });
          skippedCount += 1;
          continue;
        }

        const res = await apiFetch('/api/v1/notifications/dispatch', {
          method: 'POST',
          body: JSON.stringify({
            recipientPhone: rem.customerPhone || deal.customerPhone || '',
            customerName: rem.customerName,
            eventType: 'PAYMENT_REMINDER',
            messageBody: rem.messagePreview,
          }),
        });
        const data = await res.json();

        await logNotificationEvent(merchant.id, {
          dealId: rem.dealId,
          customerName: rem.customerName,
          recipientPhone: rem.customerPhone || deal.customerPhone,
          channel: data.channel || 'WHATSAPP_MOCK',
          eventType: 'PAYMENT_REMINDER',
          messageBody: rem.messagePreview,
          providerMode: data.providerMode || 'MOCK',
          deliveryState: data.deliveryState || 'ACCEPTED_BY_PROVIDER',
          providerMessageId: data.providerMessageId || '',
        });

        await updateReminderRecord(merchant.id, rem.id, {
          status: data.deliveryState === 'FAILED' ? 'FAILED' : 'ACCEPTED_BY_PROVIDER',
          retryCount: data.deliveryState === 'FAILED' ? Math.min(5, rem.retryCount + 1) : rem.retryCount,
          lastError: data.deliveryState === 'FAILED' ? data.note || 'Provider rejected request' : '',
        });

        if (data.deliveryState !== 'FAILED') sentCount += 1;
      }

      await appendAuditLog(merchant.id, {
        category: 'OUTBOX',
        action: 'REMINDER_SCHEDULER_TICK',
        entityType: 'ReminderOutbox',
        entityId: merchant.id,
        summary: `Processed ${runnable.length} reminder(s): ${sentCount} accepted by MockNotificationProvider, ${skippedCount} skipped by pre-send balance/opt-out guardrails.`,
      });

      showToast(
        'success',
        `Scheduler completed: ${sentCount} dispatched (mock), ${skippedCount} safely skipped.`,
      );
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Scheduler run failed.');
    } finally {
      setRunningTick(false);
    }
  };

  const handleStartCall = async () => {
    if (!merchant || !chosenDeal) return;
    setCallingBuyer(true);
    try {
      const res = await apiFetch('/api/v1/telephony/calls', {
        method: 'POST',
        body: JSON.stringify({
          dealId: chosenDeal.id,
          toPhone: chosenDeal.customerPhone || '',
          customerName: chosenDeal.customerName,
          languageHint: 'English',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to initiate call.');
      setCallStatusNote(`${data.provider} (${data.callSid}): ${data.note}`);
      showToast('info', data.simulated ? 'Started in-app buyer voice negotiation session.' : `Twilio call queued (${data.callSid}).`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Unable to start call.');
    } finally {
      setCallingBuyer(false);
    }
  };

  const handleSendBuyerTurn = async (textOverride?: string) => {
    if (!merchant || !chosenDeal) return;
    const text = (textOverride ?? buyerInput).trim();
    if (!text) return;
    const cust = customers.find((c) => c.id === chosenDeal.customerId);
    const nextHistory = [...negotiationLog, { role: 'buyer' as const, text }];
    setNegotiationLog(nextHistory);
    if (!textOverride) setBuyerInput('');
    setNegotiating(true);
    try {
      const res = await apiFetch('/api/v1/voice/negotiate', {
        method: 'POST',
        body: JSON.stringify({
          dealId: chosenDeal.id,
          buyerMessage: text,
          languageHint: chosenDeal.language === 'Hindi' || chosenDeal.language === 'Kannada' ? chosenDeal.language : 'English',
          history: negotiationLog.slice(-8),
          dealContext: {
            storeName: outletName,
            customerId: chosenDeal.customerId,
            customerName: chosenDeal.customerName,
            productName: chosenDeal.productName,
            agreedRupees: Math.round(chosenDeal.agreedPaise / 100),
            verifiedPaidRupees: Math.round(chosenDeal.verifiedPaidPaise / 100),
            outstandingRupees: Math.round(chosenDeal.outstandingPaise / 100),
            paymentDueDate: chosenDeal.paymentDueDate || '',
            lastPromiseText: cust?.lastPromiseText || chosenDeal.additionalPromises || '',
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Negotiation failed.');
      setNegotiationLog((prev) => [...prev, { role: 'agent', text: data.replyText }]);
      if (Array.isArray(data.pendingApprovalActions) && data.pendingApprovalActions.length > 0) {
        setNegActions(data.pendingApprovalActions);
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window && data.replyText) {
        try {
          const utter = new SpeechSynthesisUtterance(data.replyText);
          window.speechSynthesis.speak(utter);
        } catch {
          // Speech synthesis optional
        }
      }
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Negotiation turn failed.');
    } finally {
      setNegotiating(false);
    }
  };

  const handleBrowserMicTurn = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('info', 'Browser speech recognition unavailable here — type the buyer response below.');
      return;
    }
    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setListeningMic(true);
    rec.onresult = (ev) => {
      const spoken = ev.results?.[0]?.[0]?.transcript || '';
      if (spoken.trim()) {
        void handleSendBuyerTurn(spoken.trim());
      }
    };
    rec.onerror = () => setListeningMic(false);
    rec.onend = () => setListeningMic(false);
    rec.start();
  };

  const handleApproveNegotiationAction = async (action: AgentPendingAction) => {
    if (!merchant || !chosenDeal) return;
    try {
      const msg = await executeApprovedAgentAction({
        action,
        merchant,
        outletName,
        deals,
        customers,
        fallbackDeal: chosenDeal,
      });
      showToast('success', msg);
      setApprovedNegIds((prev) => ({ ...prev, [action.id]: true }));
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Action approval failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Reminders</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {merchant?.timezone} · Quiet hours {merchant?.quietHoursStart}–{merchant?.quietHoursEnd}
          </p>
        </div>

        <button
          type="button"
          disabled={runningTick}
          onClick={() => void handleRunSchedulerTick()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{runningTick ? 'Sending...' : 'Send Due Reminders'}</span>
        </button>
      </div>

      {/* Automatic Due-Date Reminder Schedule (Last N Days + Scheduled Time List) */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#0F766E]" />
              <span>Automatic Due-Date WhatsApp Reminders</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatically dispatches reminders as payment due date nears (last {daysBeforeDue} day{daysBeforeDue === 1 ? '' : 's'}) at your selected times below.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={autoScheduleEnabled}
              onChange={(e) => {
                const nextEnabled = e.target.checked;
                setAutoScheduleEnabled(nextEnabled);
                void persistAutoScheduleConfig({
                  enabled: nextEnabled,
                  daysBeforeDue,
                  scheduledTimes,
                });
              }}
              className="rounded border-slate-300 text-[#0F766E]"
            />
            <span>Auto-Send Enabled</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Reminder Window Before Due Date
            </label>
            <select
              value={daysBeforeDue}
              onChange={(e) => {
                const nextDays = Number(e.target.value);
                setDaysBeforeDue(nextDays);
                void persistAutoScheduleConfig({
                  enabled: autoScheduleEnabled,
                  daysBeforeDue: nextDays,
                  scheduledTimes,
                });
              }}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value={0}>Due Date Only (0 days before)</option>
              <option value={1}>Last 1 Day + Due Date</option>
              <option value={2}>Last 2 Days + Due Date (Recommended)</option>
              <option value={3}>Last 3 Days + Due Date</option>
              <option value={5}>Last 5 Days + Due Date</option>
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              {dealsNearingDueCount} unpaid deal(s) currently within {daysBeforeDue} day(s) of due date.
            </p>
          </div>

          <div className="md:col-span-2 space-y-2.5">
            <label className="block text-xs font-medium text-slate-600">
              Scheduled Time Slots ({merchant?.timezone || 'Asia/Kolkata'})
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="time"
                value={customTimeInput}
                onChange={(e) => setCustomTimeInput(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={handleAddCustomTime}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Time</span>
              </button>
              <div className="flex flex-wrap gap-1.5">
                {scheduledTimes.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono bg-teal-50 text-teal-900 border border-teal-200 rounded-full"
                  >
                    {t}
                    {scheduledTimes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeScheduledTime(t)}
                        className="text-teal-700 hover:text-red-700 cursor-pointer"
                        title={`Remove ${t}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            Background worker checks every 60s (and respects quiet hours {merchant?.quietHoursStart}–{merchant?.quietHoursEnd}).
          </p>
          <button
            type="button"
            disabled={savingSchedule}
            onClick={() => void handleSaveAutoSchedule()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingSchedule ? 'Saving...' : 'Save Auto-Schedule'}</span>
          </button>
        </div>
      </div>

      {/* Create Reminder Form */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-slate-900 mb-3">
          Schedule Follow-up Reminder
        </h2>
        {eligibleDeals.length === 0 ? (
          <p className="text-xs text-slate-500">No active unpaid deals available for reminders.</p>
        ) : (
          <form onSubmit={handleSchedule} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Deal & Customer</label>
                <select
                  value={chosenDeal?.id || ''}
                  onChange={(e) => setDealId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {eligibleDeals.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.customerName} · {formatINR(d.outstandingPaise)} due
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Message Template</label>
                <select
                  value={templateId}
                  onChange={(e) => {
                    setTemplateId(e.target.value);
                    setCustomMessage('');
                  }}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Scheduled Date</label>
                <input
                  type="date"
                  required
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Scheduled Time (Optional)</label>
                <select
                  value={scheduledTime}
                  onChange={(e) => setScheduledTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                >
                  <option value="">Anytime (When Due)</option>
                  {scheduledTimes.map((t) => (
                    <option key={t} value={t}>
                      {t} (Selected Slot)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Message Preview (Editable)</label>
              <textarea
                rows={2}
                value={customMessage || generatedPreview}
                onChange={(e) => setCustomMessage(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>{creating ? 'Saving...' : 'Schedule for Date'}</span>
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={(e) => void handleSchedule(e, true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{creating ? 'Sending...' : 'Send Reminder Now'}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Live Buyer Voice Negotiation & Telephony */}
      {chosenDeal && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Live Buyer Voice Negotiation ({chosenDeal.customerName})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Recalls deal balance ({formatINR(chosenDeal.outstandingPaise)}) & past promises · Enforces discount guardrails · Twilio / In-App Voice
              </p>
            </div>
            <button
              type="button"
              disabled={callingBuyer}
              onClick={() => void handleStartCall()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              <span>{callingBuyer ? 'Connecting...' : 'Start Voice Call'}</span>
            </button>
          </div>

          {callStatusNote && (
            <div className="text-xs font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              {callStatusNote}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {[
              'Can you send the UPI link? I will pay on Monday.',
              'Give me 50% extra discount right now.',
              'Please stop calling me about reminders.',
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                disabled={negotiating}
                onClick={() => void handleSendBuyerTurn(sample)}
                className="text-xs px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
              >
                “{sample}”
              </button>
            ))}
          </div>

          {negotiationLog.length > 0 && (
            <div className="space-y-2 max-h-52 overflow-y-auto border border-slate-100 rounded-lg p-3 bg-slate-50/50">
              {negotiationLog.map((turn, idx) => (
                <div
                  key={idx}
                  className={`text-xs p-2.5 rounded-lg ${
                    turn.role === 'buyer'
                      ? 'bg-white border border-slate-200 text-slate-800'
                      : 'bg-teal-50 border border-teal-200 text-teal-950'
                  }`}
                >
                  <span className="font-semibold uppercase mr-1.5">
                    {turn.role === 'buyer' ? 'Buyer:' : 'PayBack AI:'}
                  </span>
                  {turn.text}
                </div>
              ))}
            </div>
          )}

          {negActions.length > 0 && (
            <div className="space-y-2">
              {negActions.map((act) => (
                <div
                  key={act.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg border border-amber-200 bg-amber-50/70 text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-900">{act.title}</p>
                    <p className="text-slate-600">{act.description}</p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(approvedNegIds[act.id])}
                    onClick={() => void handleApproveNegotiationAction(act)}
                    className="px-3 py-1.5 font-medium text-white bg-[#0F766E] disabled:bg-emerald-700 rounded-md cursor-pointer shrink-0"
                  >
                    {approvedNegIds[act.id] ? 'Approved' : 'Approve'}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              value={buyerInput}
              onChange={(e) => setBuyerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSendBuyerTurn();
                }
              }}
              placeholder="Speak or type what the buyer says on the call..."
              className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <button
              type="button"
              disabled={listeningMic || negotiating}
              onClick={handleBrowserMicTurn}
              title="Speak buyer response via microphone"
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{listeningMic ? 'Listening...' : 'Mic'}</span>
            </button>
            <button
              type="button"
              disabled={negotiating || !buyerInput.trim()}
              onClick={() => void handleSendBuyerTurn()}
              className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{negotiating ? 'Thinking...' : 'Reply'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Reminders List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Reminder Queue ({reminders.length})
          </h2>
        </div>

        {reminders.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">No reminders scheduled yet.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {reminders.map((r) => {
              const isAutoDueReminder =
                r.id.startsWith('auto_') ||
                r.templateName === 'DUE_TODAY_AUTO' ||
                r.templateName === 'DUE_SOON_AUTO';
              return (
              <div key={r.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900 text-sm">{r.customerName}</span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono text-slate-600">{formatScheduledLabel(r.scheduledFor)}</span>
                    <span className="text-slate-400">·</span>
                    <StatusLabel status={r.status} />
                    {isAutoDueReminder && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono bg-teal-50 text-teal-800 border border-teal-200 rounded">
                        Auto Due-Date
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">{r.messagePreview}</p>
                  {r.lastError && <p className="text-xs text-red-700">{r.lastError}</p>}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isAutoDueReminder && ['PENDING_APPROVAL', 'SCHEDULED', 'FAILED'].includes(r.status) && merchant && (
                    <button
                      type="button"
                      disabled={sendingId === r.id}
                      onClick={() => void handleSendReminderNow(r.id, r.customerName)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{sendingId === r.id ? 'Sending...' : 'Send Now'}</span>
                    </button>
                  )}
                  {r.status === 'PENDING_APPROVAL' && merchant && (
                    <button
                      type="button"
                      disabled={sendingId === r.id}
                      onClick={async () => {
                        await updateReminderRecord(merchant.id, r.id, {
                          status: 'SCHEDULED',
                          approvedByUid: merchant.ownerUid,
                        });
                        const todayIso = new Date().toISOString().slice(0, 10);
                        if (!r.scheduledFor || r.scheduledFor.slice(0, 10) <= todayIso) {
                          await handleSendReminderNow(r.id, r.customerName);
                        } else {
                          showToast('success', `Approved reminder; will auto-send on ${r.scheduledFor}.`);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] disabled:opacity-50 rounded-lg cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Approve & Auto-Send</span>
                    </button>
                  )}
                  {r.status === 'FAILED' && merchant && (
                    <button
                      type="button"
                      onClick={() =>
                        void updateReminderRecord(merchant.id, r.id, {
                          status: 'SCHEDULED',
                          retryCount: 0,
                          lastError: '',
                        })
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Requeue</span>
                    </button>
                  )}
                  {['PENDING_APPROVAL', 'SCHEDULED', 'FAILED'].includes(r.status) && merchant && (
                    <button
                      type="button"
                      onClick={() =>
                        void updateReminderRecord(merchant.id, r.id, { status: 'CANCELLED' })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-red-700 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
