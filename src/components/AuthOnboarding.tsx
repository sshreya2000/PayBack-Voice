import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, Mic, ShieldCheck, Store } from 'lucide-react';
import { signInWithGoogle, logOut } from '../lib/firebase';
import { bootstrapMerchantWorkspace, seedSampleRetailWorkspace } from '../services/merchantRepo';
import { onboardingSchema, type BusinessCategory } from '../types/domain';
import type { User } from 'firebase/auth';

export const LoginScreen: React.FC = () => {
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

          <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight leading-[1.15] text-white max-w-xl mb-6">
            Speak the Deal. Remember the Promise. Recover the Payment.
          </h1>
          <p className="text-slate-300 text-base leading-relaxed max-w-lg mb-12">
            Built for Indian furniture, electronics, and retail MSMEs. Record a 10-second voice note in
            English, Hindi, or Kannada—Gemini structures the terms, remembers every customer commitment,
            and prepares verified UPI payment follow-ups under your control.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 border-t border-slate-800 pt-8 max-w-xl">
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">01. Speak & Extract</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Capture verbal discounts, advances, and due dates without typing complex forms.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">02. Merchant-Controlled</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Every deal, payment link, and WhatsApp reminder requires explicit merchant approval.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">03. Customer Memory</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Recall past quotes, verified advances, and promised dates in seconds.
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-teal-400 mb-1">04. Verified Ledger</p>
              <p className="text-sm text-slate-300 leading-relaxed">
                Exact integer-paise INR math with HMAC-signed payment webhook settlement.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 pt-6 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>AIBridge · PayBack Voice Platform</span>
          <span>INR (₹) · Asia/Kolkata</span>
        </div>
      </div>

      {/* Right Sign-In Panel */}
      <div className="lg:w-[46%] flex items-center justify-center p-8 sm:p-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <h2 className="font-display text-2xl font-bold text-slate-900 mb-2">
            Merchant Sign In
          </h2>
          <p className="text-sm text-slate-600 mb-8">
            Sign in with your Google account to access your store workspace or register a new business.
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
            <span>{signingIn ? 'Connecting to Google...' : 'Continue with Google'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="mt-8 pt-6 border-t border-slate-100 space-y-3">
            <div className="flex items-start gap-2.5 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>
                Tenant-isolated merchant ledger. Every business record is strictly scoped to your authenticated merchant ID.
              </span>
            </div>
            <div className="flex items-start gap-2.5 text-xs text-slate-500">
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>
                Zero-config onboarding: reach your live dashboard and voice recorder in under 30 seconds.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const OnboardingScreen: React.FC<{ user: User }> = ({ user }) => {
  const [storeName, setStoreName] = useState('');
  const [businessCategory, setBusinessCategory] = useState<BusinessCategory>('FURNITURE');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('Bengaluru');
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
                Signed in as {user.email} · Default currency INR (₹)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logOut()}
            className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            Sign out
          </button>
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
              placeholder="e.g., Shreyas Teak & Home Furnishings"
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
                placeholder="+91 98450 00000"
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
                Pre-load 3 sample Indian retail deals & customer records
              </strong>
              Includes Priya Sharma&apos;s 3-seater teak sofa deal, an overdue invoice, and a settled UPI order so you can explore analytics, reminders, and the AI assistant right away.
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
