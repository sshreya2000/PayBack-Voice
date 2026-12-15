import React, { useEffect, useState } from 'react';
import { RefreshCw, Save, Trash2, UserPlus } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { setCustomOutletOverride } from '../lib/identity';
import {
  inviteMerchantMember,
  removeMerchantMember,
  updateMerchantMember,
  updateMerchantSettings,
} from '../services/merchantRepo';
import type { BusinessCategory } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

export const SettingsView: React.FC = () => {
  const { user, merchant, outletName, syncOutletFromLogin, showToast } = useMerchant();

  const [storeName, setStoreName] = useState(outletName || '');
  const [businessCategory, setBusinessCategory] = useState<BusinessCategory>(
    merchant?.businessCategory || 'RETAIL',
  );
  const [phone, setPhone] = useState(merchant?.phone || '');
  const [city, setCity] = useState(merchant?.city || '');
  const [timezone, setTimezone] = useState(merchant?.timezone || 'Asia/Kolkata');
  const [quietHoursStart, setQuietHoursStart] = useState(merchant?.quietHoursStart || '21:00');
  const [quietHoursEnd, setQuietHoursEnd] = useState(merchant?.quietHoursEnd || '09:00');
  const [whatsappEnabled, setWhatsappEnabled] = useState(
    merchant?.whatsappNotificationsEnabled ?? true,
  );
  const [autoReminders, setAutoReminders] = useState(merchant?.autoRemindersEnabled ?? true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!merchant) return;
    setStoreName(merchant.storeName || outletName);
    setBusinessCategory(merchant.businessCategory || 'RETAIL');
    setPhone(merchant.phone || '');
    setCity(merchant.city || '');
    setTimezone(merchant.timezone || 'Asia/Kolkata');
    setQuietHoursStart(merchant.quietHoursStart || '21:00');
    setQuietHoursEnd(merchant.quietHoursEnd || '09:00');
    setWhatsappEnabled(merchant.whatsappNotificationsEnabled ?? true);
    setAutoReminders(merchant.autoRemindersEnabled ?? true);
  }, [merchant, outletName]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant) return;
    setSaving(true);
    try {
      const cleanedStoreName = storeName.trim();
      if (user?.uid) {
        setCustomOutletOverride(user.uid, true);
      }
      await updateMerchantSettings(merchant.id, {
        storeName: cleanedStoreName,
        businessCategory,
        phone,
        city,
        timezone,
        quietHoursStart,
        quietHoursEnd,
        whatsappNotificationsEnabled: whatsappEnabled,
        autoRemindersEnabled: autoReminders,
      });
      showToast('success', 'Merchant settings saved.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Settings</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Outlet identity, timezone, quiet hours, and notification preferences
        </p>
      </div>

      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-700">Outlet / Store Name</label>
              <button
                type="button"
                onClick={() => void syncOutletFromLogin()}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F766E] hover:underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Sync from Login</span>
              </button>
            </div>
            <input
              required
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Business Category</label>
            <select
              value={businessCategory}
              onChange={(e) => setBusinessCategory(e.target.value as BusinessCategory)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="FURNITURE">Furniture Retailer</option>
              <option value="ELECTRONICS">Electronics Store</option>
              <option value="APPLIANCES">Home Appliances</option>
              <option value="RETAIL">General Retail</option>
              <option value="OTHER">Other MSME</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Timezone</label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              <option value="Asia/Dubai">Asia/Dubai</option>
              <option value="Asia/Singapore">Asia/Singapore</option>
              <option value="UTC">UTC</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-100">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Quiet Hours Start (Do Not Disturb)
            </label>
            <input
              type="time"
              value={quietHoursStart}
              onChange={(e) => setQuietHoursStart(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Quiet Hours End</label>
            <input
              type="time"
              value={quietHoursEnd}
              onChange={(e) => setQuietHoursEnd(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        <div className="space-y-3 pt-4 border-t border-slate-100">
          <label className="flex items-center gap-3 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={whatsappEnabled}
              onChange={(e) => setWhatsappEnabled(e.target.checked)}
              className="rounded border-slate-300 text-[#0F766E]"
            />
            <span>Enable outbound WhatsApp notification dispatch</span>
          </label>
          <label className="flex items-center gap-3 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={autoReminders}
              onChange={(e) => setAutoReminders(e.target.checked)}
              className="rounded border-slate-300 text-[#0F766E]"
            />
            <span>Enable automated reminder pre-checks before dispatch</span>
          </label>
        </div>

        <div className="pt-4 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Settings'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

export const TeamView: React.FC = () => {
  const { merchant, members, showToast } = useMerchant();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE'>('MERCHANT_EMPLOYEE');
  const [canApproveDeals, setCanApproveDeals] = useState(false);
  const [inviting, setInviting] = useState(false);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant || !fullName.trim() || !email.trim()) return;
    setInviting(true);
    try {
      await inviteMerchantMember(merchant.id, { fullName, email, role, canApproveDeals });
      setFullName('');
      setEmail('');
      setRole('MERCHANT_EMPLOYEE');
      setCanApproveDeals(false);
      showToast('success', `Invited ${fullName.trim()} to your store team.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to invite team member.');
    } finally {
      setInviting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Team & Permissions</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage staff access roles and deal approval permissions
        </p>
      </div>

      {/* Invite Form */}
      <form
        onSubmit={handleInvite}
        className="bg-white border border-slate-200 rounded-xl p-6 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-3">
          <label className="block text-xs font-medium text-slate-600 mb-1">Full Name</label>
          <input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Staff member full name"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div className="md:col-span-3">
          <label className="block text-xs font-medium text-slate-600 mb-1">Email</label>
          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="member@yourstore.com"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-slate-600 mb-1">Role</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE')}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
          >
            <option value="MERCHANT_EMPLOYEE">Employee</option>
            <option value="MERCHANT_OWNER">Owner</option>
          </select>
        </div>
        <div className="md:col-span-2 pb-2">
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={role === 'MERCHANT_OWNER' || canApproveDeals}
              disabled={role === 'MERCHANT_OWNER'}
              onChange={(e) => setCanApproveDeals(e.target.checked)}
              className="rounded border-slate-300 text-[#0F766E]"
            />
            <span>Can approve deals</span>
          </label>
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={inviting}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>Invite</span>
          </button>
        </div>
      </form>

      {/* Members Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Staff Member</th>
                <th className="py-3 px-3">Role</th>
                <th className="py-3 px-3">Deal Approval</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {members.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 px-4">
                    <p className="font-medium text-slate-900">{m.fullName}</p>
                    <p className="text-xs text-slate-500">{m.email}</p>
                  </td>
                  <td className="py-3 px-3 text-xs font-mono text-slate-700">{m.role}</td>
                  <td className="py-3 px-3 text-xs text-slate-700">
                    {m.canApproveDeals ? 'Permitted' : 'Draft Only'}
                  </td>
                  <td className="py-3 px-3">
                    <StatusLabel status={m.status} />
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    {m.role !== 'MERCHANT_OWNER' && merchant && (
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            void updateMerchantMember(merchant.id, m.id, {
                              canApproveDeals: !m.canApproveDeals,
                            })
                          }
                          className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                        >
                          Toggle Approval
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeMerchantMember(merchant.id, m.id)}
                          className="text-slate-400 hover:text-red-600 cursor-pointer"
                          aria-label="Remove member"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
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
