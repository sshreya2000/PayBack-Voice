import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Link2,
  MessageCircle,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { apiFetch } from '../lib/firebase';
import { formatINR, formatTimestamp, paiseToRupeesString, rupeesToPaise } from '../lib/money';
import {
  createPaymentLinkRecord,
  logNotificationEvent,
  refundPaymentRecord,
  settlePaymentViaVerifiedWebhook,
} from '../services/merchantRepo';
import type { PaymentRecord } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

type SimulationOutcome = 'PAID' | 'PENDING' | 'FAILED';

interface ProviderStatus {
  payment: string;
  isPaymentMock: boolean;
  notification: string;
}

interface CreatedLinkShareState {
  customerName: string;
  customerPhone: string;
  amountPaise: number;
  paymentLinkId: string;
  paymentLinkUrl: string;
  whatsappUrl: string | null;
  providerMode: string;
  autoDelivered: boolean;
}

function buildWhatsAppShareUrl(phone: string, text: string): string | null {
  const digits = phone.replace(/[^\d]/g, '');
  if (digits.length < 10) return null;
  const e164 = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${e164}?text=${encodeURIComponent(text.slice(0, 1000))}`;
}

export const PaymentsView: React.FC = () => {
  const { merchant, deals, customers, payments, showToast } = useMerchant();

  const activeDealsWithBalance = useMemo(
    () =>
      deals.filter(
        (d) =>
          d.outstandingPaise > 0 &&
          ['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(d.status),
      ),
    [deals],
  );

  const [selectedDealId, setSelectedDealId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [creatingLink, setCreatingLink] = useState(false);
  const [busyPaymentId, setBusyPaymentId] = useState<string | null>(null);
  const [lastWebhookLog, setLastWebhookLog] = useState<string | null>(null);
  const [latestCreatedShare, setLatestCreatedShare] = useState<CreatedLinkShareState | null>(null);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus>({
    payment: 'MOCK_RAZORPAY',
    isPaymentMock: true,
    notification: 'MOCK',
  });

  useEffect(() => {
    fetch('/api/v1/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.providers) {
          setProviderStatus({
            payment: data.providers.payment || 'MOCK_RAZORPAY',
            isPaymentMock: Boolean(data.providers.isPaymentMock ?? true),
            notification: data.providers.notification || 'MOCK',
          });
        }
      })
      .catch(() => {
        // Keep safe defaults
      });
  }, []);

  const chosenDeal =
    activeDealsWithBalance.find((d) => d.id === selectedDealId) || activeDealsWithBalance[0] || null;

  const handleSelectDeal = (id: string) => {
    setSelectedDealId(id);
    const d = activeDealsWithBalance.find((x) => x.id === id);
    if (d) setAmountRupees(paiseToRupeesString(d.outstandingPaise));
  };

  const handleCreatePaymentLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant || !chosenDeal) return;
    const requestedPaise = amountRupees
      ? rupeesToPaise(amountRupees)
      : chosenDeal.outstandingPaise;

    if (requestedPaise <= 0) {
      showToast('error', 'Amount must be greater than ₹0.');
      return;
    }
    if (requestedPaise > chosenDeal.outstandingPaise) {
      showToast(
        'error',
        `Overpayment guard: requested ${formatINR(requestedPaise)} exceeds outstanding ${formatINR(chosenDeal.outstandingPaise)}.`,
      );
      return;
    }

    setCreatingLink(true);
    try {
      const res = await apiFetch('/api/v1/payments/links', {
        method: 'POST',
        body: JSON.stringify({
          dealId: chosenDeal.id,
          customerName: chosenDeal.customerName,
          customerPhone: chosenDeal.customerPhone,
          amountPaise: requestedPaise,
          description: `${chosenDeal.productName} — ${merchant.storeName}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate payment link.');

      await createPaymentLinkRecord(merchant.id, {
        deal: chosenDeal,
        amountPaise: requestedPaise,
        provider: data.provider,
        paymentLinkId: data.paymentLinkId,
        paymentLinkUrl: data.paymentLinkUrl,
        expiresAt: data.expiresAt,
      });

      const customerMessage = `Namaste ${chosenDeal.customerName}, here is your UPI payment link for ${formatINR(requestedPaise)} (${chosenDeal.productName}): ${data.paymentLinkUrl}`;

      // Dispatch notification via active NotificationProvider
      const notifRes = await apiFetch('/api/v1/notifications/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          recipientPhone: chosenDeal.customerPhone || '+91 00000 00000',
          customerName: chosenDeal.customerName,
          eventType: 'PAYMENT_LINK',
          messageBody: customerMessage,
        }),
      });
      const notifData = await notifRes.json();
      await logNotificationEvent(merchant.id, {
        dealId: chosenDeal.id,
        customerName: chosenDeal.customerName,
        recipientPhone: chosenDeal.customerPhone,
        channel: notifData.channel || 'WHATSAPP_MOCK',
        eventType: 'PAYMENT_LINK',
        messageBody: customerMessage,
        providerMode: notifData.providerMode || 'MOCK',
        deliveryState: notifData.deliveryState || 'ACCEPTED_BY_PROVIDER',
        providerMessageId: notifData.providerMessageId || '',
      });

      const whatsappUrl =
        (typeof notifData.actionUrl === 'string' && notifData.actionUrl) ||
        buildWhatsAppShareUrl(chosenDeal.customerPhone || '', customerMessage);

      setLatestCreatedShare({
        customerName: chosenDeal.customerName,
        customerPhone: chosenDeal.customerPhone || '',
        amountPaise: requestedPaise,
        paymentLinkId: data.paymentLinkId,
        paymentLinkUrl: data.paymentLinkUrl,
        whatsappUrl,
        providerMode: notifData.providerName || providerStatus.notification,
        autoDelivered: notifData.providerMode === 'LIVE' && notifData.deliveryState === 'ACCEPTED_BY_PROVIDER',
      });

      setAmountRupees('');
      showToast('success', `Generated ${data.modeLabel} link ${data.paymentLinkId}.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create payment link.');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleSimulateWebhook = async (
    payment: PaymentRecord,
    opts: {
      outcome?: SimulationOutcome;
      replayDuplicate?: boolean;
      tamperSignature?: boolean;
    } = {},
  ) => {
    if (!merchant) return;
    const deal = deals.find((d) => d.id === payment.dealId);
    if (!deal) {
      showToast('error', 'Linked deal not found.');
      return;
    }

    const outcome: SimulationOutcome = opts.outcome || 'PAID';
    setBusyPaymentId(payment.id);
    try {
      const eventId =
        opts.replayDuplicate && payment.providerEventId
          ? payment.providerEventId
          : `evt_mock_${outcome.toLowerCase()}_${payment.id.slice(-8)}`;

      const res = await apiFetch('/api/v1/payments/simulate-webhook', {
        method: 'POST',
        body: JSON.stringify({
          paymentId: payment.id,
          dealId: payment.dealId,
          amountPaise: payment.amountPaise,
          paymentMethod: 'UPI',
          providerEventId: eventId,
          outcome,
          tamperSignature: Boolean(opts.tamperSignature),
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setLastWebhookLog(`REJECTED (${res.status}): ${data.error}`);
        showToast('error', data.error || 'Webhook signature rejected.');
        return;
      }

      if (data.duplicate) {
        setLastWebhookLog(
          `IDEMPOTENT NO-OP: Event ${data.providerEventId} already processed — zero duplicate ledger entries.`,
        );
        showToast('info', 'Duplicate webhook safely ignored by idempotency ledger.');
        return;
      }

      const customer = customers.find((c) => c.id === payment.customerId);
      await settlePaymentViaVerifiedWebhook(merchant.id, payment, deal, customer, {
        providerEventId: data.providerEventId,
        webhookSignature: data.webhookSignature,
        paymentMethod: 'UPI',
        settledAt: data.settledAt || '',
        outcome: data.outcome || outcome,
        isSimulated: Boolean(data.isSimulated ?? true),
        realGatewayVerified: Boolean(data.realGatewayVerified ?? false),
      });

      setLastWebhookLog(
        `MOCK SANDBOX ${outcome} (${data.providerEventId}, realGatewayVerified=false): ${data.note}`,
      );
      if (outcome === 'PAID') {
        showToast(
          'success',
          `Mock payment simulated PAID (${formatINR(payment.amountPaise)}). Marked as Sandbox — not real bank-verified.`,
        );
      } else if (outcome === 'PENDING') {
        showToast('info', 'Mock payment moved to PENDING (no balance credited yet).');
      } else {
        showToast('error', 'Mock payment simulated FAILED (no balance credited).');
      }
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Webhook simulation failed.');
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleCopyLink = (url: string) => {
    void navigator.clipboard?.writeText(url);
    showToast('info', 'Payment link copied to clipboard.');
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Payments & Verified Ledger</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Provider-based payment abstraction · Active: <span className="font-mono text-slate-700">{providerStatus.payment}</span> · Mock transactions are strictly tagged as simulated and never treated as real bank-verified settlements
        </p>
      </div>

      {/* Create Payment Link Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Generate Approved Payment Link
          </h2>
          {providerStatus.isPaymentMock && (
            <span className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md">
              Sandbox Mode: MockPaymentProvider (No live Razorpay charges)
            </span>
          )}
        </div>
        {activeDealsWithBalance.length === 0 ? (
          <p className="text-xs text-slate-500">
            No active deals with a positive outstanding balance. Approve a deal first to create a payment link.
          </p>
        ) : (
          <form onSubmit={handleCreatePaymentLink} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-600 mb-1">Select Active Deal</label>
              <select
                value={chosenDeal?.id || ''}
                onChange={(e) => handleSelectDeal(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                {activeDealsWithBalance.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.customerName} — {d.productName} (Balance {formatINR(d.outstandingPaise)})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Amount in ₹ (Full or Partial)
              </label>
              <input
                type="number"
                min={1}
                placeholder={chosenDeal ? paiseToRupeesString(chosenDeal.outstandingPaise) : '0'}
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={creatingLink}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
              >
                <Link2 className="w-4 h-4" />
                <span>{creatingLink ? 'Generating...' : 'Create UPI Link'}</span>
              </button>
            </div>
          </form>
        )}

        {latestCreatedShare && (
          <div className="mt-4 p-4 rounded-xl bg-teal-50 border border-teal-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <p className="font-semibold text-teal-950">
                Payment link ready for {latestCreatedShare.customerName} ({formatINR(latestCreatedShare.amountPaise)})
              </p>
              <p className="text-teal-800 font-mono break-all">
                {latestCreatedShare.paymentLinkUrl}
              </p>
              {latestCreatedShare.autoDelivered ? (
                <p className="text-emerald-700 font-medium">
                  Sent automatically via WhatsApp Cloud API ({latestCreatedShare.providerMode}).
                </p>
              ) : !latestCreatedShare.whatsappUrl ? (
                <p className="text-amber-800">
                  Add a 10+ digit customer phone number to enable one-click WhatsApp sharing, or copy the link above.
                </p>
              ) : (
                <p className="text-teal-700">
                  Click below to open WhatsApp with the payment link pre-filled for the customer.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {latestCreatedShare.whatsappUrl && (
                <a
                  href={latestCreatedShare.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Send on WhatsApp</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <a
                href={latestCreatedShare.paymentLinkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-900 bg-white border border-teal-200 hover:bg-teal-100 rounded-lg"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Link</span>
              </a>
              <button
                type="button"
                onClick={() => handleCopyLink(latestCreatedShare.paymentLinkUrl)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </button>
            </div>
          </div>
        )}

        {lastWebhookLog && (
          <div className="mt-4 p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-700">
            Webhook Trace: {lastWebhookLog}
          </div>
        )}
      </div>

      {/* Immutable Payment Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Payment Ledger ({payments.length})
          </h2>
          <span className="text-xs text-slate-500 font-mono">
            Provider: {providerStatus.payment}
          </span>
        </div>

        {payments.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No payment links generated yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Customer & Link ID</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Verification State</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">
                    {providerStatus.isPaymentMock ? 'Simulate / Actions' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {payments.map((p) => {
                  const linkedDeal = deals.find((d) => d.id === p.dealId);
                  const linkedCustomer = customers.find((c) => c.id === p.customerId);
                  const customerPhone = linkedCustomer?.phone || linkedDeal?.customerPhone || '';
                  const rowWaUrl = buildWhatsAppShareUrl(
                    customerPhone,
                    `Namaste ${p.customerName}, here is your UPI payment link for ${formatINR(p.amountPaise)}${linkedDeal ? ` (${linkedDeal.productName})` : ''}: ${p.paymentLinkUrl}`,
                  );
                  return (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">{p.customerName}</p>
                      <div className="flex items-center gap-2 text-xs text-slate-500 font-mono mt-0.5">
                        <span>{p.paymentLinkId}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyLink(p.paymentLinkUrl)}
                          className="text-teal-700 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <StatusLabel status={p.status} />
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600">
                      {p.webhookVerified ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Live Gateway Verified
                        </span>
                      ) : p.provider === 'MOCK_RAZORPAY' && p.status === 'PAID' ? (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Mock Simulated (Not Bank Verified)
                        </span>
                      ) : p.status === 'FAILED' ? (
                        <span className="text-red-700 font-medium">
                          {providerStatus.isPaymentMock ? 'Simulated Failed' : 'Gateway Payment Failed'}
                        </span>
                      ) : p.status === 'PENDING' ? (
                        <span className="text-amber-700 font-medium">Awaiting Authorization</span>
                      ) : (
                        <span className="text-slate-400">Awaiting webhook</span>
                      )}
                      {p.settledAt && (
                        <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                          {formatTimestamp(p.settledAt, merchant?.timezone)}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatINR(p.amountPaise)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {p.status === 'LINK_CREATED' || p.status === 'PENDING' ? (
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {rowWaUrl && (
                            <a
                              href={rowWaUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              <span>WhatsApp</span>
                            </a>
                          )}
                          {p.paymentLinkUrl && p.paymentLinkUrl.startsWith('http') && (
                            <a
                              href={p.paymentLinkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-teal-800 border border-teal-200 hover:bg-teal-50 rounded-md"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Open Link</span>
                            </a>
                          )}
                          {providerStatus.isPaymentMock && (
                            <>
                              <button
                                type="button"
                                disabled={busyPaymentId === p.id}
                                onClick={() => void handleSimulateWebhook(p, { outcome: 'PAID' })}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Paid</span>
                              </button>
                              {p.status !== 'PENDING' && (
                                <button
                                  type="button"
                                  disabled={busyPaymentId === p.id}
                                  onClick={() => void handleSimulateWebhook(p, { outcome: 'PENDING' })}
                                  className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-amber-800 border border-amber-200 hover:bg-amber-50 rounded-md cursor-pointer"
                                >
                                  <Clock className="w-3.5 h-3.5" />
                                  <span>Pending</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyPaymentId === p.id}
                                onClick={() => void handleSimulateWebhook(p, { outcome: 'FAILED' })}
                                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Failed</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyPaymentId === p.id}
                                onClick={() => void handleSimulateWebhook(p, { tamperSignature: true })}
                                title="Test invalid HMAC signature rejection"
                                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                              >
                                <ShieldAlert className="w-3.5 h-3.5" />
                                <span>Bad Sig</span>
                              </button>
                            </>
                          )}
                        </div>
                      ) : p.status === 'PAID' ? (
                        <div className="inline-flex items-center gap-2">
                          {providerStatus.isPaymentMock && (
                            <button
                              type="button"
                              disabled={busyPaymentId === p.id}
                              onClick={() => void handleSimulateWebhook(p, { replayDuplicate: true })}
                              className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                            >
                              Replay Webhook (Idempotency)
                            </button>
                          )}
                          {merchant && (
                            <button
                              type="button"
                              onClick={() => void refundPaymentRecord(merchant.id, p)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Refund</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">Closed ({p.status})</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
