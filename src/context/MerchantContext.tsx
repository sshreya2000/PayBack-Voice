import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType, testFirestoreConnection } from '../lib/firebase';
import { deriveUserDisplayName, resolveOutletName } from '../lib/identity';
import { applyTheme, getInitialTheme, type AppTheme } from '../lib/theme';
import { syncMerchantAuthIdentity } from '../services/merchantRepo';
import type {
  AuditLog,
  Customer,
  CustomerPromise,
  Deal,
  MerchantMember,
  MerchantProfile,
  NotificationLog,
  PaymentRecord,
  ReminderRecord,
} from '../types/domain';

export type NavSection =
  | 'dashboard'
  | 'voice'
  | 'deals'
  | 'workflows'
  | 'customers'
  | 'payments'
  | 'reminders'
  | 'assistant'
  | 'notifications'
  | 'team'
  | 'settings'
  | 'admin';

interface MerchantContextValue {
  user: User | null;
  authReady: boolean;
  merchant: MerchantProfile | null;
  outletName: string;
  ownerDisplayName: string;
  syncOutletFromLogin: () => Promise<void>;
  merchantLoading: boolean;
  isSystemAdmin: boolean;
  customers: Customer[];
  deals: Deal[];
  payments: PaymentRecord[];
  reminders: ReminderRecord[];
  notifications: NotificationLog[];
  promises: CustomerPromise[];
  members: MerchantMember[];
  auditLogs: AuditLog[];
  activeNav: NavSection;
  setActiveNav: (nav: NavSection) => void;
  selectedDealId: string | null;
  setSelectedDealId: (id: string | null) => void;
  selectedCustomerId: string | null;
  setSelectedCustomerId: (id: string | null) => void;
  toast: { type: 'success' | 'error' | 'info'; message: string } | null;
  showToast: (type: 'success' | 'error' | 'info', message: string) => void;
  theme: AppTheme;
  toggleTheme: () => void;
}

const MerchantContext = createContext<MerchantContextValue | null>(null);

