import crypto from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { PaymentProvider } from '../providers/payment.ts';

export type WebhookAction = 'SETTLE_PAID' | 'MARK_FAILED' | 'MARK_REFUNDED' | 'UNKNOWN';

export interface WebhookDocumentRef {
  readonly id: string;
  readonly path: string;
  readonly parentMerchantId?: string;
}

export interface WebhookTransactionContext {
  get(ref: WebhookDocumentRef): Promise<{ exists: boolean; id: string; data(): Record<string, unknown> | undefined }>;
  set(ref: WebhookDocumentRef, data: Record<string, unknown>): void;
  update(ref: WebhookDocumentRef, data: Record<string, unknown>): void;
}

export interface WebhookStore {
  serverTimestamp(): unknown;
  webhookEventRef(eventId: string): WebhookDocumentRef;
  paymentDocRef(merchantId: string, paymentId: string): WebhookDocumentRef;
  dealDocRef(merchantId: string, dealId: string): WebhookDocumentRef;
  customerDocRef(merchantId: string, customerId: string): WebhookDocumentRef;
  auditLogDocRef(merchantId: string, logId: string): WebhookDocumentRef;
  findPaymentByLinkId(paymentLinkId: string, merchantId?: string): Promise<WebhookDocumentRef | null>;
  findPaymentByDealId(
    merchantId: string,
    dealId: string,
    opts?: { status?: string; amountPaise?: number },
  ): Promise<WebhookDocumentRef | null>;
  findSettledPaymentByGatewayPaymentId(
    razorpayPaymentId: string,
  ): Promise<{ merchantId: string; paymentId: string } | null>;
  runTransaction<T>(fn: (tx: WebhookTransactionContext) => Promise<T>): Promise<T>;
}

export interface WebhookProcessingInput {
  routeProvider: string;
  rawBody: string;
  signatureHeader: string;
  eventIdHeader?: string;
  parsedBody: unknown;
}

export interface WebhookProcessingResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

