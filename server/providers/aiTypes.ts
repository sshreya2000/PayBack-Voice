import type { WorkflowStepStatus, WorkflowStepType } from '../../src/types/domain.ts';

export interface MerchantContextSnapshot {
  storeName: string;
  timezone: string;
  todayIso: string;
  customers: Array<{
    id: string;
    name: string;
    phone: string;
    totalDealsCount: number;
    totalAgreedRupees: number;
    totalPaidRupees: number;
    outstandingRupees: number;
    lastPromiseText: string;
    lastPromiseDate: string;
    optedOutReminders: boolean;
  }>;
  deals: Array<{
    id: string;
    customerId: string;
    customerName: string;
    productName: string;
    status: string;
    agreedRupees: number;
    verifiedPaidRupees: number;
    outstandingRupees: number;
    advanceMentionedRupees: number;
    paymentDueDate: string;
    offerExpiryDate: string;
    additionalPromises: string;
  }>;
  promises: Array<{
    id: string;
    customerName: string;
    promiseText: string;
    promisedDate: string;
    promisedAmountRupees: number;
    status: string;
  }>;
  reminders: Array<{
    id: string;
    customerName: string;
    scheduledFor: string;
    status: string;
    templateName: string;
  }>;
  workflows?: Array<{
    id: string;
    dealId: string;
    customerName: string;
    stepType: WorkflowStepType;
    title: string;
    itemSummary: string;
    scheduledDate: string;
    scheduledTime: string;
    amountRupees: number;
    status: WorkflowStepStatus;
  }>;
}

export interface BuyerNegotiationInput {
  buyerMessage: string;
  history: Array<{ role: 'buyer' | 'agent'; text: string }>;
  dealContext: {
    storeName: string;
    customerName: string;
    productName: string;
    agreedRupees: number;
    verifiedPaidRupees: number;
    outstandingRupees: number;
    paymentDueDate: string;
    lastPromiseText: string;
    languageHint: string;
    todayIso: string;
    maxDiscountPercent: number;
  };
}

export interface BuyerNegotiationResponse {
  replyText: string;
  proposedPromiseDate: string | null;
  proposedAmountRupees: number | null;
  shouldSendPaymentLink: boolean;
  sentiment: 'COOPERATIVE' | 'RESCHEDULING' | 'DISPUTING' | 'OPT_OUT';
  warnings: string[];
}
