import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, MessageCircle } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { apiFetch } from '../lib/firebase';
import { formatTimestamp } from '../lib/money';
import { buildWhatsAppShareUrl, resolveNotificationDisplay } from '../lib/whatsapp';
import { StatusLabel } from '../components/StatusLabel';

export const NotificationsView: React.FC = () => {
  const { merchant, notifications, payments, deals, showToast } = useMerchant();
  const [filterType, setFilterType] = useState<string>('ALL');
  const [activeProvider, setActiveProvider] = useState<string>('WHATSAPP_LINK');
  const [sendingId, setSendingId] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/v1/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.providers?.notification) {
          setActiveProvider(String(data.providers.notification));
        }
      })
      .catch(() => {
        // Keep safe default
      });
  }, []);

  const filtered = useMemo(() => {
    if (filterType === 'ALL') return notifications;
    return notifications.filter((n) => n.eventType === filterType);
  }, [notifications, filterType]);

  const handleSendViaWhatsAppApi = async (params: {
    id: string;
    recipientPhone: string;
    customerName: string;
    eventType: string;
    messageBody: string;
    paymentLinkUrl?: string;
    amountText?: string;
  }) => {
    setSendingId(params.id);
    try {
      const res = await apiFetch('/api/v1/notifications/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          recipientPhone: params.recipientPhone,
          customerName: params.customerName,
          eventType: params.eventType,
          messageBody: params.messageBody,
          paymentLinkUrl: params.paymentLinkUrl,
          amountText: params.amountText,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.deliveryState === 'FAILED') {
        showToast('error', data.note || data.error || 'WhatsApp Cloud API delivery failed.');
      } else {
        showToast('success', `Sent to ${params.customerName} via WhatsApp Cloud API.`);
      }
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to send WhatsApp notification.');
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Notification Outbox (Free & Open-Source)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Active Provider: <span className="font-mono text-slate-700">{activeProvider}</span> · No Meta WhatsApp Business account required (supports free wa.me click-to-chat, Telegram Bot, or Gmail/Mailpit SMTP)
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {['ALL', 'PAYMENT_LINK', 'PAYMENT_REMINDER', 'DEAL_CONFIRMATION', 'PAYMENT_RECEIPT'].map(
            (type) => (
              <button
                key={type}
                type="button"
                onClick={() => setFilterType(type)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  filterType === type
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {type === 'ALL' ? 'All Events' : type.replace(/_/g, ' ')}
              </button>
            ),
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No outbound notifications dispatched yet. Generate a payment link or run the Reminder Scheduler tick to inspect provider delivery logs.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Recipient & Event</th>
                  <th className="py-3 px-3">Message Body</th>
                  <th className="py-3 px-3">Delivery State</th>
                  <th className="py-3 px-4 text-right">Action / Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((n) => {
                  const resolved = resolveNotificationDisplay(n, payments, deals);
                  const waHref = buildWhatsAppShareUrl(n.recipientPhone || '', resolved.messageBody);
                  return (
                    <tr key={n.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 align-top">
                        <p className="font-medium text-slate-900">{n.customerName}</p>
                        <p className="text-xs font-mono text-slate-500">
                          {n.recipientPhone || 'Missing phone'} · {n.eventType}
                        </p>
                      </td>
                      <td className="py-3 px-3 align-top text-xs text-slate-700 max-w-md">
                        <p className="leading-relaxed break-words">{resolved.messageBody}</p>
                        {n.providerMessageId && (
                          <p className="font-mono text-[11px] text-slate-400 mt-1">
                            Provider Ref: {n.providerMessageId} ({n.providerMode})
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <StatusLabel status={n.deliveryState} />
                      </td>
                      <td className="py-3 px-4 align-top text-right whitespace-nowrap space-y-1">
                        {activeProvider === 'WHATSAPP_CLOUD' && n.recipientPhone ? (
                          <button
                            type="button"
                            disabled={sendingId === n.id}
                            onClick={() =>
                              void handleSendViaWhatsAppApi({
                                id: n.id,
                                recipientPhone: n.recipientPhone,
                                customerName: n.customerName,
                                eventType: n.eventType,
                                messageBody: resolved.messageBody,
                                paymentLinkUrl: resolved.paymentLinkUrl,
                                amountText: resolved.amountText,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer"
                          >
                            <MessageCircle className="w-3 h-3" />
                            <span>{sendingId === n.id ? 'Sending...' : 'Send via WhatsApp'}</span>
                          </button>
                        ) : waHref ? (
                          <a
                            href={waHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md"
                          >
                            <span>Send via WhatsApp</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null}
                        <p className="font-mono text-[11px] text-slate-500">
                          {formatTimestamp(n.createdAt, merchant?.timezone)}
                        </p>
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