export const MerchantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [merchant, setMerchant] = useState<MerchantProfile | null>(null);
  const [merchantLoading, setMerchantLoading] = useState(true);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [reminders, setReminders] = useState<ReminderRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [promises, setPromises] = useState<CustomerPromise[]>([]);
  const [members, setMembers] = useState<MerchantMember[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [theme, setTheme] = useState<AppTheme>(() => getInitialTheme());
  const [hasAdminDoc, setHasAdminDoc] = useState(false);
  const syncedAuthKeyRef = useRef<string>('');

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: AppTheme = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      return next;
    });
  }, []);

  const showToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    setToast({ type, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }, []);

  useEffect(() => {
    void testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setMerchant(null);
        setMerchantLoading(false);
        setCustomers([]);
        setDeals([]);
        setPayments([]);
        setReminders([]);
        setNotifications([]);
        setPromises([]);
        setMembers([]);
        setAuditLogs([]);
      }
    });
    return unsub;
  }, []);

  const uid = user?.uid ?? null;

  // Listen to Merchant Profile
  useEffect(() => {
    if (!authReady || !uid) return;
    setMerchantLoading(true);
    const merchantRef = doc(db, 'merchants', uid);
    const unsub = onSnapshot(
      merchantRef,
      (snap) => {
        if (snap.exists()) {
          setMerchant({ id: snap.id, ...(snap.data() as Omit<MerchantProfile, 'id'>) });
        } else {
          setMerchant(null);
        }
        setMerchantLoading(false);
      },
      (err) => {
        setMerchantLoading(false);
        handleFirestoreError(err, OperationType.GET, `merchants/${uid}`);
      },
    );
    return unsub;
  }, [authReady, uid]);

  const merchantId = merchant?.id ?? null;

  // Subscribe to tenant-isolated subcollections ONLY after merchant workspace exists
  useEffect(() => {
    if (!authReady || !uid || !merchantId) return;

    const unsubscribers: Array<() => void> = [];

    const bind = <T extends { id: string }>(
      subcol: string,
      setter: React.Dispatch<React.SetStateAction<T[]>>,
      maxDocs = 60,
    ) => {
      const colPath = `merchants/${merchantId}/${subcol}`;
      const q = query(
        collection(db, 'merchants', merchantId, subcol),
        where('ownerUid', '==', uid),
        orderBy('createdAt', 'desc'),
        limit(maxDocs),
      );
      const u = onSnapshot(
        q,
        (snap) => {
          setter(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<T, 'id'>) } as T)));
        },
        (err) => {
          // Fallback without composite orderBy if index is still building
          if (err.message?.includes('index')) {
            const fallbackQ = query(
              collection(db, 'merchants', merchantId, subcol),
              where('ownerUid', '==', uid),
              limit(maxDocs),
            );
            const fu = onSnapshot(
              fallbackQ,
              (snap) => {
                setter(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<T, 'id'>) } as T)));
              },
              (err2) => handleFirestoreError(err2, OperationType.LIST, colPath),
            );
            unsubscribers.push(fu);
            return;
          }
          handleFirestoreError(err, OperationType.LIST, colPath);
        },
      );
      unsubscribers.push(u);
    };

    bind<Customer>('customers', setCustomers, 80);
    bind<Deal>('deals', setDeals, 80);
    bind<PaymentRecord>('payments', setPayments, 80);
    bind<ReminderRecord>('reminders', setReminders, 80);
    bind<NotificationLog>('notifications', setNotifications, 60);
    bind<CustomerPromise>('promises', setPromises, 80);
    bind<MerchantMember>('members', setMembers, 30);
    bind<AuditLog>('auditLogs', setAuditLogs, 80);

    return () => {
      for (const u of unsubscribers) u();
    };
  }, [authReady, uid, merchantId]);

  // Resolve admin doc status cleanly without hardcoding developer emails in source
  useEffect(() => {
    if (!authReady || !uid) {
      setHasAdminDoc(false);
      return;
    }
    getDoc(doc(db, 'admins', uid))
      .then((snap) => setHasAdminDoc(snap.exists()))
      .catch(() => setHasAdminDoc(false));
  }, [authReady, uid]);

  // Sync outlet name and profile identity from active Firebase login details
  useEffect(() => {
    if (!authReady || !user || !merchant || !merchant.onboardingCompleted) return;
    const syncKey = `${user.uid}|${user.displayName || ''}|${user.email || ''}`;
    if (syncedAuthKeyRef.current === syncKey) return;
    syncedAuthKeyRef.current = syncKey;
    void syncMerchantAuthIdentity(merchant, user).catch(() => {
      // Non-blocking background sync
    });
  }, [authReady, user, merchant]);

  const outletName = useMemo(() => resolveOutletName(merchant, user), [merchant, user]);
  const ownerDisplayName = useMemo(() => deriveUserDisplayName(user), [user]);

  const syncOutletFromLogin = useCallback(async () => {
    if (!merchant || !user) return;
    const updated = await syncMerchantAuthIdentity(merchant, user, { forceOutletSync: true });
    showToast(
      'success',
      `Outlet name synced to "${updated || outletName}" from your account details.`,
    );
  }, [merchant, user, outletName, showToast]);

  const isSystemAdmin = useMemo(() => {
    if (!user?.emailVerified) return false;
    if (hasAdminDoc) return true;
    const configuredAdmins = String(import.meta.env.VITE_SYSTEM_ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    return Boolean(user.email && configuredAdmins.includes(user.email.toLowerCase()));
  }, [user?.email, user?.emailVerified, hasAdminDoc]);

  const contextValue = useMemo<MerchantContextValue>(
    () => ({
      user,
      authReady,
      merchant,
      outletName,
      ownerDisplayName,
      syncOutletFromLogin,
      merchantLoading,
      isSystemAdmin,
      customers,
      deals,
      payments,
      reminders,
      notifications,
      promises,
      members,
      auditLogs,
      activeNav,
      setActiveNav,
      selectedDealId,
      setSelectedDealId,
      selectedCustomerId,
      setSelectedCustomerId,
      toast,
      showToast,
      theme,
      toggleTheme,
    }),
    [
      user,
      authReady,
      merchant,
      outletName,
      ownerDisplayName,
      syncOutletFromLogin,
      merchantLoading,
      isSystemAdmin,
      customers,
      deals,
      payments,
      reminders,
      notifications,
      promises,
      members,
      auditLogs,
      activeNav,
      selectedDealId,
      selectedCustomerId,
      toast,
      showToast,
      theme,
      toggleTheme,
    ],
  );

  return (
    <MerchantContext.Provider value={contextValue}>
      {children}
    </MerchantContext.Provider>
  );
};

export function useMerchant() {
  const ctx = useContext(MerchantContext);
  if (!ctx) throw new Error('useMerchant must be used inside MerchantProvider');
  return ctx;
}
