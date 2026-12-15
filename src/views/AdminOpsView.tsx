import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { formatTimestamp } from '../lib/money';
import type { AuditCategory } from '../types/domain';

interface HealthPayload {
  status: string;
  service: string;
  environment: string;
  providers: {
    ai: string;
    payment: string;
    notification: string;
    storage: string;
    database: string;
    isPaymentMock: boolean;
    isNotificationMock: boolean;
  };
  validation?: {
    valid: boolean;
    warnings: string[];
  };
  stats: {
    activeVoiceJobs: number;
    storedVoiceRecordings?: number;
    verifiedWebhookEvents: number;
  };
  timestamp: string;
}

export const AdminOpsView: React.FC = () => {
  const { merchant, auditLogs, isSystemAdmin } = useMerchant();
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | AuditCategory>('ALL');
  const [loadingHealth, setLoadingHealth] = useState(false);

  const loadHealth = async () => {
    setLoadingHealth(true);
    try {
      const res = await fetch('/api/v1/health');
      if (res.ok) setHealth((await res.json()) as HealthPayload);
    } finally {
      setLoadingHealth(false);
    }
  };

  useEffect(() => {
    void loadHealth();
  }, []);

  const filteredLogs =
    categoryFilter === 'ALL'
      ? auditLogs
      : auditLogs.filter((l) => l.category === categoryFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Operations & Activity</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Connected services, system status, and workspace audit trail
            {isSystemAdmin ? ' · Admin access' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      {/* Active Integrations */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Payments</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.payment || 'MOCK_RAZORPAY'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.isPaymentMock
              ? 'Sandbox mode'
              : health?.providers.payment === 'UPI_DIRECT'
                ? 'NPCI UPI Direct'
                : 'Live webhook verification'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Messaging</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.notification || 'WHATSAPP_LINK'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.notification === 'WHATSAPP_LINK'
              ? 'Click-to-chat links'
              : health?.providers.isNotificationMock
                ? 'Local outbox'
                : 'Connected delivery'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Voice & AI</p>
          <p className="font-mono text-sm font-bold text-teal-800 mt-1">
            {health?.providers.ai || 'GEMINI'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.stats.activeVoiceJobs ?? 0} voice jobs handled
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Audio Storage</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.storage || 'LOCAL_FS'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.storage === 'GCS'
              ? 'Google Cloud Storage'
              : `${health?.stats.storedVoiceRecordings ?? 0} local recordings`}
          </p>
        </div>
      </div>

      {health?.validation && health.validation.warnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 space-y-1">
          <p className="font-semibold">Configuration Notices</p>
          {health.validation.warnings.map((w, idx) => (
            <p key={idx}>• {w}</p>
          ))}
        </div>
      )}

      {/* Activity Log */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-teal-700" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Activity Log ({filteredLogs.length})
            </h2>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              ['ALL', 'DEAL', 'PAYMENT', 'WEBHOOK', 'REMINDER', 'AGENT_TOOL', 'OUTBOX', 'AUTH'] as const
            ).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Category & Action</th>
                <th className="py-2.5 px-3">Summary</th>
                <th className="py-2.5 px-3">Actor</th>
                <th className="py-2.5 px-4 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono whitespace-nowrap">
                    <span className="font-semibold text-slate-900">{log.category}</span>
                    <p className="text-slate-500">{log.action}</p>
                  </td>
                  <td className="py-3 px-3 text-slate-700 max-w-md">{log.summary}</td>
                  <td className="py-3 px-3 text-slate-500 font-mono">
                    {log.actorEmail || log.actorRole}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-slate-500 whitespace-nowrap">
                    {formatTimestamp(log.createdAt, merchant?.timezone)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
