import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, Mic, ShieldCheck, Store } from 'lucide-react';
import { signInWithGoogle, logOut } from '../lib/firebase';
import { deriveOutletNameFromUser, deriveUserDisplayName } from '../lib/identity';
import type { AppTheme } from '../lib/theme';
import { bootstrapMerchantWorkspace, seedSampleRetailWorkspace } from '../services/merchantRepo';
import { onboardingSchema, type BusinessCategory } from '../types/domain';
import type { User } from 'firebase/auth';
import { ThemeToggle } from './ThemeToggle';

interface ThemeProps {
  theme: AppTheme;
  onToggleTheme: () => void;
}

export const LoginScreen: React.FC<ThemeProps> = ({ theme, onToggleTheme }) => {
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async () => {
    setError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col lg:flex-row">
      {/* Left Narrative Panel */}
      <div className="lg:w-[54%] bg-[#0F172A] text-white p-8 sm:p-12 lg:p-16 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-3 mb-14">
            <div className="w-9 h-9 rounded-lg bg-[#0F766E] flex items-center justify-center">
              <Mic className="w-5 h-5 text-white" />
            </div>
            <span className="font-display font-bold text-xl tracking-tight text-white">
              PayBack Voice
            </span>
          </div>

          <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.6rem] font-bold tracking-tight leading-[1.15] text-white max-w-xl mb-5">
            Capture Deals by Voice. Collect Faster via UPI.
          </h1>
          <p className="text-slate-300 text-base leading-relaxed max-w-lg mb-12">
            Built for Indian retail and wholesale businesses. Record short voice notes in English, Hindi,
            or Kannada to organize customer terms, scheduled deliveries, and WhatsApp payment follow-ups.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 border-t border-slate-800 pt-8 max-w-xl">
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">Voice to Orders</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Turn spoken discounts, advances, and due dates into structured deal records.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">Owner Approval</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Approve deal terms, payment links, and scheduled reminders from one place.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">Customer Ledger</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Keep past quotes, advances, and promised payment dates organized per buyer.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">Scheduled Follow-Ups</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Automate due-date WhatsApp reminders and stage-wise delivery workflows.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 pt-6 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>PayBack Voice</span>
          <span>INR (₹) · IST</span>
        </div>
      </div>

      {/* Right Sign-In Panel */}
      <div className="lg:w-[46%] flex flex-col items-center justify-center p-8 sm:p-12 relative">
        <div className="absolute top-6 right-6">
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        </div>
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <h2 className="font-display text-2xl font-bold text-slate-900 mb-2">
            Sign in
          </h2>
          <p className="text-sm text-slate-600 mb-8">
            Use your Google account to open your store workspace or set up a new outlet.
          </p>

          {error && (
            <div className="mb-6 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={handleSignIn}
            className="w-full flex items-center justify-center gap-3 px-5 py-3 rounded-lg bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-60 text-white font-medium text-sm transition-colors cursor-pointer"
          >
            <span>{signingIn ? 'Connecting...' : 'Continue with Google'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="mt-8 pt-6 border-t border-slate-100 space-y-3">
            <div className="flex items-start gap-2.5 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>
                Private business workspace linked directly to your account.
              </span>
            </div>
            <div className="flex items-start gap-2.5 text-xs text-slate-500">
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>
                Quick setup to start tracking deals, reminders, and UPI collections.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const OnboardingScreen: React.FC<{ user: User } & ThemeProps> = ({
  user,
  theme,
  onToggleTheme,
}) => {
  const [storeName, setStoreName] = useState(() => deriveOutletNameFromUser(user));
  const [businessCategory, setBusinessCategory] = useState<BusinessCategory>('RETAIL');
  const [phone, setPhone] = useState(() => user.phoneNumber || '');
  const [city, setCity] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [loadSampleData, setLoadSampleData] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = onboardingSchema.safeParse({
      storeName,
      businessCategory,
      phone,
      city,
      timezone,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Please complete all required fields.');
      return;
    }

    setSubmitting(true);
    try {
      await bootstrapMerchantWorkspace(parsed.data);
      if (loadSampleData) {
        await seedSampleRetailWorkspace(user.uid);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create merchant workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
      <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between mb-6 pb-6 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#0F766E] text-white flex items-center justify-center">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-slate-900">
                Set Up Your Store Workspace
              </h1>
              <p className="text-xs text-slate-500">
                Signed in as {deriveUserDisplayName(user)} ({user.email || 'Google account'}) · Default currency INR (₹)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button
              type="button"
              onClick={() => void logOut()}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              Store / Business Name
            </label>
            <input
              type="text"
              required
              placeholder="Enter your business / outlet name"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 focus:border-[#0F766E]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Business Category
              </label>
              <select
                value={businessCategory}
                onChange={(e) => setBusinessCategory(e.target.value as BusinessCategory)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 focus:border-[#0F766E]"
              >
                <option value="FURNITURE">Furniture Retailer</option>
                <option value="ELECTRONICS">Electronics Store</option>
                <option value="APPLIANCES">Home Appliances</option>
                <option value="RETAIL">General Retail MSME</option>
                <option value="OTHER">Other B2C Business</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Store Contact Phone
              </label>
              <input
                type="tel"
                placeholder="+91 XXXXX XXXXX"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 focus:border-[#0F766E]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">City</label>
              <input
                type="text"
                required
                placeholder="Enter your city (e.g., Bengaluru, Mumbai)"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 focus:border-[#0F766E]"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Timezone</label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20 focus:border-[#0F766E]"
              >
                <option value="Asia/Kolkata">Asia/Kolkata (IST · UTC+05:30)</option>
                <option value="Asia/Dubai">Asia/Dubai (GST · UTC+04:00)</option>
                <option value="Asia/Singapore">Asia/Singapore (SGT · UTC+08:00)</option>
                <option value="UTC">UTC</option>
              </select>
            </div>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={loadSampleData}
              onChange={(e) => setLoadSampleData(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
            />
            <span className="text-xs text-slate-600 leading-relaxed">
              <strong className="text-slate-900 font-medium block">
                Pre-load sample retail deals & customer records
              </strong>
              Populates 3 sample deals, customer commitments, an overdue follow-up, and a settled UPI record so you can test workflows and recovery right away.
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-60 text-white font-medium text-sm transition-colors cursor-pointer"
          >
            <span>{submitting ? 'Creating Workspace...' : 'Launch Merchant Dashboard'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
