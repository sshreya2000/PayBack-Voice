import assert from 'node:assert/strict';
import test from 'node:test';
import { MockPaymentProvider, RazorpayPaymentProvider } from '../server/providers/payment.ts';
import {
  processPaymentWebhook,
  type WebhookDocumentRef,
  type WebhookStore,
  type WebhookTransactionContext,
} from '../server/webhooks/razorpayWebhook.ts';

class InMemoryWebhookStore implements WebhookStore {
  readonly docs = new Map<string, Record<string, unknown>>();
  failNextTransaction = false;

  private clone<T>(val: T): T {
    return structuredClone(val);
  }

  seed(path: string, data: Record<string, unknown>): void {
    this.docs.set(path, this.clone(data));
  }

  get(path: string): Record<string, unknown> | undefined {
    const val = this.docs.get(path);
    return val ? this.clone(val) : undefined;
  }

  countAuditLogs(merchantId: string): number {
    const prefix = `merchants/${merchantId}/auditLogs/`;
    let count = 0;
    for (const key of this.docs.keys()) {
      if (key.startsWith(prefix)) count += 1;
    }
    return count;
  }

  serverTimestamp(): unknown {
    return 'SERVER_TIMESTAMP';
  }

  webhookEventRef(eventId: string): WebhookDocumentRef {
    const id = eventId.replace(/[\/.#$\[\]]/g, '_').slice(0, 128);
    return { id, path: `webhookEvents/${id}` };
  }

  paymentDocRef(merchantId: string, paymentId: string): WebhookDocumentRef {
    return { id: paymentId, path: `merchants/${merchantId}/payments/${paymentId}`, parentMerchantId: merchantId };
  }

  dealDocRef(merchantId: string, dealId: string): WebhookDocumentRef {
    return { id: dealId, path: `merchants/${merchantId}/deals/${dealId}`, parentMerchantId: merchantId };
  }

  customerDocRef(merchantId: string, customerId: string): WebhookDocumentRef {
    return {
      id: customerId,
      path: `merchants/${merchantId}/customers/${customerId}`,
      parentMerchantId: merchantId,
    };
  }

  auditLogDocRef(merchantId: string, logId: string): WebhookDocumentRef {
    return { id: logId, path: `merchants/${merchantId}/auditLogs/${logId}`, parentMerchantId: merchantId };
  }

  async findPaymentByLinkId(paymentLinkId: string, merchantId?: string): Promise<WebhookDocumentRef | null> {
    for (const [docPath, data] of this.docs.entries()) {
      const match = /^merchants\/([^/]+)\/payments\/([^/]+)$/.exec(docPath);
      if (!match) continue;
      if (merchantId && match[1] !== merchantId) continue;
      if (data.paymentLinkId === paymentLinkId) {
        return this.paymentDocRef(match[1], match[2]);
      }
    }
    return null;
  }

  async findPaymentByDealId(
    merchantId: string,
    dealId: string,
    opts?: { status?: string; amountPaise?: number },
  ): Promise<WebhookDocumentRef | null> {
    const prefix = `merchants/${merchantId}/payments/`;
    for (const [docPath, data] of this.docs.entries()) {
      if (!docPath.startsWith(prefix)) continue;
      if (data.dealId !== dealId) continue;
      if (opts?.status && data.status !== opts.status) continue;
      if (typeof opts?.amountPaise === 'number' && data.amountPaise !== opts.amountPaise) continue;
      const paymentId = docPath.slice(prefix.length);
      return this.paymentDocRef(merchantId, paymentId);
    }
    return null;
  }

  async findSettledPaymentByGatewayPaymentId(
    razorpayPaymentId: string,
  ): Promise<{ merchantId: string; paymentId: string } | null> {
    for (const [docPath, data] of this.docs.entries()) {
      if (!docPath.startsWith('webhookEvents/')) continue;
      if (
        data.razorpayPaymentId === razorpayPaymentId &&
        data.processingStatus === 'PROCESSED' &&
        data.outcome === 'PAID' &&
        typeof data.merchantId === 'string' &&
        typeof data.paymentId === 'string'
      ) {
        return { merchantId: data.merchantId, paymentId: data.paymentId };
      }
    }
    return null;
  }

  async runTransaction<T>(fn: (tx: WebhookTransactionContext) => Promise<T>): Promise<T> {
    if (this.failNextTransaction) {
      this.failNextTransaction = false;
      throw new Error('Simulated Firestore transaction ABORTED error');
    }

    const stagedWrites = new Map<string, Record<string, unknown>>();
    const tx: WebhookTransactionContext = {
      get: async (ref) => {
        const current = stagedWrites.get(ref.path) ?? this.docs.get(ref.path);
        return {
          exists: Boolean(current),
          id: ref.id,
          data: () => (current ? this.clone(current) : undefined),
        };
      },
      set: (ref, data) => {
        stagedWrites.set(ref.path, this.clone(data));
      },
      update: (ref, data) => {
        const current = stagedWrites.get(ref.path) ?? this.docs.get(ref.path);
        if (!current) {
          throw new Error(`Document not found for update: ${ref.path}`);
        }
        stagedWrites.set(ref.path, { ...this.clone(current), ...this.clone(data) });
      },
    };

    const result = await fn(tx);
    for (const [docPath, data] of stagedWrites.entries()) {
      this.docs.set(docPath, data);
    }
    return result;
  }
}

function createFixtureStore() {
  const store = new InMemoryWebhookStore();
  const merchantId = 'merch_owner_1';
  const dealId = 'deal_sofa_1';
  const customerId = 'cust_priya_1';
  const paymentId = 'pay_link_1';
  const paymentLinkId = 'plink_rzp_001';

  store.seed(`merchants/${merchantId}/customers/${customerId}`, {
    merchantId,
    ownerUid: merchantId,
    name: 'Priya Sharma',
    totalAgreedPaise: 2550000,
    totalPaidPaise: 200000,
    outstandingPaise: 2350000,
    version: 1,
  });

  store.seed(`merchants/${merchantId}/deals/${dealId}`, {
    merchantId,
    ownerUid: merchantId,
    customerId,
    customerName: 'Priya Sharma',
    agreedPaise: 2550000,
    verifiedPaidPaise: 200000,
    outstandingPaise: 2350000,
    currency: 'INR',
    status: 'PARTIALLY_PAID',
    version: 2,
  });

  store.seed(`merchants/${merchantId}/payments/${paymentId}`, {
    merchantId,
    ownerUid: merchantId,
    dealId,
    customerId,
    customerName: 'Priya Sharma',
    provider: 'RAZORPAY_TEST',
    providerEventId: '',
    paymentLinkId,
    paymentLinkUrl: `https://rzp.io/i/${paymentLinkId}`,
    amountPaise: 2350000,
    currency: 'INR',
    status: 'LINK_CREATED',
    webhookVerified: false,
    webhookSignature: '',
    paymentMethod: '',
    expiresAt: '2026-12-20T00:00:00.000Z',
    settledAt: '',
  });

  return { store, merchantId, dealId, customerId, paymentId, paymentLinkId };
}

function createRazorpayProvider() {
  return new RazorpayPaymentProvider('rzp_test_12345', 'rzp_secret_12345', 'whsec_test_secret_123');
}

test('Valid Razorpay signature on payment_link.paid settles payment, deal, customer, audit log, and webhookEvents', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, customerId, paymentId, paymentLinkId } = createFixtureStore();

  const payloadObj = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: {
          id: paymentLinkId,
          amount: 2350000,
          amount_paid: 2350000,
          currency: 'INR',
          reference_id: dealId,
          notes: { merchantId, dealId },
        },
      },
      payment: {
        entity: {
          id: 'pay_gw_001',
          amount: 2350000,
          currency: 'INR',
          method: 'upi',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  // Include pretty-printed whitespace to verify rawBody signature verification works
  const rawBody = JSON.stringify(payloadObj, null, 2);
  const signature = provider.signWebhookPayload(rawBody);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_rzp_paid_1',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.status, 'ACCEPTED');
  assert.equal(res.body.outcome, 'PAID');
  assert.equal(res.body.realGatewayVerified, true);
  assert.equal(res.body.isSimulated, false);
  assert.equal(res.body.duplicate, false);

  const payment = store.get(`merchants/${merchantId}/payments/${paymentId}`)!;
  assert.equal(payment.status, 'PAID');
  assert.equal(payment.webhookVerified, true);
  assert.equal(payment.providerEventId, 'evt_rzp_paid_1');
  assert.equal(payment.paymentMethod, 'UPI');
  assert.ok(typeof payment.settledAt === 'string' && payment.settledAt.length > 0);

  const deal = store.get(`merchants/${merchantId}/deals/${dealId}`)!;
  assert.equal(deal.verifiedPaidPaise, 2550000);
  assert.equal(deal.outstandingPaise, 0);
  assert.equal(deal.status, 'COMPLETED');
  assert.equal(deal.version, 3);

  const customer = store.get(`merchants/${merchantId}/customers/${customerId}`)!;
  assert.equal(customer.totalPaidPaise, 2550000);
  assert.equal(customer.outstandingPaise, 0);
  assert.equal(customer.version, 2);

  assert.equal(store.countAuditLogs(merchantId), 1);
  const evtDoc = store.get('webhookEvents/evt_rzp_paid_1')!;
  assert.equal(evtDoc.processingStatus, 'PROCESSED');
  assert.equal(evtDoc.outcome, 'PAID');
  assert.equal(evtDoc.razorpayPaymentId, 'pay_gw_001');
});

test('Successful payment via payment.captured (without payment_link entity) resolves via notes and settles', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId } = createFixtureStore();

