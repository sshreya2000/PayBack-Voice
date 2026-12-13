import React, { useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  CreditCard,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  Settings,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen, OnboardingScreen } from './components/AuthOnboarding';
import { MerchantProvider, useMerchant, type NavSection } from './context/MerchantContext';
import { logOut } from './lib/firebase';
import { DashboardView } from './views/DashboardView';
import { VoiceCaptureView } from './views/VoiceCaptureView';
import { DealsView } from './views/DealsView';
import { CustomersView } from './views/CustomersView';
import { PaymentsView } from './views/PaymentsView';
import { RemindersView } from './views/RemindersView';
import { AssistantView } from './views/AssistantView';
import { NotificationsView } from './views/NotificationsView';
import { SettingsView, TeamView } from './views/SettingsTeamView';
import { AdminOpsView } from './views/AdminOpsView';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'voice', label: 'Voice Capture', icon: Mic },
  { id: 'deals', label: 'Deals', icon: FileText },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'reminders', label: 'Reminders', icon: Bell },
  { id: 'assistant', label: 'AI Assistant', icon: Bot },
  { id: 'notifications', label: 'Notifications', icon: MessageSquare },
  { id: 'team', label: 'Team & RBAC', icon: UsersRound },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'admin', label: 'Audit & Ops', icon: Activity },
];

const NAV_TITLES: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  voice: 'Voice Deal Capture',
  deals: 'Deals & Approvals',
  customers: 'Customer Memory',
  payments: 'Payments & Ledger',
  reminders: 'Reminder Engine',
  assistant: 'AI Assistant',
  notifications: 'Notifications Outbox',
  team: 'Team & RBAC',
  settings: 'Merchant Settings',
  admin: 'Audit & Operations',
};

const WorkspaceShell: React.FC = () => {
  const {
    user,
    authReady,
    merchant,
    merchantLoading,
    activeNav,
    setActiveNav,
    deals,
    toast,
  } = useMerchant();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (!authReady || (user && merchantLoading)) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 border-2 border-[#0F766E] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-500">Loading PayBack Voice workspace...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  if (!merchant || !merchant.onboardingCompleted) {
    return <OnboardingScreen user={user} />;
  }

  const pendingApprovals = deals.filter((d) =>
    ['DRAFT', 'NEEDS_REVIEW', 'PROCESSING'].includes(d.status),
  ).length;

  const renderActiveView = () => {
    switch (activeNav) {
      case 'dashboard':
        return <DashboardView />;
      case 'voice':
        return <VoiceCaptureView />;
      case 'deals':
        return <DealsView />;
      case 'customers':
        return <CustomersView />;
      case 'payments':
        return <PaymentsView />;
      case 'reminders':
        return <RemindersView />;
      case 'assistant':
        return <AssistantView />;
      case 'notifications':
        return <NotificationsView />;
      case 'team':
        return <TeamView />;
      case 'settings':
        return <SettingsView />;
      case 'admin':
        return <AdminOpsView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-[#0F172A] text-slate-300 fixed inset-y-0 left-0 z-30">
        <div className="h-16 px-6 flex items-center gap-3 border-b border-slate-800">
          <div className="w-8 h-8 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
            <Mic className="w-4 h-4" />
          </div>
          <span className="font-display font-bold text-base text-white tracking-tight whitespace-nowrap">
            PayBack Voice
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
                }`}
              >
                <span className="flex items-center gap-3 whitespace-nowrap">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-teal-400' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </span>
                {item.id === 'deals' && pendingApprovals > 0 && (
                  <span className="font-mono text-xs text-amber-400 tabular-nums">
                    {pendingApprovals}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800">
          <p className="text-xs font-medium text-white truncate">{merchant.storeName}</p>
          <p className="text-[11px] text-slate-400 truncate mt-0.5">{user.email}</p>
          <button
            type="button"
            onClick={() => void logOut()}
            className="mt-3 inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-[#0F172A] text-slate-300 flex flex-col h-full">
            <div className="h-14 px-5 flex items-center justify-between border-b border-slate-800">
              <span className="font-display font-bold text-white">PayBack Voice</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNav(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      active ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => void logOut()}
                className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign out</span>
              </button>
            </div>
          </div>
          <div className="flex-1 bg-slate-900/50" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action on right */}
        <header className="sticky top-0 z-20 h-14 lg:h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 truncate hidden sm:inline">{merchant.storeName}</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-semibold text-slate-900 truncate">{NAV_TITLES[activeNav]}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveNav('voice')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Record Voice Deal</span>
          </button>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 max-w-[1280px] w-full mx-auto">
          {renderActiveView()}
        </main>

        {/* Compact Mobile Bottom Navigation (<= 15% viewport height) */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white border-t border-slate-200 grid grid-cols-5 items-center px-1">
          {(
            [
              { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
              { id: 'deals', label: 'Deals', icon: FileText },
              { id: 'voice', label: 'Speak', icon: Mic },
              { id: 'payments', label: 'Pay', icon: CreditCard },
              { id: 'assistant', label: 'Agent', icon: Bot },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeNav === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveNav(tab.id)}
                className={`flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium ${
                  active ? 'text-[#0F766E]' : 'text-slate-500'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Subtle Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-16 lg:bottom-6 right-4 sm:right-6 z-50 max-w-sm px-4 py-3 rounded-lg border text-xs font-medium shadow-md ${
            toast.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : toast.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-slate-900 border-slate-800 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <MerchantProvider>
        <WorkspaceShell />
      </MerchantProvider>
    </ErrorBoundary>
  );
}