interface ExtractedWebhookFields {
  eventType: string;
  eventId: string;
  action: WebhookAction;
  paymentLinkId: string;
  razorpayPaymentId: string;
  internalPaymentId: string;
  expectedMerchantId: string;
  expectedDealIdExact: string;
  expectedDealRefPrefix: string;
  amountPaise: number | null;
  currency: string;
  paymentMethod: string;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function sanitizeDocId(id: string): string {
  return id.replace(/[\/.#$\[\]]/g, '_').slice(0, 128);
}

function isValidFirestoreId(id: string): boolean {
  return id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);
}

export function mapRazorpayEventToAction(eventType: string): WebhookAction {
  switch (eventType) {
    case 'payment_link.paid':
    case 'payment.captured':
      return 'SETTLE_PAID';
    case 'payment.failed':
      return 'MARK_FAILED';
    case 'refund.processed':
    case 'payment.refunded':
      return 'MARK_REFUNDED';
    default:
      return 'UNKNOWN';
  }
}

function mergeNotes(...noteCandidates: unknown[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const candidate of noteCandidates) {
    const rec = asRecord(candidate);
    if (rec) {
      Object.assign(merged, rec);
    }
  }
  return merged;
}

function extractWebhookFields(
  body: Record<string, unknown>,
  eventIdHeader?: string,
): ExtractedWebhookFields {
  const eventType = typeof body.event === 'string' ? body.event.trim() : '';
  const action = mapRazorpayEventToAction(eventType);

  const payload = asRecord(body.payload);
  const paymentLinkEntity = asRecord(asRecord(payload?.payment_link)?.entity);
  const paymentEntity = asRecord(asRecord(payload?.payment)?.entity);
  const refundEntity = asRecord(asRecord(payload?.refund)?.entity);

  const notes = mergeNotes(paymentLinkEntity?.notes, paymentEntity?.notes, refundEntity?.notes);

  const paymentLinkId = firstNonEmptyString(paymentLinkEntity?.id, body.paymentLinkId);
  const razorpayPaymentId = firstNonEmptyString(refundEntity?.payment_id, paymentEntity?.id);
  const internalPaymentId = firstNonEmptyString(body.paymentId, notes.paymentId);
  const expectedMerchantId = firstNonEmptyString(notes.merchantId, body.merchantId, body.merchantUid);
  const expectedDealIdExact = firstNonEmptyString(notes.dealId, body.dealId);
  const expectedDealRefPrefix = firstNonEmptyString(paymentLinkEntity?.reference_id);

  const eventId = firstNonEmptyString(
    eventIdHeader,
    body.providerEventId,
    action === 'MARK_REFUNDED' ? refundEntity?.id : '',
    paymentEntity?.id,
    paymentLinkEntity?.id,
  );

  const rawAmount =
    action === 'MARK_REFUNDED'
      ? (refundEntity?.amount ?? paymentEntity?.amount ?? body.amountPaise)
      : action === 'SETTLE_PAID'
        ? (paymentEntity?.amount ?? paymentLinkEntity?.amount_paid ?? paymentLinkEntity?.amount ?? body.amountPaise)
        : (paymentEntity?.amount ?? paymentLinkEntity?.amount ?? body.amountPaise);

  const amountPaise =
    typeof rawAmount === 'number' && Number.isInteger(rawAmount) && rawAmount > 0 ? rawAmount : null;

  const currency = firstNonEmptyString(
    refundEntity?.currency,
    paymentEntity?.currency,
    paymentLinkEntity?.currency,
    body.currency,
  ).toUpperCase();

  const rawMethod = firstNonEmptyString(paymentEntity?.method, body.paymentMethod);
  const paymentMethod = rawMethod ? rawMethod.toUpperCase().slice(0, 64) : 'RAZORPAY';

  return {
    eventType,
    eventId,
    action,
    paymentLinkId,
    razorpayPaymentId,
    internalPaymentId,
    expectedMerchantId,
    expectedDealIdExact,
    expectedDealRefPrefix,
    amountPaise,
    currency,
    paymentMethod,
  };
}

function validateRouteProvider(routeProviderRaw: string, paymentProvider: PaymentProvider): string | null {
  const routeProvider = routeProviderRaw.trim().toLowerCase();
  if (routeProvider !== 'razorpay' && routeProvider !== 'mock') {
    return `Unsupported payment webhook provider "${routeProviderRaw}".`;
  }
  if (routeProvider === 'mock' && !paymentProvider.isMock) {
    return 'Mock webhook provider is disabled while a live payment provider is active.';
  }
  if (routeProvider === 'razorpay' && paymentProvider.providerName !== 'RAZORPAY_TEST' && !paymentProvider.isMock) {
    return `Razorpay webhooks are disabled when active payment provider is ${paymentProvider.providerName}.`;
  }
  return null;
}

async function resolvePaymentRef(
  store: WebhookStore,
  fields: ExtractedWebhookFields,
): Promise<WebhookDocumentRef | null> {
  if (
    fields.expectedMerchantId &&
    isValidFirestoreId(fields.expectedMerchantId) &&
    fields.internalPaymentId &&
    isValidFirestoreId(fields.internalPaymentId)
  ) {
    return store.paymentDocRef(fields.expectedMerchantId, fields.internalPaymentId);
  }

  if (fields.paymentLinkId) {
    return store.findPaymentByLinkId(
      fields.paymentLinkId,
      fields.expectedMerchantId && isValidFirestoreId(fields.expectedMerchantId)
        ? fields.expectedMerchantId
        : undefined,
    );
  }

  const dealLookupId = fields.expectedDealIdExact || fields.expectedDealRefPrefix;
  if (fields.expectedMerchantId && isValidFirestoreId(fields.expectedMerchantId) && dealLookupId) {
    const byDeal = await store.findPaymentByDealId(fields.expectedMerchantId, dealLookupId, {
      status: fields.action === 'MARK_REFUNDED' ? 'PAID' : undefined,
      amountPaise: fields.amountPaise ?? undefined,
    });
    if (byDeal) return byDeal;
  }

  if (fields.action === 'MARK_REFUNDED' && fields.razorpayPaymentId) {
    const settled = await store.findSettledPaymentByGatewayPaymentId(fields.razorpayPaymentId);
    if (settled) {
      return store.paymentDocRef(settled.merchantId, settled.paymentId);
    }
  }

  return null;
}

export async function processPaymentWebhook(
  deps: { paymentProvider: PaymentProvider; store: WebhookStore },
  input: WebhookProcessingInput,
): Promise<WebhookProcessingResult> {
  const providerError = validateRouteProvider(input.routeProvider, deps.paymentProvider);
  if (providerError) {
    return { httpStatus: 400, body: { error: providerError } };
  }

  if (!deps.paymentProvider.verifyWebhookSignature(input.rawBody, input.signatureHeader)) {
    return {
      httpStatus: 401,
      body: { verified: false, error: 'Invalid webhook HMAC-SHA256 signature.' },
    };
  }

  const bodyObj = asRecord(input.parsedBody);
  if (!bodyObj) {
    return { httpStatus: 400, body: { error: 'Invalid webhook JSON payload.' } };
  }

  const fields = extractWebhookFields(bodyObj, input.eventIdHeader);
  if (!fields.eventId) {
    return { httpStatus: 400, body: { error: 'Missing webhook event ID.' } };
  }

  const eventRef = deps.store.webhookEventRef(fields.eventId);

  if (fields.action === 'UNKNOWN') {
    try {
      return await deps.store.runTransaction(async (tx) => {
        const existingEvent = await tx.get(eventRef);
        if (existingEvent.exists) {
          return {
            httpStatus: 200,
            body: {
              status: 'ALREADY_PROCESSED',
              duplicate: true,
              verified: true,
              eventType: fields.eventType || 'UNKNOWN',
              providerEventId: fields.eventId,
              isSimulated: deps.paymentProvider.isMock,
              realGatewayVerified: false,
            },
          };
        }

        tx.set(eventRef, {
          provider: deps.paymentProvider.providerName,
          providerEventId: fields.eventId.slice(0, 128),
          eventType: fields.eventType || 'UNKNOWN',
          signatureValid: true,
          processingStatus: 'IGNORED_UNKNOWN_EVENT',
          isSimulated: deps.paymentProvider.isMock,
          realGatewayVerified: false,
          receivedAt: deps.store.serverTimestamp(),
        });

        return {
          httpStatus: 200,
          body: {
            status: 'IGNORED',
            duplicate: false,
            verified: true,
            eventType: fields.eventType || 'UNKNOWN',
            providerEventId: fields.eventId,
            isSimulated: deps.paymentProvider.isMock,
            realGatewayVerified: false,
            note: 'Unsupported event type acknowledged without modifying payments or deals.',
          },
        };
      });
    } catch (err) {
      console.error('Webhook Firestore transaction failed (unknown event):', err);
      return { httpStatus: 500, body: { error: 'Failed to persist webhook event in Firestore.' } };
    }
  }

  if (fields.amountPaise === null) {
    return { httpStatus: 400, body: { error: 'Missing or invalid payment amountPaise.' } };
  }

  if (fields.currency && fields.currency !== 'INR') {
    return {
      httpStatus: 422,
      body: { error: `Currency mismatch: expected INR, received ${fields.currency}.` },
    };
  }

  const hasLookupReference = Boolean(
    fields.internalPaymentId ||
      fields.paymentLinkId ||
      fields.expectedDealIdExact ||
      fields.expectedDealRefPrefix ||
      (fields.action === 'MARK_REFUNDED' && fields.razorpayPaymentId),
  );
  if (!hasLookupReference) {
    return { httpStatus: 400, body: { error: 'Missing payment or deal reference in webhook payload.' } };
  }

  let paymentRef: WebhookDocumentRef | null;
  try {
    paymentRef = await resolvePaymentRef(deps.store, fields);
  } catch (err) {
    console.error('Webhook payment lookup failed:', err);
    return { httpStatus: 500, body: { error: 'Failed to query payment record in Firestore.' } };
  }

  if (!paymentRef) {
    try {
      const alreadyProcessed = await deps.store.runTransaction(async (tx) => {
        const existingEvent = await tx.get(eventRef);
        return existingEvent.exists ? existingEvent.data() || {} : null;
      });
      if (alreadyProcessed) {
        return {
          httpStatus: 200,
          body: {
            status: 'ALREADY_PROCESSED',
            duplicate: true,
            verified: true,
            eventType: fields.eventType,
            providerEventId: fields.eventId,
            isSimulated: Boolean(alreadyProcessed.isSimulated ?? deps.paymentProvider.isMock),
            realGatewayVerified: Boolean(alreadyProcessed.realGatewayVerified ?? false),
          },
        };
      }
    } catch (err) {
      console.error('Webhook duplicate-check transaction failed:', err);
      return { httpStatus: 500, body: { error: 'Firestore transaction failed.' } };
    }

    return { httpStatus: 404, body: { error: 'Referenced payment record not found.' } };
  }

  try {
    return await deps.store.runTransaction(async (tx) => {
      const existingEvent = await tx.get(eventRef);
      if (existingEvent.exists) {
        const existingData = existingEvent.data() || {};
        return {
          httpStatus: 200,
          body: {
            status: 'ALREADY_PROCESSED',
            duplicate: true,
            verified: true,
            eventType: fields.eventType,
            providerEventId: fields.eventId,
            outcome: existingData.outcome,
            isSimulated: Boolean(existingData.isSimulated ?? deps.paymentProvider.isMock),
            realGatewayVerified: Boolean(existingData.realGatewayVerified ?? false),
          },
        };
      }

      const paymentSnap = await tx.get(paymentRef);
      if (!paymentSnap.exists) {
        return { httpStatus: 404, body: { error: 'Referenced payment record not found.' } };
      }

      const paymentData = paymentSnap.data() || {};
      const merchantId = firstNonEmptyString(paymentData.merchantId, paymentRef.parentMerchantId);
      const dealId = firstNonEmptyString(paymentData.dealId);

      if (!merchantId || !dealId) {
        return { httpStatus: 422, body: { error: 'Stored payment record is missing merchantId or dealId.' } };
      }
      if (fields.expectedMerchantId && fields.expectedMerchantId !== merchantId) {
        return { httpStatus: 422, body: { error: 'Merchant reference mismatch.' } };
      }
      if (fields.expectedDealIdExact && fields.expectedDealIdExact !== dealId) {
        return { httpStatus: 422, body: { error: 'Deal reference mismatch.' } };
      }
      if (
        !fields.expectedDealIdExact &&
        fields.expectedDealRefPrefix &&
        dealId !== fields.expectedDealRefPrefix &&
        !dealId.startsWith(fields.expectedDealRefPrefix)
      ) {
        return { httpStatus: 422, body: { error: 'Deal reference_id mismatch.' } };
      }
      if (
        fields.paymentLinkId &&
        typeof paymentData.paymentLinkId === 'string' &&
        paymentData.paymentLinkId &&
        paymentData.paymentLinkId !== fields.paymentLinkId
      ) {
        return { httpStatus: 422, body: { error: 'Payment link reference mismatch.' } };
      }

      const storedCurrency = firstNonEmptyString(paymentData.currency, 'INR').toUpperCase();
      if (fields.currency && fields.currency !== storedCurrency) {
        return {
          httpStatus: 422,
          body: { error: `Currency mismatch: expected ${storedCurrency}, received ${fields.currency}.` },
        };
      }

      const storedAmount = Number(paymentData.amountPaise);
      if (!Number.isInteger(storedAmount) || storedAmount <= 0 || fields.amountPaise !== storedAmount) {
        return {
          httpStatus: 422,
          body: {
            error: `Payment amount mismatch: expected ${storedAmount} paise, received ${fields.amountPaise} paise.`,
          },
        };
      }

      const dealRef = deps.store.dealDocRef(merchantId, dealId);
      const dealSnap = await tx.get(dealRef);
      if (!dealSnap.exists) {
        return { httpStatus: 404, body: { error: 'Referenced deal record not found.' } };
      }

      const dealData = dealSnap.data() || {};
      if (firstNonEmptyString(dealData.merchantId) !== merchantId) {
        return { httpStatus: 422, body: { error: 'Deal merchant mismatch.' } };
      }
      const dealCurrency = firstNonEmptyString(dealData.currency, 'INR').toUpperCase();
      if (dealCurrency !== storedCurrency) {
        return { httpStatus: 422, body: { error: 'Deal currency mismatch.' } };
      }

      const customerId = firstNonEmptyString(paymentData.customerId, dealData.customerId);
      const customerRef =
        customerId && isValidFirestoreId(customerId)
          ? deps.store.customerDocRef(merchantId, customerId)
          : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;

      const currentPaymentStatus = firstNonEmptyString(paymentData.status);
      const ownerUid = firstNonEmptyString(paymentData.ownerUid, dealData.ownerUid, merchantId);
      const nowIso = new Date().toISOString();
      const isSimulated = deps.paymentProvider.isMock;
      const realGatewayVerified = !isSimulated;

      if (fields.action === 'SETTLE_PAID') {
        if (currentPaymentStatus === 'PAID' || currentPaymentStatus === 'REFUNDED') {
          tx.set(eventRef, {
            provider: deps.paymentProvider.providerName,
            providerEventId: fields.eventId.slice(0, 128),
            eventType: fields.eventType,
            signatureValid: true,
            processingStatus: 'IGNORED_ALREADY_SETTLED',
            outcome: currentPaymentStatus,
            merchantId,
            paymentId: paymentSnap.id,
            dealId,
            paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
            razorpayPaymentId: fields.razorpayPaymentId,
            amountPaise: storedAmount,
            currency: storedCurrency,
            isSimulated,
            realGatewayVerified: false,
            receivedAt: deps.store.serverTimestamp(),
          });
          return {
            httpStatus: 200,
            body: {
              status: 'ALREADY_PROCESSED',
              duplicate: true,
              verified: true,
              eventType: fields.eventType,
              providerEventId: fields.eventId,
              outcome: currentPaymentStatus,
              paymentId: paymentSnap.id,
              dealId,
              isSimulated,
              realGatewayVerified: false,
            },
          };
        }

        if (
          currentPaymentStatus !== 'LINK_CREATED' &&
          currentPaymentStatus !== 'PENDING' &&
          currentPaymentStatus !== 'FAILED'
        ) {
          return {
            httpStatus: 422,
            body: { error: `Cannot settle payment in status ${currentPaymentStatus}.` },
          };
        }

        const currentDealStatus = firstNonEmptyString(dealData.status);
        if (
          currentDealStatus === 'CANCELLED' ||
          currentDealStatus === 'REJECTED' ||
          currentDealStatus === 'COMPLETED'
        ) {
          return {
            httpStatus: 422,
            body: { error: `Cannot apply payment to deal in status ${currentDealStatus}.` },
          };
        }

        const agreedPaise = Number(dealData.agreedPaise || 0);
        const currentVerifiedPaid = Number(dealData.verifiedPaidPaise || 0);
        const newVerifiedPaid = currentVerifiedPaid + storedAmount;
        if (newVerifiedPaid > agreedPaise) {
          return {
            httpStatus: 422,
            body: { error: 'Overpayment prevented: payment exceeds deal agreed amount.' },
          };
        }
        const newOutstanding = Math.max(0, agreedPaise - newVerifiedPaid);
        const newDealStatus = newOutstanding === 0 ? 'COMPLETED' : 'PARTIALLY_PAID';

        tx.update(paymentRef, {
          status: 'PAID',
          webhookVerified: realGatewayVerified,
          webhookSignature: input.signatureHeader.slice(0, 200),
          providerEventId: fields.eventId.slice(0, 128),
          paymentMethod: fields.paymentMethod.slice(0, 64),
          settledAt: nowIso.slice(0, 64),
          updatedAt: deps.store.serverTimestamp(),
        });

        tx.update(dealRef, {
          verifiedPaidPaise: newVerifiedPaid,
          outstandingPaise: newOutstanding,
          status: newDealStatus,
          version: Number(dealData.version || 0) + 1,
          updatedAt: deps.store.serverTimestamp(),
        });

        if (customerRef && customerSnap?.exists) {
          const custData = customerSnap.data() || {};
          tx.update(customerRef, {
            totalPaidPaise: Number(custData.totalPaidPaise || 0) + storedAmount,
            outstandingPaise: Math.max(0, Number(custData.outstandingPaise || 0) - storedAmount),
            version: Number(custData.version || 0) + 1,
            updatedAt: deps.store.serverTimestamp(),
          });
        }

        const auditId = `aud_${crypto.randomBytes(8).toString('hex')}`;
        tx.set(deps.store.auditLogDocRef(merchantId, auditId), {
          merchantId,
          ownerUid,
          actorUid: ownerUid,
          actorEmail: '',
          actorRole: 'WEBHOOK_GATEWAY',
          category: 'WEBHOOK',
          action: isSimulated ? 'MOCK_PAYMENT_WEBHOOK_PAID' : 'PAYMENT_WEBHOOK_VERIFIED',
          entityType: 'Payment',
          entityId: paymentSnap.id,
          summary: `Verified ${fields.eventType} (${fields.eventId}): settled ₹${(storedAmount / 100).toLocaleString('en-IN')} via ${fields.paymentMethod}. Deal now ${newDealStatus}.`.slice(
            0,
            500,
          ),
          createdAt: deps.store.serverTimestamp(),
        });

        tx.set(eventRef, {
          provider: deps.paymentProvider.providerName,
          providerEventId: fields.eventId.slice(0, 128),
          eventType: fields.eventType,
          signatureValid: true,
          processingStatus: 'PROCESSED',
          outcome: 'PAID',
          merchantId,
          paymentId: paymentSnap.id,
          dealId,
          paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
          razorpayPaymentId: fields.razorpayPaymentId,
          amountPaise: storedAmount,
          currency: storedCurrency,
          isSimulated,
          realGatewayVerified,
          receivedAt: deps.store.serverTimestamp(),
        });

        return {
          httpStatus: 200,
          body: {
            status: 'ACCEPTED',
            verified: true,
            duplicate: false,
            outcome: 'PAID',
            eventType: fields.eventType,
            providerEventId: fields.eventId,
            paymentId: paymentSnap.id,
            dealId,
            dealStatus: newDealStatus,
            isSimulated,
            realGatewayVerified,
          },
        };
      }

      if (fields.action === 'MARK_FAILED') {
        if (currentPaymentStatus === 'PAID' || currentPaymentStatus === 'REFUNDED') {
          tx.set(eventRef, {
            provider: deps.paymentProvider.providerName,
            providerEventId: fields.eventId.slice(0, 128),
            eventType: fields.eventType,
            signatureValid: true,
            processingStatus: 'IGNORED_ALREADY_SETTLED',
            outcome: currentPaymentStatus,
            merchantId,
            paymentId: paymentSnap.id,
            dealId,
            paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
            razorpayPaymentId: fields.razorpayPaymentId,
            amountPaise: storedAmount,
            currency: storedCurrency,
            isSimulated,
            realGatewayVerified: false,
            receivedAt: deps.store.serverTimestamp(),
          });
          return {
            httpStatus: 200,
            body: {
              status: 'ALREADY_PROCESSED',
              duplicate: true,
              verified: true,
              eventType: fields.eventType,
              providerEventId: fields.eventId,
              outcome: currentPaymentStatus,
              paymentId: paymentSnap.id,
              dealId,
              isSimulated,
              realGatewayVerified: false,
            },
          };
        }

        tx.update(paymentRef, {
          status: 'FAILED',
          webhookVerified: realGatewayVerified,
          webhookSignature: input.signatureHeader.slice(0, 200),
          providerEventId: fields.eventId.slice(0, 128),
          paymentMethod: fields.paymentMethod.slice(0, 64),
          settledAt: '',
          updatedAt: deps.store.serverTimestamp(),
        });

        const auditId = `aud_${crypto.randomBytes(8).toString('hex')}`;
        tx.set(deps.store.auditLogDocRef(merchantId, auditId), {
          merchantId,
          ownerUid,
          actorUid: ownerUid,
          actorEmail: '',
          actorRole: 'WEBHOOK_GATEWAY',
          category: 'WEBHOOK',
          action: 'PAYMENT_WEBHOOK_FAILED',
          entityType: 'Payment',
          entityId: paymentSnap.id,
          summary: `Gateway webhook ${fields.eventType} (${fields.eventId}): payment marked FAILED (no balance credited).`.slice(
            0,
            500,
          ),
          createdAt: deps.store.serverTimestamp(),
        });

        tx.set(eventRef, {
          provider: deps.paymentProvider.providerName,
          providerEventId: fields.eventId.slice(0, 128),
          eventType: fields.eventType,
          signatureValid: true,
          processingStatus: 'PROCESSED',
          outcome: 'FAILED',
          merchantId,
          paymentId: paymentSnap.id,
          dealId,
          paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
          razorpayPaymentId: fields.razorpayPaymentId,
          amountPaise: storedAmount,
          currency: storedCurrency,
          isSimulated,
          realGatewayVerified,
          receivedAt: deps.store.serverTimestamp(),
        });

        return {
          httpStatus: 200,
          body: {
            status: 'ACCEPTED',
            verified: true,
            duplicate: false,
            outcome: 'FAILED',
            eventType: fields.eventType,
            providerEventId: fields.eventId,
            paymentId: paymentSnap.id,
            dealId,
            isSimulated,
            realGatewayVerified,
          },
        };
      }

      // MARK_REFUNDED
      if (currentPaymentStatus === 'REFUNDED') {
        tx.set(eventRef, {
          provider: deps.paymentProvider.providerName,
          providerEventId: fields.eventId.slice(0, 128),
          eventType: fields.eventType,
          signatureValid: true,
          processingStatus: 'IGNORED_ALREADY_REFUNDED',
          outcome: 'REFUNDED',
          merchantId,
          paymentId: paymentSnap.id,
          dealId,
          paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
          razorpayPaymentId: fields.razorpayPaymentId,
          amountPaise: storedAmount,
          currency: storedCurrency,
          isSimulated,
          realGatewayVerified: false,
          receivedAt: deps.store.serverTimestamp(),
        });
        return {
          httpStatus: 200,
          body: {
            status: 'ALREADY_PROCESSED',
            duplicate: true,
            verified: true,
            eventType: fields.eventType,
            providerEventId: fields.eventId,
            outcome: 'REFUNDED',
            paymentId: paymentSnap.id,
            dealId,
            isSimulated,
            realGatewayVerified: false,
          },
        };
      }

      if (currentPaymentStatus !== 'PAID') {
        return {
          httpStatus: 422,
          body: { error: `Cannot refund payment in status ${currentPaymentStatus}.` },
        };
      }

      const agreedPaise = Number(dealData.agreedPaise || 0);
      const newVerifiedPaid = Math.max(0, Number(dealData.verifiedPaidPaise || 0) - storedAmount);
      const newOutstanding = Math.max(0, agreedPaise - newVerifiedPaid);
      const newDealStatus = newOutstanding === 0 ? 'COMPLETED' : newVerifiedPaid > 0 ? 'PARTIALLY_PAID' : 'ACTIVE';

      tx.update(paymentRef, {
        status: 'REFUNDED',
        webhookVerified: realGatewayVerified,
        webhookSignature: input.signatureHeader.slice(0, 200),
        providerEventId: fields.eventId.slice(0, 128),
        updatedAt: deps.store.serverTimestamp(),
      });

      tx.update(dealRef, {
        verifiedPaidPaise: newVerifiedPaid,
        outstandingPaise: newOutstanding,
        status: newDealStatus,
        version: Number(dealData.version || 0) + 1,
        updatedAt: deps.store.serverTimestamp(),
      });

      if (customerRef && customerSnap?.exists) {
        const custData = customerSnap.data() || {};
        tx.update(customerRef, {
          totalPaidPaise: Math.max(0, Number(custData.totalPaidPaise || 0) - storedAmount),
          outstandingPaise: Number(custData.outstandingPaise || 0) + storedAmount,
          version: Number(custData.version || 0) + 1,
          updatedAt: deps.store.serverTimestamp(),
        });
      }

      const auditId = `aud_${crypto.randomBytes(8).toString('hex')}`;
      tx.set(deps.store.auditLogDocRef(merchantId, auditId), {
        merchantId,
        ownerUid,
        actorUid: ownerUid,
        actorEmail: '',
        actorRole: 'WEBHOOK_GATEWAY',
        category: 'PAYMENT',
        action: 'PAYMENT_WEBHOOK_REFUNDED',
        entityType: 'Payment',
        entityId: paymentSnap.id,
        summary: `Gateway refund webhook ${fields.eventType} (${fields.eventId}): refunded ₹${(storedAmount / 100).toLocaleString('en-IN')}. Deal now ${newDealStatus}.`.slice(
          0,
          500,
        ),
        createdAt: deps.store.serverTimestamp(),
      });

      tx.set(eventRef, {
        provider: deps.paymentProvider.providerName,
        providerEventId: fields.eventId.slice(0, 128),
        eventType: fields.eventType,
        signatureValid: true,
        processingStatus: 'PROCESSED',
        outcome: 'REFUNDED',
        merchantId,
        paymentId: paymentSnap.id,
        dealId,
        paymentLinkId: firstNonEmptyString(paymentData.paymentLinkId, fields.paymentLinkId),
        razorpayPaymentId: fields.razorpayPaymentId,
        amountPaise: storedAmount,
        currency: storedCurrency,
        isSimulated,
        realGatewayVerified,
        receivedAt: deps.store.serverTimestamp(),
      });

      return {
        httpStatus: 200,
        body: {
          status: 'ACCEPTED',
          verified: true,
          duplicate: false,
          outcome: 'REFUNDED',
          eventType: fields.eventType,
          providerEventId: fields.eventId,
          paymentId: paymentSnap.id,
          dealId,
          dealStatus: newDealStatus,
          isSimulated,
          realGatewayVerified,
        },
      };
    });
  } catch (err) {
    console.error('Webhook Firestore transaction failed:', err);
    return {
      httpStatus: 500,
      body: { error: 'Firestore transaction failed while processing payment webhook.' },
    };
  }
}

export function createAdminFirestoreWebhookStore(
  adminDb: Firestore,
  serverTimestampFn: () => unknown,
): WebhookStore {
  const wrapRef = (
    ref: FirebaseFirestore.DocumentReference,
    parentMerchantId?: string,
  ): WebhookDocumentRef & { _native: FirebaseFirestore.DocumentReference } => ({
    id: ref.id,
    path: ref.path,
    parentMerchantId,
    _native: ref,
  });

  const unwrap = (ref: WebhookDocumentRef): FirebaseFirestore.DocumentReference => {
    const withNative = ref as WebhookDocumentRef & { _native?: FirebaseFirestore.DocumentReference };
    return withNative._native ?? adminDb.doc(ref.path);
  };

  return {
    serverTimestamp: serverTimestampFn,
    webhookEventRef(eventId: string) {
      return wrapRef(adminDb.collection('webhookEvents').doc(sanitizeDocId(eventId)));
    },
    paymentDocRef(merchantId: string, paymentId: string) {
      return wrapRef(adminDb.collection('merchants').doc(merchantId).collection('payments').doc(paymentId), merchantId);
    },
    dealDocRef(merchantId: string, dealId: string) {
      return wrapRef(adminDb.collection('merchants').doc(merchantId).collection('deals').doc(dealId), merchantId);
    },
    customerDocRef(merchantId: string, customerId: string) {
      return wrapRef(
        adminDb.collection('merchants').doc(merchantId).collection('customers').doc(customerId),
        merchantId,
      );
    },
    auditLogDocRef(merchantId: string, logId: string) {
      return wrapRef(adminDb.collection('merchants').doc(merchantId).collection('auditLogs').doc(logId), merchantId);
    },
    async findPaymentByLinkId(paymentLinkId: string, merchantId?: string) {
      if (merchantId) {
        const snap = await adminDb
          .collection('merchants')
          .doc(merchantId)
          .collection('payments')
          .where('paymentLinkId', '==', paymentLinkId)
          .limit(2)
          .get();
        if (snap.empty) return null;
        return wrapRef(snap.docs[0].ref, merchantId);
      }

      const merchantRefs = await adminDb.collection('merchants').listDocuments();
      for (const mRef of merchantRefs) {
        const snap = await mRef.collection('payments').where('paymentLinkId', '==', paymentLinkId).limit(2).get();
        if (!snap.empty) {
          return wrapRef(snap.docs[0].ref, mRef.id);
        }
      }
      return null;
    },
    async findPaymentByDealId(
      merchantId: string,
      dealId: string,
      opts?: { status?: string; amountPaise?: number },
    ) {
      const snap = await adminDb
        .collection('merchants')
        .doc(merchantId)
        .collection('payments')
        .where('dealId', '==', dealId)
        .get();
      if (snap.empty) return null;

      const candidates = snap.docs.filter((docSnap) => {
        const d = docSnap.data();
        if (opts?.status && d.status !== opts.status) return false;
        if (typeof opts?.amountPaise === 'number' && d.amountPaise !== opts.amountPaise) return false;
        return true;
      });
      if (candidates.length === 1) {
        return wrapRef(candidates[0].ref, merchantId);
      }
      if (candidates.length > 1) {
        const unpaid = candidates.find((d) => d.data().status === 'LINK_CREATED' || d.data().status === 'PENDING');
        return wrapRef((unpaid ?? candidates[0]).ref, merchantId);
      }
      return null;
    },
    async findSettledPaymentByGatewayPaymentId(razorpayPaymentId: string) {
      const snap = await adminDb
        .collection('webhookEvents')
        .where('razorpayPaymentId', '==', razorpayPaymentId)
        .get();
      if (snap.empty) return null;
      const match = snap.docs.find((docSnap) => {
        const d = docSnap.data();
        return d.processingStatus === 'PROCESSED' && d.outcome === 'PAID';
      });
      if (!match) return null;
      const data = match.data();
      if (typeof data.merchantId === 'string' && typeof data.paymentId === 'string') {
        return { merchantId: data.merchantId, paymentId: data.paymentId };
      }
      return null;
    },
    runTransaction<T>(fn: (tx: WebhookTransactionContext) => Promise<T>): Promise<T> {
      return adminDb.runTransaction(async (tx: Transaction) => {
        const wrappedTx: WebhookTransactionContext = {
          async get(ref) {
            const snap = await tx.get(unwrap(ref));
            return {
              exists: snap.exists,
              id: snap.id,
              data: () => snap.data() as Record<string, unknown> | undefined,
            };
          },
          set(ref, data) {
            tx.set(unwrap(ref), data);
          },
          update(ref, data) {
            tx.update(unwrap(ref), data);
          },
        };
        return fn(wrappedTx);
      });
    },
  };
}