  const payloadObj = {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_gw_cap_1',
          amount: 2350000,
          currency: 'INR',
          method: 'card',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const signature = provider.signWebhookPayload(rawBody);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_rzp_cap_1',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.outcome, 'PAID');
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'PAID');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.status, 'COMPLETED');
});

test('Invalid Razorpay signature returns 401 and leaves Firestore untouched', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();

  const payloadObj = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: paymentLinkId, amount: 2350000, currency: 'INR', notes: { merchantId, dealId } } },
    },
  };
  const rawBody = JSON.stringify(payloadObj);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: 'f'.repeat(64),
      eventIdHeader: 'evt_bad_sig',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 401);
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'LINK_CREATED');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 200000);
  assert.equal(store.get('webhookEvents/evt_bad_sig'), undefined);
});

test('Failed payment (payment.failed) marks payment FAILED without crediting deal or customer balances', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, customerId, paymentId } = createFixtureStore();

  const payloadObj = {
    event: 'payment.failed',
    payload: {
      payment: {
        entity: {
          id: 'pay_gw_fail_1',
          amount: 2350000,
          currency: 'INR',
          method: 'upi',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const signature = provider.signWebhookPayload(rawBody);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_rzp_fail_1',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.outcome, 'FAILED');
  const payment = store.get(`merchants/${merchantId}/payments/${paymentId}`)!;
  assert.equal(payment.status, 'FAILED');
  assert.equal(payment.settledAt, '');
  assert.equal(payment.webhookVerified, true);

  const deal = store.get(`merchants/${merchantId}/deals/${dealId}`)!;
  assert.equal(deal.verifiedPaidPaise, 200000);
  assert.equal(deal.outstandingPaise, 2350000);
  assert.equal(deal.status, 'PARTIALLY_PAID');

  const customer = store.get(`merchants/${merchantId}/customers/${customerId}`)!;
  assert.equal(customer.totalPaidPaise, 200000);
});

test('Unknown event type is acknowledged safely without marking payment PAID or mutating deal', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();

  const payloadObj = {
    event: 'payment.authorized',
    payload: {
      payment: { entity: { id: 'pay_auth_1', amount: 2350000, currency: 'INR' } },
      payment_link: { entity: { id: paymentLinkId } },
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const signature = provider.signWebhookPayload(rawBody);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_unknown_1',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.status, 'IGNORED');
  assert.equal(res.body.realGatewayVerified, false);
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'LINK_CREATED');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 200000);
  assert.equal(store.get('webhookEvents/evt_unknown_1')?.processingStatus, 'IGNORED_UNKNOWN_EVENT');
});

test('Duplicate webhook delivery and cross-event replay never double-credit balances', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentLinkId } = createFixtureStore();

  const capturedPayload = {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_gw_dup_1',
          amount: 2350000,
          currency: 'INR',
          method: 'upi',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  const rawCaptured = JSON.stringify(capturedPayload);
  const sigCaptured = provider.signWebhookPayload(rawCaptured);

  const first = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawCaptured,
      signatureHeader: sigCaptured,
      eventIdHeader: 'evt_dup_1',
      parsedBody: capturedPayload,
    },
  );
  assert.equal(first.httpStatus, 200);
  assert.equal(first.body.duplicate, false);

  // Exact same eventId replayed
  const replay = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawCaptured,
      signatureHeader: sigCaptured,
      eventIdHeader: 'evt_dup_1',
      parsedBody: capturedPayload,
    },
  );
  assert.equal(replay.httpStatus, 200);
  assert.equal(replay.body.status, 'ALREADY_PROCESSED');
  assert.equal(replay.body.duplicate, true);

  // Different eventId (payment_link.paid) for the same already-paid payment
  const linkPaidPayload = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: {
          id: paymentLinkId,
          amount: 2350000,
          amount_paid: 2350000,
          currency: 'INR',
          notes: { merchantId, dealId },
        },
      },
      payment: {
        entity: {
          id: 'pay_gw_dup_1',
          amount: 2350000,
          currency: 'INR',
          method: 'upi',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  const rawLinkPaid = JSON.stringify(linkPaidPayload);
  const sigLinkPaid = provider.signWebhookPayload(rawLinkPaid);

  const crossEvent = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawLinkPaid,
      signatureHeader: sigLinkPaid,
      eventIdHeader: 'evt_dup_2',
      parsedBody: linkPaidPayload,
    },
  );
  assert.equal(crossEvent.httpStatus, 200);
  assert.equal(crossEvent.body.status, 'ALREADY_PROCESSED');
  assert.equal(crossEvent.body.duplicate, true);

  // Balance credited exactly once
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 2550000);
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.version, 3);
});

