import React from 'react';

interface StatusLabelProps {
  status: string;
}

const STATUS_STYLES: Record<string, { text: string; colorClass: string }> = {
  // Deals
  DRAFT: { text: 'Draft', colorClass: 'text-slate-600 dark:text-slate-400' },
  PROCESSING: { text: 'Processing', colorClass: 'text-sky-700 dark:text-sky-400' },
  NEEDS_REVIEW: { text: 'Needs Review', colorClass: 'text-amber-700 dark:text-amber-400' },
  APPROVED: { text: 'Approved', colorClass: 'text-teal-700 dark:text-teal-400' },
  ACTIVE: { text: 'Active', colorClass: 'text-teal-700 dark:text-teal-400' },
  PARTIALLY_PAID: { text: 'Partially Paid', colorClass: 'text-amber-700 dark:text-amber-400' },
  OVERDUE: { text: 'Overdue', colorClass: 'text-red-700 dark:text-red-400' },
  COMPLETED: { text: 'Completed', colorClass: 'text-emerald-700 dark:text-emerald-400' },
  REJECTED: { text: 'Rejected', colorClass: 'text-slate-500 dark:text-slate-400' },
  CANCELLED: { text: 'Cancelled', colorClass: 'text-slate-500 dark:text-slate-400' },
  // Payments
  LINK_CREATED: { text: 'Link Sent', colorClass: 'text-sky-700 dark:text-sky-400' },
  PENDING: { text: 'Pending', colorClass: 'text-amber-700 dark:text-amber-400' },
  PAID: { text: 'Paid', colorClass: 'text-emerald-700 dark:text-emerald-400' },
  PARTIAL: { text: 'Partial Paid', colorClass: 'text-amber-700 dark:text-amber-400' },
  FAILED: { text: 'Failed', colorClass: 'text-red-700 dark:text-red-400' },
  EXPIRED: { text: 'Expired', colorClass: 'text-slate-500 dark:text-slate-400' },
  REFUNDED: { text: 'Refunded', colorClass: 'text-slate-600 dark:text-slate-400' },
  // Reminders & Notifications
  PENDING_APPROVAL: { text: 'Awaiting Approval', colorClass: 'text-amber-700 dark:text-amber-400' },
  SCHEDULED: { text: 'Scheduled', colorClass: 'text-sky-700 dark:text-sky-400' },
  QUEUED_OUTBOX: { text: 'Queued', colorClass: 'text-sky-700 dark:text-sky-400' },
  QUEUED: { text: 'Queued', colorClass: 'text-sky-700 dark:text-sky-400' },
  ACCEPTED_BY_PROVIDER: { text: 'Sent', colorClass: 'text-teal-700 dark:text-teal-400' },
  DELIVERED: { text: 'Delivered', colorClass: 'text-emerald-700 dark:text-emerald-400' },
  SKIPPED_SETTLED: { text: 'Skipped (Settled)', colorClass: 'text-slate-500 dark:text-slate-400' },
  NOTIFIED: { text: 'Notified', colorClass: 'text-teal-700 dark:text-teal-400' },
  // Promises
  OPEN: { text: 'Open', colorClass: 'text-amber-700 dark:text-amber-400' },
  KEPT: { text: 'Kept', colorClass: 'text-emerald-700 dark:text-emerald-400' },
  BROKEN: { text: 'Missed', colorClass: 'text-red-700 dark:text-red-400' },
  RESCHEDULED: { text: 'Rescheduled', colorClass: 'text-sky-700 dark:text-sky-400' },
  // Members
  ACTIVE_MEMBER: { text: 'Active', colorClass: 'text-emerald-700 dark:text-emerald-400' },
  INVITED: { text: 'Invited', colorClass: 'text-amber-700 dark:text-amber-400' },
  REVOKED: { text: 'Revoked', colorClass: 'text-red-700 dark:text-red-400' },
};

export const StatusLabel: React.FC<StatusLabelProps> = ({ status }) => {
  const cfg = STATUS_STYLES[status] || { text: status.replace(/_/g, ' '), colorClass: 'text-slate-700' };
  return (
    <span className={`text-xs font-semibold tracking-tight whitespace-nowrap ${cfg.colorClass}`}>
      {cfg.text}
    </span>
  );
};
