import { getTodayIsoInTimezone } from '../lib/date';
import { rupeesToPaise } from '../lib/money';
import type {
  AgentPendingAction,
  Customer,
  Deal,
  DealWorkflowStepRecord,
  MerchantProfile,
} from '../types/domain';
import { paymentsApi, workflowsApi } from './apiClient';
import {
  createDealRecord,
  createPaymentLinkRecord,
  createPromiseRecord,
  createReminderRecord,
  updateAndApproveDeal,
} from './merchantRepo';

/**
 * Shared executor for all merchant-approved agent actions across AI Assistant and Live Negotiation.
 */
export async function executeApprovedAgentAction(params: {
  action: AgentPendingAction;
  merchant: MerchantProfile;
  outletName: string;
  deals: Deal[];
  customers: Customer[];
  fallbackDeal?: Deal;
  onWorkflowsUpdated?: (steps: DealWorkflowStepRecord[]) => void;
}): Promise<string> {
  const { action, merchant, outletName, deals, customers, fallbackDeal, onWorkflowsUpdated } = params;
  const targetDeal = deals.find((d) => d.id === action.dealId) || fallbackDeal;

  if (action.type === 'PREPARE_PAYMENT_LINK' && action.amountRupees) {
    if (!targetDeal) throw new Error('Target deal no longer exists.');
    const amountPaise = rupeesToPaise(action.amountRupees);
    const linkData = await paymentsApi.createLink({
      dealId: targetDeal.id,
      customerName: targetDeal.customerName,
      customerPhone: targetDeal.customerPhone,
      amountPaise,
      description: `${targetDeal.productName} — ${outletName}`,
    });

    await createPaymentLinkRecord(merchant.id, {
      deal: targetDeal,
      amountPaise,
      provider: linkData.provider,
      paymentLinkId: linkData.paymentLinkId,
      paymentLinkUrl: linkData.paymentLinkUrl,
      expiresAt: linkData.expiresAt,
    });
    return `Approved & created payment link ${linkData.paymentLinkId}.`;
  }

  if (action.type === 'PREPARE_REMINDER') {
    if (!targetDeal) throw new Error('Target deal no longer exists.');
    await createReminderRecord(merchant.id, {
      deal: targetDeal,
      templateName: 'AGENT_PREPARED_FOLLOWUP',
      messagePreview: action.messagePreview || action.description,
      scheduledFor: action.scheduledFor || getTodayIsoInTimezone(merchant.timezone),
      status: 'SCHEDULED',
    });
    return `Approved & scheduled reminder for ${targetDeal.customerName}.`;
  }

  if (action.type === 'UPDATE_PROMISE') {
    const customerId = action.customerId || targetDeal?.customerId || '';
    if (!customerId) throw new Error('Target customer record could not be resolved.');
    await createPromiseRecord(merchant.id, {
      customerId,
      dealId: action.dealId || targetDeal?.id || '',
      customerName: action.customerName,
      promiseText: action.promiseText || action.description,
      promisedDate: action.promisedDate || '',
      promisedAmountPaise: rupeesToPaise(action.amountRupees || 0),
      source: 'AI_AGENT',
    });
    return `Recorded customer promise for ${action.customerName}.`;
  }

  if (action.type === 'PREPARE_WORKFLOW_STEP') {
    if (!targetDeal) throw new Error('Target deal no longer exists.');
    await workflowsApi.createFromDeal({
      dealId: targetDeal.id,
      customerId: targetDeal.customerId,
      customerName: targetDeal.customerName,
      customerPhone: targetDeal.customerPhone,
      steps: [
        {
          stepType: action.stepType || 'DELIVERY_HANDOVER',
          title: action.workflowTitle || targetDeal.productName,
          itemSummary: action.itemSummary || targetDeal.productName,
          scheduledDate: action.scheduledFor || getTodayIsoInTimezone(merchant.timezone),
          scheduledTime: action.scheduledTime || '10:00',
          amountRupees: action.amountRupees ?? null,
          notes: action.notes || null,
        },
      ],
    });
    if (onWorkflowsUpdated) {
      const refreshed = await workflowsApi.list().catch(() => null);
      if (refreshed?.steps) onWorkflowsUpdated(refreshed.steps);
    }
    return `Approved & scheduled business flow for ${targetDeal.customerName}.`;
  }

  if (action.type === 'PREPARE_DEAL_DRAFT') {
    const agreedPaise = rupeesToPaise(action.agreedRupees ?? action.quotedRupees ?? 0);
    const quotedPaise = rupeesToPaise(action.quotedRupees ?? action.agreedRupees ?? 0);
    const discountPaise =
      rupeesToPaise(action.discountRupees ?? 0) || Math.max(0, quotedPaise - agreedPaise);
    const advanceMentionedPaise = rupeesToPaise(action.advanceMentionedRupees ?? 0);
    const productName = action.productName || 'Order';
    const quantity = action.quantity && action.quantity > 0 ? action.quantity : 1;
    const dueDate = action.paymentDueDate || '';

    const dealId = await createDealRecord(merchant.id, {
      customerName: action.customerName,
      customerPhone: action.customerPhone || '',
      productName,
      quantity,
      quotedPaise,
      agreedPaise,
      discountPaise,
      advanceMentionedPaise,
      status: 'NEEDS_REVIEW',
      offerExpiryDate: '',
      paymentDueDate: dueDate,
      paymentTerms: action.paymentTerms || '',
      additionalPromises: action.notes || '',
      language: 'AI Agent',
      transcript: action.description,
      confidence: 0.95,
      missingFields: !dueDate ? ['paymentDueDate'] : [],
      source: 'VOICE',
      voiceJobId: '',
    });

    if (action.nextStatus === 'ACTIVE' || action.nextStatus === 'APPROVED') {
      const draftDeal: Deal = {
        id: dealId,
        merchantId: merchant.id,
        ownerUid: merchant.ownerUid,
        customerId: '',
        customerName: action.customerName,
        customerPhone: action.customerPhone || '',
        productName,
        quantity,
        quotedPaise,
        agreedPaise,
        discountPaise,
        advanceMentionedPaise,
        verifiedPaidPaise: 0,
        outstandingPaise: agreedPaise,
        currency: 'INR',
        status: 'NEEDS_REVIEW',
        offerExpiryDate: '',
        paymentDueDate: dueDate,
        paymentTerms: action.paymentTerms || '',
        additionalPromises: action.notes || '',
        language: 'AI Agent',
        transcript: action.description,
        confidence: 0.95,
        missingFields: [],
        source: 'VOICE',
        voiceJobId: '',
        approvedByUid: '',
        version: 1,
      };
      await updateAndApproveDeal(merchant.id, draftDeal, customers, {
        customerName: draftDeal.customerName,
        customerPhone: draftDeal.customerPhone,
        productName,
        quantity,
        quotedPaise,
        agreedPaise,
        discountPaise,
        advanceMentionedPaise,
        offerExpiryDate: '',
        paymentDueDate: dueDate,
        paymentTerms: action.paymentTerms || '',
        additionalPromises: action.notes || '',
        nextStatus: action.nextStatus,
      });
      return `Created & activated deal for ${action.customerName}.`;
    }

    return `Created deal draft for ${action.customerName} in Needs Review.`;
  }

  if (action.type === 'PREPARE_DEAL_UPDATE') {
    if (!targetDeal) throw new Error('Target deal no longer exists.');
    const agreedPaise =
      action.agreedRupees !== undefined ? rupeesToPaise(action.agreedRupees) : targetDeal.agreedPaise;
    const discountPaise =
      action.discountRupees !== undefined
        ? rupeesToPaise(action.discountRupees)
        : Math.max(0, targetDeal.quotedPaise - agreedPaise);
    const nextStatus = action.nextStatus || targetDeal.status;

    await updateAndApproveDeal(merchant.id, targetDeal, customers, {
      customerName: targetDeal.customerName,
      customerPhone: targetDeal.customerPhone,
      productName: targetDeal.productName,
      quantity: targetDeal.quantity,
      quotedPaise: Math.max(targetDeal.quotedPaise, agreedPaise),
      agreedPaise,
      discountPaise,
      advanceMentionedPaise: targetDeal.advanceMentionedPaise,
      offerExpiryDate: targetDeal.offerExpiryDate,
      paymentDueDate: action.paymentDueDate ?? targetDeal.paymentDueDate,
      paymentTerms: action.paymentTerms ?? targetDeal.paymentTerms,
      additionalPromises: action.notes ?? targetDeal.additionalPromises,
      nextStatus,
    });
    return `Updated deal for ${targetDeal.customerName} (v${targetDeal.version + 1}).`;
  }

  throw new Error(`Unsupported agent action type: ${action.type}`);
}
