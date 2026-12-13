import React, { useState } from 'react';
import { Bot, CheckCircle2, Send, ShieldCheck, Wrench, X } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { apiFetch } from '../lib/firebase';
import { rupeesToPaise } from '../lib/money';
import {
  appendAuditLog,
  createPaymentLinkRecord,
  createPromiseRecord,
  createReminderRecord,
} from '../services/merchantRepo';
import type {
  AgentChatResponse,
  AgentPendingAction,
  AgentToolTrace,
} from '../types/domain';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  tools?: AgentToolTrace[];
  actions?: AgentPendingAction[];
}

const SUGGESTED_PROMPTS = [
  'How much money is outstanding right now?',
  'Find customers who have overdue payments.',
  'What did Priya promise last time?',
  'Prepare a polite payment reminder for Arjun Nair.',
];

export const AssistantView: React.FC = () => {
  const { merchant, customers, deals, promises, reminders, showToast } = useMerchant();

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'model',
      text: 'Hello! I am your PayBack Voice Assistant. Ask me about customer history, outstanding balances, overdue deals, or ask me to draft a payment link or reminder for your approval.',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executedActionIds, setExecutedActionIds] = useState<Record<string, 'APPROVED' | 'DISMISSED'>>({});

  const buildContextSnapshot = () => {
    const todayIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: merchant?.timezone || 'Asia/Kolkata',
    }).format(new Date());

    return {
      storeName: merchant?.storeName || 'Merchant Store',
      timezone: merchant?.timezone || 'Asia/Kolkata',
      todayIso,
      customers: customers.slice(0, 40).map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        totalDealsCount: c.totalDealsCount,
        totalAgreedRupees: Math.round(c.totalAgreedPaise / 100),
        totalPaidRupees: Math.round(c.totalPaidPaise / 100),
        outstandingRupees: Math.round(c.outstandingPaise / 100),
        lastPromiseText: c.lastPromiseText,
        lastPromiseDate: c.lastPromiseDate,
        optedOutReminders: c.optedOutReminders,
      })),
      deals: deals.slice(0, 40).map((d) => ({
        id: d.id,
        customerId: d.customerId,
        customerName: d.customerName,
        productName: d.productName,
        status: d.status,
        agreedRupees: Math.round(d.agreedPaise / 100),
        verifiedPaidRupees: Math.round(d.verifiedPaidPaise / 100),
        outstandingRupees: Math.round(d.outstandingPaise / 100),
        advanceMentionedRupees: Math.round(d.advanceMentionedPaise / 100),
        paymentDueDate: d.paymentDueDate,
        offerExpiryDate: d.offerExpiryDate,
        additionalPromises: d.additionalPromises,
      })),
      promises: promises.slice(0, 30).map((p) => ({
        id: p.id,
        customerName: p.customerName,
        promiseText: p.promiseText,
        promisedDate: p.promisedDate,
        promisedAmountRupees: Math.round(p.promisedAmountPaise / 100),
        status: p.status,
      })),
      reminders: reminders.slice(0, 20).map((r) => ({
        id: r.id,
        customerName: r.customerName,
        scheduledFor: r.scheduledFor,
        status: r.status,
        templateName: r.templateName,
      })),
    };
  };

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim();
    if (!text || !merchant || sending) return;

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', text };
    setMessages((prev) => [...prev, userMsg]);
    if (!promptText) setInput('');
    setSending(true);

    try {
      const history = messages
        .filter((m) => m.id !== 'welcome')
        .slice(-8)
        .map((m) => ({ role: m.role, text: m.text }));

      const res = await apiFetch('/api/v1/agent/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          history,
          contextSnapshot: buildContextSnapshot(),
        }),
      });

      const data = (await res.json()) as AgentChatResponse & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Assistant failed to respond.');

      const modelMsg: ChatMessage = {
        id: `m_${Date.now()}`,
        role: 'model',
        text: data.reply,
        tools: data.toolCallsExecuted,
        actions: data.pendingApprovalActions,
      };
      setMessages((prev) => [...prev, modelMsg]);

      if (data.toolCallsExecuted?.length) {
        await appendAuditLog(merchant.id, {
          category: 'AGENT_TOOL',
          action: 'AGENT_TOOLS_INVOKED',
          entityType: 'AgentSession',
          entityId: modelMsg.id,
          summary: `Assistant executed ${data.toolCallsExecuted.map((t) => t.toolName).join(', ')} (${data.pendingApprovalActions.length} action(s) queued for merchant approval).`,
        });
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Unable to reach AI assistant.';
      setMessages((prev) => [
        ...prev,
        { id: `e_${Date.now()}`, role: 'model', text: `Error: ${errMsg}` },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleApproveAction = async (action: AgentPendingAction) => {
    if (!merchant) return;
    try {
      if (action.type === 'PREPARE_PAYMENT_LINK' && action.dealId && action.amountRupees) {
        const deal = deals.find((d) => d.id === action.dealId);
        if (!deal) throw new Error('Target deal no longer exists.');
        const amountPaise = rupeesToPaise(action.amountRupees);

        const res = await apiFetch('/api/v1/payments/links', {
          method: 'POST',
          body: JSON.stringify({
            dealId: deal.id,
            customerName: deal.customerName,
            customerPhone: deal.customerPhone,
            amountPaise,
            description: `${deal.productName} — ${merchant.storeName}`,
          }),
        });
        const linkData = await res.json();
        if (!res.ok) throw new Error(linkData.error || 'Failed to create payment link.');

        await createPaymentLinkRecord(merchant.id, {
          deal,
          amountPaise,
          provider: linkData.provider,
          paymentLinkId: linkData.paymentLinkId,
          paymentLinkUrl: linkData.paymentLinkUrl,
          expiresAt: linkData.expiresAt,
        });
        showToast('success', `Approved & created payment link ${linkData.paymentLinkId}.`);
      } else if (action.type === 'PREPARE_REMINDER' && action.dealId) {
        const deal = deals.find((d) => d.id === action.dealId);
        if (!deal) throw new Error('Target deal no longer exists.');
        await createReminderRecord(merchant.id, {
          deal,
          templateName: 'AGENT_PREPARED_FOLLOWUP',
          messagePreview: action.messagePreview || action.description,
          scheduledFor: action.scheduledFor || new Date().toISOString().slice(0, 10),
          status: 'SCHEDULED',
        });
        showToast('success', `Approved & scheduled reminder for ${deal.customerName}.`);
      } else if (action.type === 'UPDATE_PROMISE' && action.customerId) {
        await createPromiseRecord(merchant.id, {
          customerId: action.customerId,
          dealId: action.dealId || '',
          customerName: action.customerName,
          promiseText: action.promiseText || action.description,
          promisedDate: action.promisedDate || '',
          promisedAmountPaise: rupeesToPaise(action.amountRupees || 0),
          source: 'AI_AGENT',
        });
        showToast('success', `Recorded customer promise for ${action.customerName}.`);
      }

      setExecutedActionIds((prev) => ({ ...prev, [action.id]: 'APPROVED' }));
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to execute approved action.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">AI Merchant Assistant</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Gemini tool-calling agent · Strictly tenant-scoped · Financial actions always require merchant click-approval
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs text-teal-800 font-medium">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <span>7 Restricted Tools Active</span>
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2">
        {SUGGESTED_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={sending}
            onClick={() => void handleSend(q)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-teal-600/40 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Chat Viewport */}
      <div className="bg-white border border-slate-200 rounded-xl flex flex-col h-[540px]">
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-2xl rounded-xl px-4 py-3 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-[#0F172A] text-white'
                    : 'bg-slate-50 border border-slate-200 text-slate-800'
                }`}
              >
                {msg.role === 'model' && (
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-700 mb-1">
                    <Bot className="w-3.5 h-3.5" />
                    <span>PayBack Voice Agent</span>
                  </div>
                )}
                <p className="whitespace-pre-wrap">{msg.text}</p>

                {/* Executed Tool Traces */}
                {msg.tools && msg.tools.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-slate-200 space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                      <Wrench className="w-3 h-3" />
                      <span>Verified Tool Execution Trace</span>
                    </p>
                    {msg.tools.map((t, idx) => (
                      <div key={idx} className="text-xs font-mono text-slate-600">
                        <span className="text-teal-800 font-semibold">{t.toolName}()</span> — {t.resultSummary}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Explicit Merchant Approval Cards */}
              {msg.actions && msg.actions.length > 0 && (
                <div className="mt-2.5 space-y-2 w-full max-w-2xl">
                  {msg.actions.map((act) => {
                    const state = executedActionIds[act.id];
                    return (
                      <div
                        key={act.id}
                        className="bg-white border border-amber-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-amber-800">
                            Merchant Approval Required · {act.title}
                          </p>
                          <p className="text-xs text-slate-600">{act.description}</p>
                          {act.messagePreview && (
                            <p className="text-xs text-slate-500 italic mt-1">&ldquo;{act.messagePreview}&rdquo;</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {state === 'APPROVED' ? (
                            <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                              <CheckCircle2 className="w-4 h-4" />
                              Approved & Executed
                            </span>
                          ) : state === 'DISMISSED' ? (
                            <span className="text-xs text-slate-400">Dismissed</span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleApproveAction(act)}
                                className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg cursor-pointer"
                              >
                                Approve & Execute
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setExecutedActionIds((prev) => ({ ...prev, [act.id]: 'DISMISSED' }))
                                }
                                className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                                aria-label="Dismiss proposed action"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          {sending && (
            <div className="text-xs text-slate-500 font-mono">
              Agent querying authorized merchant tools...
            </div>
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="p-4 border-t border-slate-200 flex items-center gap-2.5"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about customer promises, balances, overdue deals, or draft a reminder..."
            className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>Send</span>
          </button>
        </form>
      </div>
    </div>
  );
};
