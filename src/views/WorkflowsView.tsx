import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { formatDateShort, formatINR } from '../lib/money';
import { workflowsApi } from '../services/apiClient';
import type {
  DealWorkflowStepRecord,
  WorkflowStepStatus,
  WorkflowStepType,
} from '../types/domain';

type FlowFilter = 'ALL' | 'OPEN' | 'SCHEDULED' | 'NOTIFIED' | 'COMPLETED' | 'CANCELLED';

function stepTypeBadge(stepType: WorkflowStepType): { label: string; className: string } {
  switch (stepType) {
    case 'PAYMENT_ADVANCE':
      return {
        label: 'Advance Payment',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'PAYMENT_BALANCE':
      return {
        label: 'Balance Payment',
        className: 'bg-sky-50 text-sky-800 border-sky-200',
      };
    case 'DELIVERY_HANDOVER':
      return {
        label: 'Handover / Delivery',
        className: 'bg-teal-50 text-teal-800 border-teal-200',
      };
    case 'FOLLOW_UP':
      return {
        label: 'Follow-up',
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
    default:
      return {
        label: 'Milestone',
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

function statusBadgeClass(status: WorkflowStepStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'NOTIFIED':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    case 'SCHEDULED':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    case 'CANCELLED':
      return 'bg-red-50 text-red-700 border-red-200';
    default:
      return 'bg-amber-50 text-amber-800 border-amber-200';
  }
}

export const WorkflowsView: React.FC = () => {
  const { merchant, deals, setActiveNav, setSelectedDealId, showToast } = useMerchant();

  const [steps, setSteps] = useState<DealWorkflowStepRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FlowFilter>('ALL');
  const [search, setSearch] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  const eligibleDeals = useMemo(
    () => deals.filter((d) => !['REJECTED', 'CANCELLED'].includes(d.status)),
    [deals],
  );

  const [dealId, setDealId] = useState('');
  const [stepType, setStepType] = useState<WorkflowStepType>('DELIVERY_HANDOVER');
  const [title, setTitle] = useState('');
  const [scheduledDate, setScheduledDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduledTime, setScheduledTime] = useState('10:00');
  const [amountRupees, setAmountRupees] = useState('');
  const [notes, setNotes] = useState('');

  const chosenDeal = eligibleDeals.find((d) => d.id === dealId) || eligibleDeals[0] || null;

  const loadWorkflows = async () => {
    setLoading(true);
    try {
      const data = await workflowsApi.list();
      setSteps(Array.isArray(data.steps) ? data.steps : []);
    } catch {
      showToast('error', 'Failed to load scheduled business flows.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!merchant) return;
    void loadWorkflows();
  }, [merchant?.id]);

  const counts = useMemo(() => {
    const scheduled = steps.filter((s) => s.status === 'SCHEDULED' || s.status === 'PENDING').length;
    const notified = steps.filter((s) => s.status === 'NOTIFIED').length;
    const completed = steps.filter((s) => s.status === 'COMPLETED').length;
    return { total: steps.length, scheduled, notified, completed };
  }, [steps]);

  const filteredSteps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...steps]
      .filter((s) => {
        if (filter === 'OPEN' && !['PENDING', 'SCHEDULED', 'NOTIFIED'].includes(s.status)) return false;
        if (filter === 'SCHEDULED' && s.status !== 'SCHEDULED') return false;
        if (filter === 'NOTIFIED' && s.status !== 'NOTIFIED') return false;
        if (filter === 'COMPLETED' && s.status !== 'COMPLETED') return false;
        if (filter === 'CANCELLED' && s.status !== 'CANCELLED') return false;
        if (q) {
          return (
            s.customerName.toLowerCase().includes(q) ||
            s.title.toLowerCase().includes(q) ||
            s.itemSummary.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        const da = `${a.scheduledDate || '9999-12-31'} ${a.scheduledTime || '99:99'}`;
        const db = `${b.scheduledDate || '9999-12-31'} ${b.scheduledTime || '99:99'}`;
        if (da !== db) return da.localeCompare(db);
        return a.stepOrder - b.stepOrder;
      });
  }, [steps, filter, search]);

  const handleAddStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosenDeal || !title.trim()) return;
    setBusyId('create');
    try {
      await workflowsApi.createFromDeal({
        dealId: chosenDeal.id,
        customerId: chosenDeal.customerId,
        customerName: chosenDeal.customerName,
        customerPhone: chosenDeal.customerPhone,
        steps: [
          {
            stepType,
            title: title.trim(),
            itemSummary: chosenDeal.productName,
            scheduledDate: scheduledDate || null,
            scheduledTime: scheduledDate && scheduledTime ? scheduledTime : null,
            amountRupees: amountRupees ? Number(amountRupees) : null,
            notes: notes.trim() || null,
          },
        ],
      });
      setTitle('');
      setAmountRupees('');
      setNotes('');
      setShowAddForm(false);
      await loadWorkflows();
      showToast('success', `Added workflow step for ${chosenDeal.customerName}.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create workflow step.');
    } finally {
      setBusyId(null);
    }
  };

  const handleUpdateStatus = async (stepId: string, status: WorkflowStepStatus) => {
    setBusyId(stepId);
    try {
      await workflowsApi.updateStep(stepId, { status });
      await loadWorkflows();
      showToast('success', `Workflow milestone marked ${status.toLowerCase()}.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update workflow milestone.');
    } finally {
      setBusyId(null);
    }
  };

  const handleNotifyNow = async (step: DealWorkflowStepRecord) => {
    setBusyId(step.id);
    try {
      const data = await workflowsApi.notifyNow(step.id);
      if (data.dispatched) {
        showToast('success', `Sent WhatsApp update to ${step.customerName}.`);
      } else {
        showToast('error', data.note || 'WhatsApp dispatch failed.');
      }
      await loadWorkflows();
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to send milestone notification.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Business Flows</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Scheduled handovers, advance collections, and follow-up milestones
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWorkflows()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveNav('voice')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Voice Deal → Flow</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg cursor-pointer"
          >
            {showAddForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            <span>{showAddForm ? 'Close' : 'Add Business Flow'}</span>
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Milestones</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1">{counts.total}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Scheduled / Upcoming</p>
          <p className="font-mono text-2xl font-bold text-[#0F766E] mt-1">{counts.scheduled}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Customer Notified</p>
          <p className="font-mono text-2xl font-bold text-indigo-700 mt-1">{counts.notified}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Completed</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 mt-1">{counts.completed}</p>
        </div>
      </div>

      {/* Optional Add Business Flow Form */}
      {showAddForm && (
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-slate-900 mb-3">
            Add Scheduled Business Flow Step
          </h2>
          {eligibleDeals.length === 0 ? (
            <p className="text-xs text-slate-500">
              Create or approve a deal first to attach staged handover or advance payment milestones.
            </p>
          ) : (
            <form onSubmit={handleAddStep} className="space-y-4">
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
                        {d.customerName} — {d.productName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Flow Type</label>
                  <select
                    value={stepType}
                    onChange={(e) => setStepType(e.target.value as WorkflowStepType)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="PAYMENT_ADVANCE">Advance Payment</option>
                    <option value="DELIVERY_HANDOVER">Handover / Delivery</option>
                    <option value="PAYMENT_BALANCE">Balance Payment</option>
                    <option value="FOLLOW_UP">Follow-up</option>
                    <option value="OTHER">Other Milestone</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Amount ₹ (Optional)</label>
                  <input
                    type="number"
                    min={0}
                    value={amountRupees}
                    onChange={(e) => setAmountRupees(e.target.value)}
                    placeholder="e.g. 5000"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Committed Action / Item *
                  </label>
                  <input
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., Handover sofa / Deliver 2 chairs (+2 days)"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Scheduled Date</label>
                  <input
                    type="date"
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Time</label>
                  <input
                    type="time"
                    value={scheduledTime}
                    onChange={(e) => setScheduledTime(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Notes (Optional)</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional delivery or payment terms"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busyId === 'create'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  <span>{busyId === 'create' ? 'Saving...' : 'Schedule Business Flow'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {(
            [
              ['ALL', 'All'],
              ['OPEN', 'Open'],
              ['SCHEDULED', 'Scheduled'],
              ['NOTIFIED', 'Notified'],
              ['COMPLETED', 'Completed'],
              ['CANCELLED', 'Cancelled'],
            ] as Array<[FlowFilter, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                filter === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer, item, or milestone..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      {/* Business Flows Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading scheduled business flows...</div>
        ) : filteredSteps.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700">No business workflow milestones found</p>
            <p className="text-xs text-slate-500">
              Capture a multi-stage voice agreement (e.g. sofa handover + remaining items + advance) or click &ldquo;Add Business Flow&rdquo; above.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Milestone & Item</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Scheduled For</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredSteps.map((step) => {
                  const typeMeta = stepTypeBadge(step.stepType);
                  return (
                    <tr key={step.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 align-top">
                        <p className="font-medium text-slate-900">
                          <span className="font-mono text-xs text-slate-400 mr-1.5">#{step.stepOrder}</span>
                          {step.title}
                        </p>
                        {(step.itemSummary || step.notes) && (
                          <p className="text-xs text-slate-500 mt-0.5">
                            {step.itemSummary}
                            {step.itemSummary && step.notes ? ' · ' : ''}
                            {step.notes}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDealId(step.dealId);
                            setActiveNav('deals');
                          }}
                          className="text-left group cursor-pointer"
                        >
                          <p className="font-medium text-slate-900 group-hover:text-[#0F766E] inline-flex items-center gap-1">
                            <span>{step.customerName}</span>
                            <ExternalLink className="w-3 h-3 opacity-60" />
                          </p>
                          <p className="text-xs font-mono text-slate-500">
                            {step.customerPhone || 'No phone'}
                          </p>
                        </button>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium border rounded-full ${typeMeta.className}`}
                        >
                          {typeMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top font-mono text-xs text-slate-700 whitespace-nowrap">
                        {step.scheduledDate
                          ? `${formatDateShort(step.scheduledDate)}${step.scheduledTime ? ` · ${step.scheduledTime}` : ''}`
                          : 'Unscheduled'}
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-mono border rounded-full ${statusBadgeClass(step.status)}`}
                        >
                          {step.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {step.amountPaise > 0 ? formatINR(step.amountPaise) : '—'}
                      </td>
                      <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                        {step.status !== 'COMPLETED' && step.status !== 'CANCELLED' ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busyId === step.id}
                              onClick={() => void handleNotifyNow(step)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                              <span>Notify</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === step.id}
                              onClick={() => void handleUpdateStatus(step.id, 'COMPLETED')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#0F766E] border border-teal-200 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 rounded-md cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Done</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === step.id}
                              onClick={() => void handleUpdateStatus(step.id, 'CANCELLED')}
                              className="text-xs text-slate-400 hover:text-red-700 cursor-pointer"
                              title="Cancel milestone"
                            >
                              <XCircle className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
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
