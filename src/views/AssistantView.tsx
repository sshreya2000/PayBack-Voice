import React, { useEffect, useMemo, useState } from 'react';
import { Bot, CheckCircle2, Send, ShieldCheck, Wrench, X } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { getTodayIsoInTimezone } from '../lib/date';
import { apiFetch } from '../lib/firebase';
import { executeApprovedAgentAction } from '../services/agentActions';
import { workflowsApi } from '../services/apiClient';
import { appendAuditLog } from '../services/merchantRepo';
import type {
  AgentChatResponse,
  AgentPendingAction,
  AgentToolTrace,
  DealWorkflowStepRecord,
} from '../types/domain';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  tools?: AgentToolTrace[];
  actions?: AgentPendingAction[];
}

const TOOL_LABELS: Record<string, string> = {
  get_customer_history: 'Checked customer history',
  get_deal_details: 'Checked deal details',
  get_outstanding_balance: 'Checked outstanding balance',
  search_deals: 'Searched deals',
  get_business_workflows: 'Checked business flows',
  prepare_payment_link: 'Drafted payment link',
  prepare_reminder: 'Drafted reminder',
  update_promise: 'Drafted customer promise',
  prepare_workflow_step: 'Drafted business flow',
  prepare_deal_draft: 'Drafted new deal',
  prepare_deal_update: 'Drafted deal update',
};

function renderFormattedText(text: string): React.ReactNode {
  const cleaned = text.replace(/`/g, '');
  const parts = cleaned.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

export const AssistantView: React.FC = () => {
  const { merchant, outletName, customers, deals, promises, reminders, showToast } = useMerchant();
  const [workflows, setWorkflows] = useState<DealWorkflowStepRecord[]>([]);

  useEffect(() => {
    if (!merchant?.id) return;
    workflowsApi
      .list()
      .then((data) => {
        if (Array.isArray(data.steps)) setWorkflows(data.steps);
      })
      .catch(() => {
        // Non-fatal fallback
      });
  }, [merchant?.id]);

  const suggestedPrompts = useMemo(() => {
    const overdueCustomer = deals.find((d) => d.status === 'OVERDUE' || d.outstandingPaise > 0)?.customerName;
    const promiseCustomer = promises[0]?.customerName || customers[0]?.name;
    return [
      'How much money is outstanding right now?',
      'What deliveries or advance payments are due this week?',
      promiseCustomer
        ? `What did ${promiseCustomer} promise last time?`
        : 'Summarize all open customer promises and due dates.',
      overdueCustomer
        ? `Prepare a polite payment reminder for ${overdueCustomer}.`
        : 'Prepare a polite payment reminder for my highest overdue balance.',
    ];
  }, [customers, deals, promises]);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'model',
      text: `Hello! I am your PayBack Voice Assistant for ${outletName}. Ask me about customer history, outstanding balances, overdue deals, or ask me to draft a payment link or reminder for your approval.`,
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executedActionIds, setExecutedActionIds] = useState<Record<string, 'APPROVED' | 'DISMISSED'>>({});

  const buildContextSnapshot = () => {
    const tz = merchant?.timezone || 'Asia/Kolkata';
    const todayIso = getTodayIsoInTimezone(tz);

    return {
      storeName: outletName,
      timezone: tz,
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
      workflows: workflows.slice(0, 40).map((w) => ({
        id: w.id,
        dealId: w.dealId,
        customerName: w.customerName,
        stepType: w.stepType,
        title: w.title,
        itemSummary: w.itemSummary,
        scheduledDate: w.scheduledDate,
        scheduledTime: w.scheduledTime,
        amountRupees: Math.round((w.amountPaise || 0) / 100),
        status: w.status,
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
      const successMsg = await executeApprovedAgentAction({
        action,
        merchant,
        outletName,
        deals,
        customers,
        onWorkflowsUpdated: setWorkflows,
      });
      showToast('success', successMsg);
      setExecutedActionIds((prev) => ({ ...prev, [action.id]: 'APPROVED' }));
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to execute approved action.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Assistant</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Ask about balances, overdue deals, schedules, or draft updates for your approval
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs text-teal-800 font-medium">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <span>Approval Gated</span>
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2">
        {suggestedPrompts.map((q) => (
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
                    <span>PayBack Assistant</span>
                  </div>
                )}
                <p className="whitespace-pre-wrap">{renderFormattedText(msg.text)}</p>

                {/* Executed Tool Traces */}
                {msg.tools && msg.tools.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-slate-200 space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                      <Wrench className="w-3 h-3" />
                      <span>Lookups & Actions</span>
                    </p>
                    {msg.tools.map((t, idx) => (
                      <div key={idx} className="text-xs text-slate-600">
                        <span className="text-teal-800 font-medium">
                          {TOOL_LABELS[t.toolName] || 'Checked store records'}
                        </span>{' '}
                        — {t.resultSummary}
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
                            Confirm Action · {act.title}
                          </p>
                          <p className="text-xs text-slate-600">{act.description}</p>
                          {act.guardrailWarnings && act.guardrailWarnings.length > 0 && (
                            <p className="text-[11px] text-amber-700 mt-1">
                              Policy note: {act.guardrailWarnings.join(' · ')}
                            </p>
                          )}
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
            <div className="text-xs text-slate-500">
              Checking your store records...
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
