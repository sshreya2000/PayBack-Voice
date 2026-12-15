import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, CalendarClock, Mic } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { getTodayIsoInTimezone } from '../lib/date';
import { formatDateShort, formatINR, formatTimestamp } from '../lib/money';
import { workflowsApi } from '../services/apiClient';
import { seedSampleRetailWorkspace } from '../services/merchantRepo';
import type { DealWorkflowStepRecord } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

type DateRangeKey = 'today' | '7d' | '30d' | 'month' | 'all' | 'custom';

function getDateFromTimestamp(ts: unknown): Date | null {
  if (!ts) return null;
  if (typeof ts === 'string') {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate();
  }
  return null;
}

export const DashboardView: React.FC = () => {
  const {
    merchant,
    outletName,
    deals,
    payments,
    reminders,
    notifications,
    customers,
    auditLogs,
    setActiveNav,
    setSelectedDealId,
    showToast,
  } = useMerchant();

  const [range, setRange] = useState<DateRangeKey>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [workflowSteps, setWorkflowSteps] = useState<DealWorkflowStepRecord[]>([]);

  useEffect(() => {
    if (!merchant) return;
    workflowsApi
      .list()
      .then((data) => {
        if (Array.isArray(data.steps)) {
          setWorkflowSteps(data.steps);
        }
      })
      .catch(() => {
        // Keep safe empty fallback
      });
  }, [merchant?.id]);

  const upcomingFlows = useMemo(
    () =>
      workflowSteps
        .filter((s) => ['PENDING', 'SCHEDULED', 'NOTIFIED'].includes(s.status))
        .sort((a, b) => (a.scheduledDate || '9999-12-31').localeCompare(b.scheduledDate || '9999-12-31'))
        .slice(0, 6),
    [workflowSteps],
  );

  const todayIso = getTodayIsoInTimezone(merchant?.timezone);

  const isWithinRange = (ts: unknown) => {
    if (range === 'all') return true;
    const d = getDateFromTimestamp(ts);
    if (!d) return true;
    const now = new Date();
    if (range === 'today') return d.toISOString().slice(0, 10) === todayIso;
    if (range === '7d') return now.getTime() - d.getTime() <= 7 * 86400_000;
    if (range === '30d') return now.getTime() - d.getTime() <= 30 * 86400_000;
    if (range === 'month') {
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    }
    if (range === 'custom') {
      const iso = d.toISOString().slice(0, 10);
      if (customFrom && iso < customFrom) return false;
      if (customTo && iso > customTo) return false;
    }
    return true;
  };

  const filteredDeals = useMemo(() => deals.filter((d) => isWithinRange(d.createdAt)), [deals, range, customFrom, customTo]);
  const filteredPayments = useMemo(() => payments.filter((p) => isWithinRange(p.settledAt || p.createdAt)), [payments, range, customFrom, customTo]);

  const metrics = useMemo(() => {
    const activeDeals = filteredDeals.filter((d) =>
      ['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(d.status),
    );
    const pendingApprovals = filteredDeals.filter((d) =>
      ['DRAFT', 'NEEDS_REVIEW', 'PROCESSING'].includes(d.status),
    );
    const totalOutstandingPaise = activeDeals.reduce((s, d) => s + d.outstandingPaise, 0);
    const overduePaise = activeDeals
      .filter((d) => d.status === 'OVERDUE' || (Boolean(d.paymentDueDate) && d.paymentDueDate < todayIso))
      .reduce((s, d) => s + d.outstandingPaise, 0);

    const liveVerifiedCollectedPaise = filteredPayments
      .filter((p) => p.status === 'PAID' && p.webhookVerified)
      .reduce((s, p) => s + p.amountPaise, 0);

    const mockSimulatedCollectedPaise = filteredPayments
      .filter((p) => p.status === 'PAID' && !p.webhookVerified && p.provider === 'MOCK_RAZORPAY')
      .reduce((s, p) => s + p.amountPaise, 0);

    const upcomingRemindersCount = reminders.filter((r) =>
      ['PENDING_APPROVAL', 'SCHEDULED', 'QUEUED_OUTBOX'].includes(r.status),
    ).length;

    const failedNotifsCount = notifications.filter((n) => n.deliveryState === 'FAILED').length;

    return {
      totalDeals: filteredDeals.length,
      activeCount: activeDeals.length,
      pendingApprovalsCount: pendingApprovals.length,
      totalOutstandingPaise,
      overduePaise,
      liveVerifiedCollectedPaise,
      mockSimulatedCollectedPaise,
      upcomingRemindersCount,
      failedNotifsCount,
    };
  }, [filteredDeals, filteredPayments, reminders, notifications, todayIso]);

  // Chart 1: Deal Status Distribution
  const statusChartData = useMemo(() => {
    const groups = [
      { key: 'ACTIVE', label: 'Active', color: '#0F766E' },
      { key: 'PARTIALLY_PAID', label: 'Partial', color: '#D97706' },
      { key: 'OVERDUE', label: 'Overdue', color: '#DC2626' },
      { key: 'COMPLETED', label: 'Completed', color: '#16A34A' },
      { key: 'NEEDS_REVIEW', label: 'Review', color: '#64748B' },
    ];
    return groups.map((g) => ({
      name: g.label,
      count: filteredDeals.filter((d) => d.status === g.key).length,
      color: g.color,
    }));
  }, [filteredDeals]);

  // Chart 2: Customer Recovery & Outstanding Comparison (Rupees)
  const customerRecoveryData = useMemo(() => {
    return customers
      .filter((c) => c.totalAgreedPaise > 0)
      .slice(0, 6)
      .map((c) => ({
        name: c.name.split(' ')[0],
        collected: Math.round(c.totalPaidPaise / 100),
        outstanding: Math.round(c.outstandingPaise / 100),
      }));
  }, [customers]);

  // Upcoming Payment Obligations
  const upcomingObligations = useMemo(() => {
    return deals
      .filter((d) => d.outstandingPaise > 0 && !['REJECTED', 'CANCELLED', 'COMPLETED'].includes(d.status))
      .sort((a, b) => (a.paymentDueDate || '9999-12-31').localeCompare(b.paymentDueDate || '9999-12-31'))
      .slice(0, 5);
  }, [deals]);

  const handleLoadSample = async () => {
    if (!merchant) return;
    setSeeding(true);
    try {
      await seedSampleRetailWorkspace(merchant.id);
      showToast('success', 'Loaded sample Indian retail deals & customer records.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to load sample data.');
    } finally {
      setSeeding(false);
    }
  };

  if (deals.length === 0 && customers.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-2xl mx-auto mt-8">
        <div className="w-14 h-14 rounded-full bg-teal-50 text-[#0F766E] flex items-center justify-center mx-auto mb-4">
          <Mic className="w-7 h-7" />
        </div>
        <h1 className="font-display text-2xl font-bold text-slate-900">
          Welcome to {outletName}
        </h1>
        <p className="text-sm text-slate-600 mt-2 max-w-md mx-auto leading-relaxed">
          Your workspace is ready. Record a voice deal or load sample retail records to explore the dashboard.
        </p>
        <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setActiveNav('voice')}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg transition-colors cursor-pointer"
          >
            <Mic className="w-4 h-4" />
            <span>Record First Voice Deal</span>
          </button>
          <button
            type="button"
            disabled={seeding}
            onClick={handleLoadSample}
            className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
          >
            {seeding ? 'Loading Sample Data...' : 'Load Sample Data'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header + Date Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Overview</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {outletName}
            {merchant?.city ? ` · ${merchant.city}` : ''} · {merchant?.timezone}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['all', 'All Time'],
                ['today', 'Today'],
                ['7d', '7 Days'],
                ['30d', '30 Days'],
                ['month', 'This Month'],
                ['custom', 'Custom'],
              ] as Array<[DateRangeKey, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setRange(k)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  range === k
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {range === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="px-2 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="px-2 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white"
              />
            </div>
          )}
        </div>
      </div>

      {/* KPI Strip — Flat Hairline Grid (No Nested Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Total Outstanding</p>
          <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {formatINR(metrics.totalOutstandingPaise)}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            {metrics.activeCount} active · {metrics.totalDeals} total deals
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Overdue Balance</p>
          <p
            className={`font-mono text-2xl font-bold tabular-nums mt-1.5 ${
              metrics.overduePaise > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {formatINR(metrics.overduePaise)}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            Requires follow-up or UPI link
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Collected</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 tabular-nums mt-1.5">
            {formatINR(metrics.liveVerifiedCollectedPaise)}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            {metrics.mockSimulatedCollectedPaise > 0
              ? `+ ${formatINR(metrics.mockSimulatedCollectedPaise)} test mode`
              : 'Gateway-confirmed settlements'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Pending Actions</p>
          <p className="font-mono text-2xl font-bold text-amber-700 tabular-nums mt-1.5">
            {metrics.pendingApprovalsCount + metrics.upcomingRemindersCount}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            {metrics.pendingApprovalsCount} approvals · {metrics.upcomingRemindersCount} reminders · {metrics.failedNotifsCount} failed
          </p>
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Recovery vs Outstanding by Customer */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Collection Overview (₹)
              </h2>
              <p className="text-xs text-slate-500">Collected vs remaining balance by customer</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span>Teal: Collected</span>
              <span>·</span>
              <span>Amber: Outstanding</span>
            </div>
          </div>
          <div className="h-64 w-full">
            {customerRecoveryData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                Approve a deal to visualize customer recovery metrics
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={customerRecoveryData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748B' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
                  />
                  <Tooltip
                    formatter={(val) => `₹${Number(val ?? 0).toLocaleString('en-IN')}`}
                    contentStyle={{
                      borderRadius: 8,
                      border: '1px solid #E2E8F0',
                      fontSize: 12,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="collected"
                    name="Verified Collected"
                    stroke="#0F766E"
                    fill="#0F766E"
                    fillOpacity={0.14}
                    strokeWidth={2}
                  />
                  <Area
                    type="monotone"
                    dataKey="outstanding"
                    name="Outstanding Balance"
                    stroke="#D97706"
                    fill="#D97706"
                    fillOpacity={0.12}
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Deal Status Distribution */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="mb-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Deal Status Distribution
            </h2>
            <p className="text-xs text-slate-500">Current lifecycle stage across filtered deals</p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={statusChartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748B' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="count" name="Deals" radius={[6, 6, 0, 0]} maxBarSize={38}>
                  {statusChartData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Bottom Split: Upcoming Payment Obligations + Immutable Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Upcoming & Overdue Payment Obligations
            </h2>
            <button
              type="button"
              onClick={() => setActiveNav('deals')}
              className="text-xs font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>All Deals</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {upcomingObligations.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              All active deals are settled. No pending balances right now.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="pb-2.5 pr-3">Customer & Item</th>
                    <th className="pb-2.5 pr-3">Due Date</th>
                    <th className="pb-2.5 pr-3">Status</th>
                    <th className="pb-2.5 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {upcomingObligations.map((deal) => (
                    <tr
                      key={deal.id}
                      onClick={() => {
                        setSelectedDealId(deal.id);
                        setActiveNav('deals');
                      }}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 pr-3">
                        <p className="font-medium text-slate-900">{deal.customerName}</p>
                        <p className="text-xs text-slate-500 truncate max-w-[220px]">{deal.productName}</p>
                      </td>
                      <td className="py-3 pr-3 text-xs font-mono text-slate-600 whitespace-nowrap">
                        {formatDateShort(deal.paymentDueDate)}
                      </td>
                      <td className="py-3 pr-3">
                        <StatusLabel status={deal.status} />
                      </td>
                      <td className="py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatINR(deal.outstandingPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Immutable Audit Activity */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recent Ledger Activity
            </h2>
            <button
              type="button"
              onClick={() => setActiveNav('admin')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Audit Log
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">No audit events recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {auditLogs.slice(0, 6).map((log) => (
                <div key={log.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">{log.action.replace(/_/g, ' ')}</span>
                    <span className="font-mono tabular-nums">
                      {formatTimestamp(log.createdAt, merchant?.timezone)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">{log.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Scheduled Business Flows Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#0F766E]" />
              <span>Scheduled Business Flows</span>
            </h2>
            <p className="text-xs text-slate-500">
              Upcoming staged handovers, advance receipts, and delivery commitments
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveNav('workflows')}
            className="text-xs font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Open Business Flows</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {upcomingFlows.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">
            No open scheduled business flows yet. Capture a multi-stage agreement in Voice Capture or add steps in Business Flows.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {upcomingFlows.map((step) => (
              <button
                key={step.id}
                type="button"
                onClick={() => setActiveNav('workflows')}
                className="text-left p-3.5 rounded-lg border border-slate-200 bg-slate-50/60 hover:bg-teal-50/40 hover:border-teal-200 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono uppercase px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                    {step.stepType.replace(/_/g, ' ')}
                  </span>
                  <span className="font-mono text-teal-800">{step.status}</span>
                </div>
                <p className="text-sm font-medium text-slate-900 mt-1.5 truncate">{step.title}</p>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {step.customerName}
                  {step.scheduledDate ? ` · ${formatDateShort(step.scheduledDate)}` : ''}
                  {step.amountPaise > 0 ? ` · ${formatINR(step.amountPaise)}` : ''}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
