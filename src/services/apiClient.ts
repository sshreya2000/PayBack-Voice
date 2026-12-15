import { apiFetch } from '../lib/firebase';
import type { DealWorkflowStepRecord, ExtractedWorkflowStep, WorkflowStepStatus } from '../types/domain';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; note?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status}).`);
  }
  return data;
}

export const workflowsApi = {
  list(dealId?: string) {
    const qs = dealId ? `?dealId=${encodeURIComponent(dealId)}` : '';
    return requestJson<{ steps: DealWorkflowStepRecord[] }>(`/api/v1/workflows${qs}`);
  },
  createFromDeal(payload: {
    dealId: string;
    customerId?: string;
    customerName: string;
    customerPhone?: string;
    steps: Array<
      Omit<ExtractedWorkflowStep, 'notes' | 'itemSummary'> & {
        itemSummary?: string;
        notes?: string | null;
      }
    >;
  }) {
    return requestJson<{ steps: DealWorkflowStepRecord[] }>('/api/v1/workflows/from-deal', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateStep(
    stepId: string,
    patch: {
      status?: WorkflowStepStatus;
      scheduledDate?: string;
      scheduledTime?: string;
      notes?: string;
    },
  ) {
    return requestJson<{ step: DealWorkflowStepRecord }>(
      `/api/v1/workflows/${encodeURIComponent(stepId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },
  notifyNow(stepId: string) {
    return requestJson<{ dispatched: boolean; note?: string }>(
      `/api/v1/workflows/${encodeURIComponent(stepId)}/notify`,
      { method: 'POST' },
    );
  },
};

export const paymentsApi = {
  createLink(payload: {
    dealId: string;
    customerName: string;
    customerPhone: string;
    amountPaise: number;
    description: string;
  }) {
    return requestJson<{
      provider: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
      paymentLinkId: string;
      paymentLinkUrl: string;
      upiDeepLink?: string;
      expiresAt: string;
      isSimulated: boolean;
      modeLabel: string;
    }>('/api/v1/payments/links', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

export const notificationsApi = {
  dispatch(payload: {
    recipientPhone?: string;
    recipientEmail?: string;
    telegramChatId?: string;
    customerName: string;
    eventType: 'PAYMENT_LINK' | 'PAYMENT_REMINDER' | 'DEAL_CONFIRMATION' | 'PAYMENT_RECEIPT' | 'REMINDER_CANCELLED';
    subject?: string;
    messageBody: string;
    paymentLinkUrl?: string;
    amountText?: string;
  }) {
    return requestJson<{ deliveryState?: string; note?: string }>('/api/v1/notifications/dispatch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
