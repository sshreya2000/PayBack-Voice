import { z } from 'zod';

export type UserRole = 'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE' | 'SYSTEM_ADMIN';

export type BusinessCategory = 'FURNITURE' | 'ELECTRONICS' | 'APPLIANCES' | 'RETAIL' | 'OTHER';

export type DealStatus =
  | 'DRAFT'
  | 'PROCESSING'
  | 'NEEDS_REVIEW'
  | 'APPROVED'
  | 'ACTIVE'
  | 'PARTIALLY_PAID'
  | 'OVERDUE'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'LINK_CREATED'
  | 'PENDING'
  | 'PAID'
  | 'PARTIAL'
  | 'FAILED'
  | 'EXPIRED'
  | 'REFUNDED';

export type ReminderStatus =
  | 'PENDING_APPROVAL'
  | 'SCHEDULED'
  | 'QUEUED_OUTBOX'
  | 'ACCEPTED_BY_PROVIDER'
  | 'DELIVERED'
  | 'FAILED'
  | 'CANCELLED'
  | 'SKIPPED_SETTLED';

export type AuditCategory =
  | 'DEAL'
  | 'PAYMENT'
  | 'REMINDER'
  | 'CUSTOMER'
  | 'AGENT_TOOL'
  | 'WEBHOOK'
  | 'AUTH'
  | 'OUTBOX';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  merchantId: string;
  role: 'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MerchantProfile {
  id: string;
  ownerUid: string;
  storeName: string;
  businessCategory: BusinessCategory;
  phone: string;
  city: string;
  currency: 'INR';
  timezone: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  whatsappNotificationsEnabled: boolean;
  autoRemindersEnabled: boolean;
  onboardingCompleted: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MerchantMember {
  id: string;
  merchantId: string;
  ownerUid: string;
  email: string;
  fullName: string;
  role: 'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE';
  canApproveDeals: boolean;
  status: 'ACTIVE' | 'INVITED' | 'REVOKED';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Customer {
  id: string;
  merchantId: string;
  ownerUid: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  optedOutReminders: boolean;
  totalDealsCount: number;
  totalAgreedPaise: number;
  totalPaidPaise: number;
  outstandingPaise: number;
  lastPromiseText: string;
  lastPromiseDate: string;
  version: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Deal {
  id: string;
  merchantId: string;
  ownerUid: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  productName: string;
  quantity: number;
  quotedPaise: number;
  agreedPaise: number;
  discountPaise: number;
  advanceMentionedPaise: number;
  verifiedPaidPaise: number;
  outstandingPaise: number;
  currency: 'INR';
  status: DealStatus;
  offerExpiryDate: string;
  paymentDueDate: string;
  paymentTerms: string;
  additionalPromises: string;
  language: string;
  transcript: string;
  confidence: number;
  missingFields: string[];
  source: 'VOICE' | 'MANUAL';
  voiceJobId: string;
  approvedByUid: string;
  version: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PaymentRecord {
  id: string;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerId: string;
  customerName: string;
  provider: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
  providerEventId: string;
  paymentLinkId: string;
  paymentLinkUrl: string;
  amountPaise: number;
  currency: 'INR';
  status: PaymentStatus;
  webhookVerified: boolean;
  webhookSignature: string;
  paymentMethod: string;
  expiresAt: string;
  settledAt: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ReminderRecord {
  id: string;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  channel: 'WHATSAPP_MOCK' | 'WHATSAPP_CLOUD' | 'SMS_MOCK';
  templateName: string;
  messagePreview: string;
  scheduledFor: string;
  status: ReminderStatus;
  retryCount: number;
  lastError: string;
  approvedByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface NotificationLog {
  id: string;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerName: string;
  recipientPhone: string;
  channel: 'WHATSAPP_MOCK' | 'WHATSAPP_CLOUD';
  eventType: 'PAYMENT_LINK' | 'PAYMENT_REMINDER' | 'DEAL_CONFIRMATION' | 'PAYMENT_RECEIPT' | 'REMINDER_CANCELLED';
  messageBody: string;
  providerMode: 'MOCK' | 'LIVE';
  deliveryState: 'QUEUED' | 'ACCEPTED_BY_PROVIDER' | 'DELIVERED' | 'FAILED';
  providerMessageId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CustomerPromise {
  id: string;
  merchantId: string;
  ownerUid: string;
  customerId: string;
  dealId: string;
  customerName: string;
  promiseText: string;
  promisedDate: string;
  promisedAmountPaise: number;
  status: 'OPEN' | 'KEPT' | 'BROKEN' | 'RESCHEDULED';
  source: 'VOICE_EXTRACTION' | 'MANUAL' | 'AI_AGENT';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AuditLog {
  id: string;
  merchantId: string;
  ownerUid: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  category: AuditCategory;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt?: unknown;
}

export type WorkflowStepType =
  | 'PAYMENT_ADVANCE'
  | 'PAYMENT_BALANCE'
  | 'DELIVERY_HANDOVER'
  | 'FOLLOW_UP'
  | 'OTHER';

export type WorkflowStepStatus = 'PENDING' | 'SCHEDULED' | 'NOTIFIED' | 'COMPLETED' | 'CANCELLED';

export interface ExtractedWorkflowStep {
  stepType: WorkflowStepType;
  title: string;
  itemSummary: string;
  scheduledDate: string | null;
  scheduledTime: string | null;
  amountRupees: number | null;
  notes: string | null;
}

export interface DealWorkflowStepRecord {
  id: string;
  merchantId: string;
  ownerUid: string;
  dealId: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  stepOrder: number;
  stepType: WorkflowStepType;
  title: string;
  itemSummary: string;
  scheduledDate: string;
  scheduledTime: string;
  amountPaise: number;
  status: WorkflowStepStatus;
  linkedReminderId: string;
  notes: string;
  completedAt: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExtractedDealResult {
  customerName: string | null;
  customerPhone: string | null;
  productName: string | null;
  quantity: number | null;
  quotedPrice: number | null;
  agreedPrice: number | null;
  discount: number | null;
  advanceMentioned: number | null;
  currency: 'INR';
  offerExpiryDate: string | null;
  paymentDueDate: string | null;
  paymentTerms: string | null;
  additionalPromises: string | null;
  workflowSteps?: ExtractedWorkflowStep[];
  language: string;
  originalTranscript: string;
  confidence: number;
  missingFields: string[];
  warnings: string[];
}

export interface VoiceJobResponse {
  jobId: string;
  status: 'UPLOADING' | 'PROCESSING' | 'NEEDS_REVIEW' | 'APPROVED' | 'FAILED';
  deduplicated?: boolean;
  elapsedMs?: number;
  storageUri?: string;
  storageProvider?: string;
  error?: string;
  extraction?: ExtractedDealResult;
}

export interface AgentPendingAction {
  id: string;
  type:
    | 'PREPARE_PAYMENT_LINK'
    | 'PREPARE_REMINDER'
    | 'UPDATE_PROMISE'
    | 'PREPARE_WORKFLOW_STEP'
    | 'PREPARE_DEAL_DRAFT'
    | 'PREPARE_DEAL_UPDATE';
  title: string;
  description: string;
  dealId?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  productName?: string;
  quantity?: number;
  quotedRupees?: number;
  agreedRupees?: number;
  discountRupees?: number;
  advanceMentionedRupees?: number;
  paymentDueDate?: string;
  paymentTerms?: string;
  nextStatus?: DealStatus;
  amountRupees?: number;
  scheduledFor?: string;
  scheduledTime?: string;
  stepType?: WorkflowStepType;
  workflowTitle?: string;
  itemSummary?: string;
  notes?: string;
  messagePreview?: string;
  promiseText?: string;
  promisedDate?: string;
  guardrailWarnings?: string[];
}

export interface AgentToolTrace {
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  authorized: boolean;
}

export interface AgentChatResponse {
  reply: string;
  toolCallsExecuted: AgentToolTrace[];
  pendingApprovalActions: AgentPendingAction[];
}

export const onboardingSchema = z.object({
  storeName: z.string().trim().min(2, 'Store name must be at least 2 characters').max(120),
  businessCategory: z.enum(['FURNITURE', 'ELECTRONICS', 'APPLIANCES', 'RETAIL', 'OTHER']),
  phone: z.string().trim().max(32),
  city: z.string().trim().min(2, 'City is required').max(80),
  timezone: z.string().trim().min(1).max(64),
});

export const customerFormSchema = z.object({
  name: z.string().trim().min(1, 'Customer name is required').max(120),
  phone: z.string().trim().max(32),
  email: z.string().trim().max(160),
  address: z.string().trim().max(300),
  notes: z.string().trim().max(1000),
});
