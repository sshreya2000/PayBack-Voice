import React from 'react';

interface StatusLabelProps {
  status: string;
}

const STATUS_STYLES: Record<string, { text: string; colorClass: string }> = {
  // Deals
  DRAFT: { text: 'Draft', colorClass: 'text-slate-600' },
  PROCESSING: { text: 'Processing', colorClass: 'text-sky-700' },
  NEEDS_REVIEW: { text: 'Needs Review', colorClass: 'text-amber-700' },
  APPROVED: { text: 'Approved', colorClass: 'text-teal-700' },
  ACTIVE: { text: 'Active', colorClass: 'text-teal-700' },
  PARTIALLY_PAID: { text: 'Partially Paid', colorClass: 'text-amber-700' },
  OVERDUE: { text: 'Overdue', colorClass: 'text-red-700' },
  COMPLETED: { text: 'Completed', colorClass: 'text-emerald-700' },
  REJECTED: { text: 'Rejected', colorClass: 'text-slate-500' },
  CANCELLED: { text: 'Cancelled', colorClass: 'text-slate-500' },
  // Payments
  LINK_CREATED: { text: 'Link Created', colorClass: 'text-sky-700' },
  PENDING: { text: 'Pending', colorClass: 'text-amber-700' },
  PAID: { text: 'Verified Paid', colorClass: 'text-emerald-700' },
  PARTIAL: { text: 'Partial Paid', colorClass: 'text-amber-700' },
  FAILED: { text: 'Failed', colorClass: 'text-red-700' },
  EXPIRED: { text: 'Expired', colorClass: 'text-slate-500' },
  REFUNDED: { text: 'Refunded', colorClass: 'text-slate-600' },
  // Reminders & Notifications
  PENDING_APPROVAL: { text: 'Awaiting Approval', colorClass: 'text-amber-700' },
  SCHEDULED: { text: 'Scheduled', colorClass: 'text-sky-700' },
  QUEUED_OUTBOX: { text: 'Queued Outbox', colorClass: 'text-sky-700' },
  QUEUED: { text: 'Queued', colorClass: 'text-sky-700' },
  ACCEPTED_BY_PROVIDER: { text: 'Accepted (Mock)', colorClass: 'text-teal-700' },
  DELIVERED: { text: 'Delivered', colorClass: 'text-emerald-700' },
  SKIPPED_SETTLED: { text: 'Skipped (Settled)', colorClass: 'text-slate-500' },
  // Promises
  OPEN: { text: 'Open', colorClass: 'text-amber-700' },
  KEPT: { text: 'Kept', colorClass: 'text-emerald-700' },
  BROKEN: { text: 'Missed', colorClass: 'text-red-700' },
  RESCHEDULED: { text: 'Rescheduled', colorClass: 'text-sky-700' },
  // Members
  INVITED: { text: 'Invited', colorClass: 'text-amber-700' },
  REVOKED: { text: 'Revoked', colorClass: 'text-red-700' },
};

export const StatusLabel: React.FC<StatusLabelProps> = ({ status }) => {
  const cfg = STATUS_STYLES[status] || { text: status.replace(/_/g, ' '), colorClass: 'text-slate-700' };
  return (
    <span className={`text-xs font-semibold tracking-tight whitespace-nowrap ${cfg.colorClass}`}>
      {cfg.text}
    </span>
  );
};