test('Amount mismatch is rejected with 422 and never updates Firestore', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();

  const payloadObj = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: {
          id: paymentLinkId,
          amount: 100000,
          currency: 'INR',
          notes: { merchantId, dealId },
        },
      },
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const signature = provider.signWebhookPayload(rawBody);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_amt_mismatch',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 422);
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'LINK_CREATED');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 200000);
  assert.equal(store.get('webhookEvents/evt_amt_mismatch'), undefined);
});

test('Missing payment or deal references return 400/404 and never mutate state', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();

  // 1. Missing references in payload -> 400
  const missingRefPayload = {
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_no_ref', amount: 2350000, currency: 'INR' } } },
  };
  const rawMissing = JSON.stringify(missingRefPayload);
  const resMissing = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawMissing,
      signatureHeader: provider.signWebhookPayload(rawMissing),
      eventIdHeader: 'evt_missing_ref',
      parsedBody: missingRefPayload,
    },
  );
  assert.equal(resMissing.httpStatus, 400);

  // 2. Unknown paymentLinkId -> 404
  const unknownPaymentPayload = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: { id: 'plink_does_not_exist', amount: 2350000, currency: 'INR', notes: { merchantId, dealId } },
      },
    },
  };
  const rawUnknownPay = JSON.stringify(unknownPaymentPayload);
  const resUnknownPay = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawUnknownPay,
      signatureHeader: provider.signWebhookPayload(rawUnknownPay),
      eventIdHeader: 'evt_unknown_pay',
      parsedBody: unknownPaymentPayload,
    },
  );
  assert.equal(resUnknownPay.httpStatus, 404);

  // 3. Payment exists, referenced deal missing -> 404 and payment stays LINK_CREATED
  store.docs.delete(`merchants/${merchantId}/deals/${dealId}`);
  const missingDealPayload = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: { id: paymentLinkId, amount: 2350000, currency: 'INR', notes: { merchantId, dealId } },
      },
    },
  };
  const rawMissingDeal = JSON.stringify(missingDealPayload);
  const resMissingDeal = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawMissingDeal,
      signatureHeader: provider.signWebhookPayload(rawMissingDeal),
      eventIdHeader: 'evt_missing_deal',
      parsedBody: missingDealPayload,
    },
  );
  assert.equal(resMissingDeal.httpStatus, 404);
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'LINK_CREATED');
  assert.equal(store.get('webhookEvents/evt_missing_deal'), undefined);
});

