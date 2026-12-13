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
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Operations, Provider Registry & Audit Trail
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Env-driven Provider Architecture · Startup config validation · Immutable audit log
            {isSystemAdmin ? ' · System Admin Access Verified' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
          <span>Refresh Health</span>
        </button>
      </div>

      {/* Active 4-Provider Snapshot */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">PaymentProvider</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.payment || 'MOCK_RAZORPAY'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.isPaymentMock
              ? 'Sandbox only (never real verified)'
              : health?.providers.payment === 'UPI_DIRECT'
                ? 'Free NPCI UPI Direct (₹0 fee)'
                : 'Live HMAC verified'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">NotificationProvider</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.notification || 'WHATSAPP_LINK'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.notification === 'WHATSAPP_LINK'
              ? 'Free wa.me click-to-chat (No Meta API)'
              : health?.providers.isNotificationMock
                ? 'Local outbox log (offline)'
                : 'Free/Live external delivery'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">AIProvider (Google Cloud)</p>
          <p className="font-mono text-sm font-bold text-teal-800 mt-1">
            {health?.providers.ai || 'GEMINI'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.stats.activeVoiceJobs ?? 0} voice jobs processed
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">StorageProvider</p>
          <p className="font-mono text-sm font-bold text-slate-900 mt-1">
            {health?.providers.storage || 'LOCAL_FS'}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {health?.providers.storage === 'GCS'
              ? 'Google Cloud Storage (ADC)'
              : `${health?.stats.storedVoiceRecordings ?? 0} saved · Set GCS_BUCKET_NAME for GCP`}
          </p>
        </div>
      </div>

      {health?.validation && health.validation.warnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 space-y-1">
          <p className="font-semibold">Startup Provider Configuration Notices</p>
          {health.validation.warnings.map((w, idx) => (
            <p key={idx}>• {w}</p>
          ))}
        </div>
      )}

      {/* Monorepo Deliverables Reference */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center gap-2 mb-3">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            Production Monorepo Services Included
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <p className="font-semibold text-slate-900">Spring Boot 3.x Backend</p>
            <p className="text-slate-600 mt-1 leading-relaxed">
              Located in <span className="font-mono">/backend</span> — Java 21, Flyway PostgreSQL schema (`NUMERIC(14,2)`), `@Version` optimistic locking, Razorpay/Mock `PaymentProvider`, HMAC webhook verifier, and JUnit 5 tests.
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <p className="font-semibold text-slate-900">Python Google ADK Agent</p>
            <p className="text-slate-600 mt-1 leading-relaxed">
              Located in <span className="font-mono">/ai-agent</span> — Python 3.12 ADK orchestrator with restricted merchant tools calling authenticated Spring Boot APIs, approval gates, and prompt-injection tests.
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <p className="font-semibold text-slate-900">Docker & Cloud Run</p>
            <p className="text-slate-600 mt-1 leading-relaxed">
              Located in <span className="font-mono">/docker-compose.yml</span> and <span className="font-mono">/docs</span> — Local Postgres + Backend + ADK + Frontend stack plus cost-controlled Google Cloud Run deployment guide.
            </p>
          </div>
        </div>
      </div>

      {/* Immutable Audit Trail */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Immutable Audit Log ({filteredLogs.length})
          </h2>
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
