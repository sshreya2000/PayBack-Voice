import React, { useMemo, useState } from 'react';
import { Bell, CheckCircle2, Mic, PhoneCall, Play, RefreshCw, Send, XCircle } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { apiFetch } from '../lib/firebase';
import { formatDateShort, formatINR, rupeesToPaise } from '../lib/money';
import {
  appendAuditLog,
  createPaymentLinkRecord,
  createPromiseRecord,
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

export const RemindersView: React.FC = () => {
  const { merchant, deals, customers, payments, reminders, showToast } = useMerchant();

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
  const [customMessage, setCustomMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [runningTick, setRunningTick] = useState(false);
  const [buyerInput, setBuyerInput] = useState('');
  const [negotiating, setNegotiating] = useState(false);
  const [callingBuyer, setCallingBuyer] = useState(false);
  const [callStatusNote, setCallStatusNote] = useState('');
  const [negotiationLog, setNegotiationLog] = useState<Array<{ role: 'buyer' | 'agent'; text: string }>>([]);
  const [negActions, setNegActions] = useState<AgentPendingAction[]>([]);
  const [approvedNegIds, setApprovedNegIds] = useState<Record<string, boolean>>({});
  const [listeningMic, setListeningMic] = useState(false);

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
        merchant?.storeName || 'Our Store',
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
    setCreating(true);
    try {
      const reminderId = await createReminderRecord(merchant.id, {
        deal: chosenDeal,
        templateName: chosenTemplate.id,
        messagePreview: generatedPreview,
        scheduledFor,
        status: 'SCHEDULED',
      });
      setCustomMessage('');
      if (sendImmediately) {
        await triggerBackendReminderSend(reminderId, chosenDeal.customerName);
      } else {
        showToast('success', `Scheduled reminder for ${chosenDeal.customerName} on ${scheduledFor}.`);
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
            storeName: merchant.storeName,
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
      if (action.type === 'UPDATE_PROMISE' && action.customerId) {
        await createPromiseRecord(merchant.id, {
          customerId: action.customerId,
          dealId: chosenDeal.id,
          customerName: action.customerName,
          promiseText: action.promiseText || action.description,
          promisedDate: action.promisedDate || '',
          promisedAmountPaise: rupeesToPaise(action.amountRupees || 0),
          source: 'AI_AGENT',
        });
        showToast('success', `Saved buyer promise for ${action.promisedDate || 'follow-up'}.`);
      } else if (action.type === 'PREPARE_PAYMENT_LINK' && action.amountRupees) {
        const amountPaise = rupeesToPaise(action.amountRupees);
        const res = await apiFetch('/api/v1/payments/links', {
          method: 'POST',
          body: JSON.stringify({
            dealId: chosenDeal.id,
            customerName: chosenDeal.customerName,
            customerPhone: chosenDeal.customerPhone,
            amountPaise,
            description: `${chosenDeal.productName} — ${merchant.storeName}`,
          }),
        });
        const linkData = await res.json();
        if (!res.ok) throw new Error(linkData.error || 'Failed to create Razorpay link.');
        await createPaymentLinkRecord(merchant.id, {
          deal: chosenDeal,
          amountPaise,
          provider: linkData.provider,
          paymentLinkId: linkData.paymentLinkId,
          paymentLinkUrl: linkData.paymentLinkUrl,
          expiresAt: linkData.expiresAt,
        });
        showToast('success', `Created payment link ${linkData.paymentLinkId} from negotiation.`);
      }
      setApprovedNegIds((prev) => ({ ...prev, [action.id]: true }));
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Action approval failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Reminder Engine</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Timezone-aware ({merchant?.timezone}) · Quiet hours {merchant?.quietHoursStart}–{merchant?.quietHoursEnd} · Rechecks balance & opt-out before sending
          </p>
        </div>

        <button
          type="button"
          disabled={runningTick}
          onClick={() => void handleRunSchedulerTick()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{runningTick ? 'Processing Outbox...' : 'Run Scheduler Tick'}</span>
        </button>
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
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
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
            {reminders.map((r) => (
              <div key={r.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900 text-sm">{r.customerName}</span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono text-slate-600">{formatDateShort(r.scheduledFor)}</span>
                    <span className="text-slate-400">·</span>
                    <StatusLabel status={r.status} />
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">{r.messagePreview}</p>
                  {r.lastError && <p className="text-xs text-red-700">{r.lastError}</p>}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {['PENDING_APPROVAL', 'SCHEDULED', 'FAILED'].includes(r.status) && merchant && (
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
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