test('Firestore transaction failure returns 500 and commits zero partial changes', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();
  store.failNextTransaction = true;

  const payloadObj = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: { id: paymentLinkId, amount: 2350000, currency: 'INR', notes: { merchantId, dealId } },
      },
    },
  };
  const rawBody = JSON.stringify(payloadObj);

  const res = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody,
      signatureHeader: provider.signWebhookPayload(rawBody),
      eventIdHeader: 'evt_tx_fail',
      parsedBody: payloadObj,
    },
  );

  assert.equal(res.httpStatus, 500);
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'LINK_CREATED');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 200000);
  assert.equal(store.get('webhookEvents/evt_tx_fail'), undefined);
});

test('Provider parameter validation rejects unsupported providers and mock route in live mode', async () => {
  const razorpay = createRazorpayProvider();
  const { store } = createFixtureStore();

  const badProvider = await processPaymentWebhook(
    { paymentProvider: razorpay, store },
    {
      routeProvider: 'stripe',
      rawBody: '{}',
      signatureHeader: '0'.repeat(64),
      parsedBody: {},
    },
  );
  assert.equal(badProvider.httpStatus, 400);

  const mockRouteInLive = await processPaymentWebhook(
    { paymentProvider: razorpay, store },
    {
      routeProvider: 'mock',
      rawBody: '{}',
      signatureHeader: '0'.repeat(64),
      parsedBody: {},
    },
  );
  assert.equal(mockRouteInLive.httpStatus, 400);

  // Mock provider still works on 'mock' route and never marks realGatewayVerified=true
  const mockProvider = new MockPaymentProvider('mock_secret');
  const { store: mockStore, merchantId, dealId, paymentId, paymentLinkId } = createFixtureStore();
  const payloadObj = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: paymentLinkId, amount: 2350000, currency: 'INR', notes: { merchantId, dealId } } },
    },
  };
  const rawBody = JSON.stringify(payloadObj);
  const mockRes = await processPaymentWebhook(
    { paymentProvider: mockProvider, store: mockStore },
    {
      routeProvider: 'mock',
      rawBody,
      signatureHeader: mockProvider.signWebhookPayload(rawBody),
      eventIdHeader: 'evt_mock_1',
      parsedBody: payloadObj,
    },
  );
  assert.equal(mockRes.httpStatus, 200);
  assert.equal(mockRes.body.isSimulated, true);
  assert.equal(mockRes.body.realGatewayVerified, false);
  assert.equal(mockStore.get(`merchants/${merchantId}/payments/${paymentId}`)?.webhookVerified, false);
});

