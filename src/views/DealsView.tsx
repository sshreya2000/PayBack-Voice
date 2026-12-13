import React, { useMemo, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  CreditCard,
  Mic,
  Plus,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { useMerchant } from '../context/MerchantContext';
import { formatDateShort, formatINR, paiseToRupeesString, rupeesToPaise } from '../lib/money';
import { createDealRecord, updateAndApproveDeal } from '../services/merchantRepo';
import type { Deal, DealStatus } from '../types/domain';
import { StatusLabel } from '../components/StatusLabel';

type DealFilter = 'ALL' | 'NEEDS_REVIEW' | 'ACTIVE' | 'PARTIALLY_PAID' | 'OVERDUE' | 'COMPLETED' | 'CLOSED';

export const DealsView: React.FC = () => {
  const {
    merchant,
    deals,
    customers,
    payments,
    selectedDealId,
    setSelectedDealId,
    setActiveNav,
    showToast,
  } = useMerchant();

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<DealFilter>('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create manual deal form
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newProduct, setNewProduct] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newQuoted, setNewQuoted] = useState('');
  const [newAgreed, setNewAgreed] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [newOfferExpiry, setNewOfferExpiry] = useState('');
  const [newTerms, setNewTerms] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit / review selected deal state
  const selectedDeal: Deal | null = useMemo(
    () => deals.find((d) => d.id === selectedDealId) ?? null,
    [deals, selectedDealId],
  );

  const [editMode, setEditMode] = useState(false);
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editProduct, setEditProduct] = useState('');
  const [editAgreed, setEditAgreed] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editTerms, setEditTerms] = useState('');
  const [editPromises, setEditPromises] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const openEditMode = (deal: Deal) => {
    setEditCustomerName(deal.customerName);
    setEditCustomerPhone(deal.customerPhone);
    setEditProduct(deal.productName);
    setEditAgreed(paiseToRupeesString(deal.agreedPaise));
    setEditDueDate(deal.paymentDueDate);
    setEditTerms(deal.paymentTerms);
    setEditPromises(deal.additionalPromises);
    setEditMode(true);
  };

  const filteredDeals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deals.filter((d) => {
      if (filter === 'NEEDS_REVIEW' && !['DRAFT', 'PROCESSING', 'NEEDS_REVIEW'].includes(d.status)) return false;
      if (filter === 'ACTIVE' && !['APPROVED', 'ACTIVE'].includes(d.status)) return false;
      if (filter === 'PARTIALLY_PAID' && d.status !== 'PARTIALLY_PAID') return false;
      if (filter === 'OVERDUE' && d.status !== 'OVERDUE') return false;
      if (filter === 'COMPLETED' && d.status !== 'COMPLETED') return false;
      if (filter === 'CLOSED' && !['REJECTED', 'CANCELLED'].includes(d.status)) return false;
      if (q) {
        return (
          d.customerName.toLowerCase().includes(q) ||
          d.productName.toLowerCase().includes(q) ||
          d.customerPhone.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [deals, search, filter]);

  const handleCreateManualDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!merchant) return;
    if (!newCustomerName.trim() || !newProduct.trim()) {
      showToast('error', 'Customer name and product name are required.');
      return;
    }
    const agreedPaise = rupeesToPaise(newAgreed || newQuoted);
    const quotedPaise = rupeesToPaise(newQuoted || newAgreed);
    const discountPaise = Math.max(0, quotedPaise - agreedPaise);

    setCreating(true);
    try {
      const id = await createDealRecord(merchant.id, {
        customerName: newCustomerName,
        customerPhone: newCustomerPhone,
        productName: newProduct,
        quantity: Number.parseInt(newQty, 10) || 1,
        quotedPaise,
        agreedPaise,
        discountPaise,
        advanceMentionedPaise: 0,
        status: 'NEEDS_REVIEW',
        offerExpiryDate: newOfferExpiry,
        paymentDueDate: newDueDate,
        paymentTerms: newTerms,
        additionalPromises: '',
        language: 'Manual Entry',
        transcript: '',
        confidence: 1,
        missingFields: !newDueDate ? ['paymentDueDate'] : [],
        source: 'MANUAL',
        voiceJobId: '',
      });
      setShowCreateModal(false);
      setNewCustomerName('');
      setNewCustomerPhone('');
      setNewProduct('');
      setNewQuoted('');
      setNewAgreed('');
      setNewDueDate('');
      setNewOfferExpiry('');
      setNewTerms('');
      setSelectedDealId(id);
      showToast('success', 'Deal draft created. Review and approve to activate.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create deal.');
    } finally {
      setCreating(false);
    }
  };

  const handleTransitionDeal = async (deal: Deal, nextStatus: DealStatus) => {
    if (!merchant) return;
    setActionBusy(true);
    try {
      const agreedPaise = editMode ? rupeesToPaise(editAgreed) : deal.agreedPaise;
      await updateAndApproveDeal(merchant.id, deal, customers, {
        customerName: editMode ? editCustomerName : deal.customerName,
        customerPhone: editMode ? editCustomerPhone : deal.customerPhone,
        productName: editMode ? editProduct : deal.productName,
        quantity: deal.quantity,
        quotedPaise: deal.quotedPaise,
        agreedPaise,
        discountPaise: Math.max(0, deal.quotedPaise - agreedPaise),
        advanceMentionedPaise: deal.advanceMentionedPaise,
        offerExpiryDate: deal.offerExpiryDate,
        paymentDueDate: editMode ? editDueDate : deal.paymentDueDate,
        paymentTerms: editMode ? editTerms : deal.paymentTerms,
        additionalPromises: editMode ? editPromises : deal.additionalPromises,
        nextStatus,
      });
      setEditMode(false);
      showToast('success', `Deal updated to ${nextStatus.replace(/_/g, ' ')} (v${deal.version + 1}).`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Deal update failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const dealPayments = useMemo(
    () => (selectedDeal ? payments.filter((p) => p.dealId === selectedDeal.id) : []),
    [payments, selectedDeal],
  );

  const isTerminal = (status: DealStatus) => ['COMPLETED', 'REJECTED', 'CANCELLED'].includes(status);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Deals & Approvals</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Optimistically versioned B2C deal lifecycle with mandatory merchant approval
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Manual Deal</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveNav('voice')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Mic className="w-4 h-4" />
            <span>Voice Deal</span>
          </button>
        </div>
      </div>

      {/* Filters + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {(
            [
              ['ALL', 'All'],
              ['NEEDS_REVIEW', 'Needs Review'],
              ['ACTIVE', 'Active'],
              ['PARTIALLY_PAID', 'Partial'],
              ['OVERDUE', 'Overdue'],
              ['COMPLETED', 'Completed'],
              ['CLOSED', 'Closed'],
            ] as Array<[DealFilter, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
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
            placeholder="Search customer, product, phone..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F766E]"
          />
        </div>
      </div>

      {/* Main Master-Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Table List */}
        <div className={`${selectedDeal ? 'lg:col-span-7' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl overflow-hidden`}>
          {filteredDeals.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-slate-700">No deals match your filter</p>
              <p className="text-xs text-slate-500 mt-1">Record a voice deal or adjust your search criteria.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Customer & Product</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Due</th>
                    <th className="py-3 px-3 text-right">Agreed</th>
                    <th className="py-3 px-4 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredDeals.map((deal) => (
                    <tr
                      key={deal.id}
                      onClick={() => {
                        setSelectedDealId(deal.id);
                        setEditMode(false);
                      }}
                      className={`cursor-pointer transition-colors ${
                        selectedDeal?.id === deal.id ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">{deal.customerName}</p>
                        <p className="text-xs text-slate-500 truncate max-w-[230px]">
                          {deal.productName} · {deal.source === 'VOICE' ? 'Voice' : 'Manual'} · v{deal.version}
                        </p>
                      </td>
                      <td className="py-3 px-3">
                        <StatusLabel status={deal.status} />
                      </td>
                      <td className="py-3 px-3 text-xs font-mono text-slate-600 whitespace-nowrap">
                        {formatDateShort(deal.paymentDueDate)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {formatINR(deal.agreedPaise)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatINR(deal.outstandingPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Deal Detail & Approval Inspector */}
        {selectedDeal && (
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
                  <span className="font-mono">v{selectedDeal.version}</span>
                  <span>·</span>
                  <span>{selectedDeal.source}</span>
                  <span>·</span>
                  <StatusLabel status={selectedDeal.status} />
                </div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  {selectedDeal.customerName}
                </h2>
                <p className="text-sm text-slate-600">{selectedDeal.productName} (Qty {selectedDeal.quantity})</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDealId(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close deal detail"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Financial Summary Strip */}
            <div className="grid grid-cols-3 gap-3 py-3 border-y border-slate-100">
              <div>
                <p className="text-xs text-slate-500">Agreed</p>
                <p className="font-mono text-base font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatINR(selectedDeal.agreedPaise)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Verified Paid</p>
                <p className="font-mono text-base font-bold text-emerald-700 tabular-nums mt-0.5">
                  {formatINR(selectedDeal.verifiedPaidPaise)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Outstanding</p>
                <p className="font-mono text-base font-bold text-amber-700 tabular-nums mt-0.5">
                  {formatINR(selectedDeal.outstandingPaise)}
                </p>
              </div>
            </div>

            {selectedDeal.advanceMentionedPaise > 0 && selectedDeal.verifiedPaidPaise === 0 && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                Voice note mentioned {formatINR(selectedDeal.advanceMentionedPaise)} advance, which is not yet verified in the payment ledger. Confirm via Payment Link / Webhook to settle.
              </p>
            )}

            {/* Edit Form or Read-only Metadata */}
            {editMode ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Customer</label>
                    <input
                      value={editCustomerName}
                      onChange={(e) => setEditCustomerName(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Phone</label>
                    <input
                      value={editCustomerPhone}
                      onChange={(e) => setEditCustomerPhone(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Product</label>
                  <input
                    value={editProduct}
                    onChange={(e) => setEditProduct(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Agreed Price (₹)</label>
                    <input
                      type="number"
                      value={editAgreed}
                      onChange={(e) => setEditAgreed(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Payment Due Date</label>
                    <input
                      type="date"
                      value={editDueDate}
                      onChange={(e) => setEditDueDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Payment Terms</label>
                  <input
                    value={editTerms}
                    onChange={(e) => setEditTerms(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Additional Promises</label>
                  <input
                    value={editPromises}
                    onChange={(e) => setEditPromises(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditMode(false)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleTransitionDeal(selectedDeal, selectedDeal.status)}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-lg cursor-pointer"
                  >
                    Save Version v{selectedDeal.version + 1}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-slate-600">
                <div className="flex justify-between">
                  <span className="text-slate-500">Phone</span>
                  <span className="font-mono text-slate-900">{selectedDeal.customerPhone || 'Not provided'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Quoted / Discount</span>
                  <span className="font-mono text-slate-900">
                    {formatINR(selectedDeal.quotedPaise)} / -{formatINR(selectedDeal.discountPaise)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Offer Expiry</span>
                  <span className="font-mono text-slate-900">{formatDateShort(selectedDeal.offerExpiryDate)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Payment Due Date</span>
                  <span className="font-mono text-slate-900">{formatDateShort(selectedDeal.paymentDueDate)}</span>
                </div>
                {selectedDeal.paymentTerms && (
                  <div className="pt-2 border-t border-slate-100">
                    <p className="text-slate-500 mb-0.5">Payment Terms</p>
                    <p className="text-slate-800">{selectedDeal.paymentTerms}</p>
                  </div>
                )}
                {selectedDeal.additionalPromises && (
                  <div>
                    <p className="text-slate-500 mb-0.5">Recorded Promise</p>
                    <p className="text-slate-800">{selectedDeal.additionalPromises}</p>
                  </div>
                )}
                {selectedDeal.transcript && (
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <p className="text-slate-500 mb-1">
                      Voice Transcript · {selectedDeal.language} · {Math.round(selectedDeal.confidence * 100)}% confidence
                    </p>
                    <p className="text-slate-800 leading-relaxed">&ldquo;{selectedDeal.transcript}&rdquo;</p>
                  </div>
                )}
              </div>
            )}

            {/* Deal Lifecycle Controls */}
            {!isTerminal(selectedDeal.status) && !editMode && (
              <div className="pt-4 border-t border-slate-100 space-y-2.5">
                {['DRAFT', 'PROCESSING', 'NEEDS_REVIEW'].includes(selectedDeal.status) && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleTransitionDeal(selectedDeal, 'ACTIVE')}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Approve & Activate</span>
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleTransitionDeal(selectedDeal, 'REJECTED')}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg cursor-pointer"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>Reject</span>
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openEditMode(selectedDeal)}
                    className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Edit Terms
                  </button>
                  {selectedDeal.outstandingPaise > 0 &&
                    ['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(selectedDeal.status) && (
                      <>
                        <button
                          type="button"
                          onClick={() => setActiveNav('payments')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-slate-800 rounded-lg cursor-pointer"
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>Payment Link</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveNav('reminders')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-lg cursor-pointer"
                        >
                          <Bell className="w-3.5 h-3.5" />
                          <span>Reminder</span>
                        </button>
                      </>
                    )}
                  {['APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE'].includes(selectedDeal.status) && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleTransitionDeal(selectedDeal, 'CANCELLED')}
                      className="px-3 py-2 text-xs font-medium text-slate-500 hover:text-red-700 cursor-pointer"
                    >
                      Cancel Deal
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Linked Payments */}
            {dealPayments.length > 0 && (
              <div className="pt-4 border-t border-slate-100">
                <p className="text-xs font-semibold text-slate-700 mb-2">
                  Linked Payment Ledger ({dealPayments.length})
                </p>
                <div className="space-y-2">
                  {dealPayments.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between text-xs py-2 border-b border-slate-100 last:border-0"
                    >
                      <div>
                        <p className="font-mono text-slate-800">{p.paymentLinkId}</p>
                        <p className="text-slate-500">{p.provider} · {p.paymentMethod || 'Pending'}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono font-semibold text-slate-900">{formatINR(p.amountPaise)}</p>
                        <StatusLabel status={p.status} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Manual Deal Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
              <h2 className="font-display text-lg font-bold text-slate-900">Create Manual Deal</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateManualDeal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Customer Name *</label>
                  <input
                    required
                    value={newCustomerName}
                    onChange={(e) => setNewCustomerName(e.target.value)}
                    placeholder="e.g., Kavitha Rao"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    value={newCustomerPhone}
                    onChange={(e) => setNewCustomerPhone(e.target.value)}
                    placeholder="+91 98450 00000"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Product *</label>
                  <input
                    required
                    value={newProduct}
                    onChange={(e) => setNewProduct(e.target.value)}
                    placeholder="e.g., LG 260L Double Door Fridge"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Qty</label>
                  <input
                    type="number"
                    min={1}
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Quoted Price (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={newQuoted}
                    onChange={(e) => setNewQuoted(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Agreed Final (₹) *</label>
                  <input
                    required
                    type="number"
                    min={1}
                    value={newAgreed}
                    onChange={(e) => setNewAgreed(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Offer Expiry</label>
                  <input
                    type="date"
                    value={newOfferExpiry}
                    onChange={(e) => setNewOfferExpiry(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Due Date</label>
                  <input
                    type="date"
                    value={newDueDate}
                    onChange={(e) => setNewDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payment Terms</label>
                <input
                  value={newTerms}
                  onChange={(e) => setNewTerms(e.target.value)}
                  placeholder="Optional payment commitment notes"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-lg cursor-pointer"
                >
                  {creating ? 'Creating...' : 'Save Deal Draft'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
