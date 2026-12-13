import React, { useMemo, useState } from 'react';
import { BellOff, Check, Plus, Search, UserPlus, X } from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { formatDateShort, formatINR, rupeesToPaise } from '../lib/money';
import {
  createCustomer,
  createPromiseRecord,
  updateCustomer,
  updatePromiseStatus,
} from '../services/merchantRepo';
import { customerFormSchema, type Customer } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

export const CustomersView: React.FC = () => {
  const {
    merchant,
    customers,
    deals,
    payments,
    promises,
    notifications,
    selectedCustomerId,
    setSelectedCustomerId,
    setSelectedDealId,
    setActiveNav,
    showToast,
  } = useMerchant();

  const [search, setSearch] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);

  // Add customer fields
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Log new promise fields
  const [promiseText, setPromiseText] = useState('');
  const [promiseDate, setPromiseDate] = useState('');
  const [promiseAmount, setPromiseAmount] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q),
    );
  }, [customers, search]);

  const selectedCustomer: Customer | null = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId],
  );

  const custDeals = useMemo(
    () =>
      selectedCustomer
        ? deals.filter(
            (d) =>
              d.customerId === selectedCustomer.id ||
              d.customerName.toLowerCase() === selectedCustomer.name.toLowerCase(),
          )
        : [],
    [deals, selectedCustomer],
  );

  const custPayments = useMemo(
    () =>
      selectedCustomer
        ? payments.filter(
            (p) =>
              p.customerId === selectedCustomer.id ||
              p.customerName.toLowerCase() === selectedCustomer.name.toLowerCase(),
          )
        : [],
    [payments, selectedCustomer],
  );

  const custPromises = useMemo(
    () =>
      selectedCustomer
        ? promises.filter((p) => p.customerId === selectedCustomer.id)
        : [],
    [promises, selectedCustomer],
  );

  const custNotifs = useMemo(
    () =>
      selectedCustomer
        ? notifications.filter(
            (n) => n.customerName.toLowerCase() === selectedCustomer.name.toLowerCase(),
          )
        : [],
    [notifications, selectedCustomer],
  );

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant) return;
    const parsed = customerFormSchema.safeParse({ name, phone, email, address, notes });
    if (!parsed.success) {
      showToast('error', parsed.error.issues[0]?.message || 'Please check customer details.');
      return;
    }
    setSubmitting(true);
    try {
      const id = await createCustomer(merchant.id, parsed.data);
      setShowAddModal(false);
      setName('');
      setPhone('');
      setEmail('');
      setAddress('');
      setNotes('');
      setSelectedCustomerId(id);
      showToast('success', `Customer "${parsed.data.name}" added to Customer Memory.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create customer.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleOptOut = async (cust: Customer) => {
    if (!merchant) return;
    try {
      await updateCustomer(merchant.id, cust, { optedOutReminders: !cust.optedOutReminders });
      showToast(
        'info',
        !cust.optedOutReminders
          ? `${cust.name} opted out of automated reminders.`
          : `Re-enabled reminders for ${cust.name}.`,
      );
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleAddPromise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant || !selectedCustomer || !promiseText.trim()) return;
    try {
      await createPromiseRecord(merchant.id, {
        customerId: selectedCustomer.id,
        dealId: custDeals[0]?.id || '',
        customerName: selectedCustomer.name,
        promiseText: promiseText.trim(),
        promisedDate: promiseDate,
        promisedAmountPaise: rupeesToPaise(promiseAmount),
        source: 'MANUAL',
      });
      await updateCustomer(merchant.id, selectedCustomer, {
        lastPromiseText: promiseText.trim().slice(0, 300),
        lastPromiseDate: promiseDate,
      });
      setPromiseText('');
      setPromiseDate('');
      setPromiseAmount('');
      showToast('success', 'Customer promise recorded in memory.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save promise.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Customer Memory</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Structured purchase history, verified balances, promises, and communication logs
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, email..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg whitespace-nowrap cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add Customer</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Customer Directory Table */}
        <div className={`${selectedCustomer ? 'lg:col-span-6' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl overflow-hidden`}>
          {filtered.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-slate-700">No customers found</p>
              <p className="text-xs text-slate-500 mt-1">Add a customer manually or approve a voice deal to link them automatically.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-3 text-right">Deals</th>
                    <th className="py-3 px-3 text-right">Verified Paid</th>
                    <th className="py-3 px-4 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedCustomerId(c.id)}
                      className={`cursor-pointer transition-colors ${
                        selectedCustomer?.id === c.id ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">{c.name}</p>
                        <p className="text-xs text-slate-500">
                          {c.phone || 'No phone'}
                          {c.optedOutReminders ? ' · Reminders Opted Out' : ''}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {c.totalDealsCount}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs text-emerald-700 tabular-nums">
                        {formatINR(c.totalPaidPaise)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(c.outstandingPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Customer Memory Profile */}
        {selectedCustomer && (
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
            <div className="flex items-start justify-between pb-4 border-b border-slate-100">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  {selectedCustomer.name}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedCustomer.phone || 'No phone'}
                  {selectedCustomer.email ? ` · ${selectedCustomer.email}` : ''}
                  {selectedCustomer.address ? ` · ${selectedCustomer.address}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleOptOut(selectedCustomer)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                    selectedCustomer.optedOutReminders
                      ? 'bg-red-50 text-red-700 border-red-200'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <BellOff className="w-3.5 h-3.5" />
                  <span>{selectedCustomer.optedOutReminders ? 'Opted Out' : 'Reminders On'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCustomerId(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Balance Summary */}
            <div className="grid grid-cols-3 gap-3 py-3 border-b border-slate-100">
              <div>
                <p className="text-xs text-slate-500">Total Agreed</p>
                <p className="font-mono text-base font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatINR(selectedCustomer.totalAgreedPaise)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Verified Paid</p>
                <p className="font-mono text-base font-bold text-emerald-700 tabular-nums mt-0.5">
                  {formatINR(selectedCustomer.totalPaidPaise)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Outstanding</p>
                <p className="font-mono text-base font-bold text-amber-700 tabular-nums mt-0.5">
                  {formatINR(selectedCustomer.outstandingPaise)}
                </p>
              </div>
            </div>

            {/* Promises Memory */}
            <div>
              <h3 className="text-xs font-semibold text-slate-700 mb-2">
                Recorded Customer Promises ({custPromises.length})
              </h3>
              {custPromises.length === 0 ? (
                <p className="text-xs text-slate-500">No promises recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 mb-3">
                  {custPromises.map((pr) => (
                    <div key={pr.id} className="py-2.5 flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs text-slate-900">{pr.promiseText}</p>
                        <p className="text-xs text-slate-500 font-mono mt-0.5">
                          Due: {formatDateShort(pr.promisedDate)} · {formatINR(pr.promisedAmountPaise)} · <StatusLabel status={pr.status} />
                        </p>
                      </div>
                      {pr.status === 'OPEN' && merchant && (
                        <button
                          type="button"
                          onClick={() => void updatePromiseStatus(merchant.id, pr.id, 'KEPT')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline shrink-0 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Mark Kept</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleAddPromise} className="flex flex-col sm:flex-row gap-2 pt-2">
                <input
                  value={promiseText}
                  onChange={(e) => setPromiseText(e.target.value)}
                  placeholder="Log a new customer promise..."
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <input
                  type="date"
                  value={promiseDate}
                  onChange={(e) => setPromiseDate(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                />
                <input
                  type="number"
                  placeholder="₹ Amt"
                  value={promiseAmount}
                  onChange={(e) => setPromiseAmount(e.target.value)}
                  className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Log</span>
                </button>
              </form>
            </div>

            {/* Deal History */}
            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-slate-700 mb-2">
                Deal History ({custDeals.length})
              </h3>
              <div className="divide-y divide-slate-100">
                {custDeals.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setSelectedDealId(d.id);
                      setActiveNav('deals');
                    }}
                    className="w-full py-2.5 flex items-center justify-between text-left hover:bg-slate-50 px-2 rounded cursor-pointer"
                  >
                    <div>
                      <p className="text-xs font-medium text-slate-900">{d.productName}</p>
                      <p className="text-xs text-slate-500">
                        Due {formatDateShort(d.paymentDueDate)} · <StatusLabel status={d.status} />
                      </p>
                    </div>
                    <div className="text-right font-mono text-xs tabular-nums">
                      <p className="font-semibold text-slate-900">{formatINR(d.agreedPaise)}</p>
                      <p className="text-amber-700">Bal {formatINR(d.outstandingPaise)}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Payment & Communication History Summary */}
            <div className="pt-4 border-t border-slate-100 grid grid-cols-2 gap-4 text-xs">
              <div>
                <p className="font-semibold text-slate-700 mb-1">Payments ({custPayments.length})</p>
                {custPayments.slice(0, 3).map((p) => (
                  <p key={p.id} className="text-slate-600 font-mono truncate">
                    {formatINR(p.amountPaise)} · {p.status}
                  </p>
                ))}
                {custPayments.length === 0 && <p className="text-slate-400">No payments yet</p>}
              </div>
              <div>
                <p className="font-semibold text-slate-700 mb-1">Notifications ({custNotifs.length})</p>
                {custNotifs.slice(0, 3).map((n) => (
                  <p key={n.id} className="text-slate-600 truncate">
                    {n.eventType} · {n.deliveryState}
                  </p>
                ))}
                {custNotifs.length === 0 && <p className="text-slate-400">No notifications sent</p>}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add Customer Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
              <h2 className="font-display text-lg font-bold text-slate-900">Add Customer</h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomer} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98450 00000"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