test('Refund webhook (refund.processed) reverses paid deal/customer balances and marks payment REFUNDED', async () => {
  const provider = createRazorpayProvider();
  const { store, merchantId, dealId, customerId, paymentId, paymentLinkId } = createFixtureStore();

  // First settle payment
  const paidPayload = {
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: { id: paymentLinkId, amount: 2350000, currency: 'INR', notes: { merchantId, dealId } },
      },
      payment: {
        entity: { id: 'pay_gw_ref_1', amount: 2350000, currency: 'INR', method: 'upi', notes: { merchantId, dealId } },
      },
    },
  };
  const rawPaid = JSON.stringify(paidPayload);
  await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawPaid,
      signatureHeader: provider.signWebhookPayload(rawPaid),
      eventIdHeader: 'evt_paid_before_refund',
      parsedBody: paidPayload,
    },
  );

  // Now process refund using only refund.entity.payment_id (resolved via webhookEvents!)
  const refundPayload = {
    event: 'refund.processed',
    payload: {
      refund: {
        entity: {
          id: 'rfnd_001',
          payment_id: 'pay_gw_ref_1',
          amount: 2350000,
          currency: 'INR',
        },
      },
    },
  };
  const rawRefund = JSON.stringify(refundPayload);
  const refundRes = await processPaymentWebhook(
    { paymentProvider: provider, store },
    {
      routeProvider: 'razorpay',
      rawBody: rawRefund,
      signatureHeader: provider.signWebhookPayload(rawRefund),
      eventIdHeader: 'evt_refund_1',
      parsedBody: refundPayload,
    },
  );

  assert.equal(refundRes.httpStatus, 200);
  assert.equal(refundRes.body.outcome, 'REFUNDED');
  assert.equal(store.get(`merchants/${merchantId}/payments/${paymentId}`)?.status, 'REFUNDED');
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.verifiedPaidPaise, 200000);
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.outstandingPaise, 2350000);
  assert.equal(store.get(`merchants/${merchantId}/deals/${dealId}`)?.status, 'PARTIALLY_PAID');
  assert.equal(store.get(`merchants/${merchantId}/customers/${customerId}`)?.totalPaidPaise, 200000);
});
