import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import type { AuthRequest, RawBodyRequest } from '../middleware/auth.ts';
import { processPaymentWebhook } from '../webhooks/razorpayWebhook.ts';

const createLinkSchema = z.object({
  dealId: z.string().min(1).max(128),
  customerName: z.string().min(1).max(120),
  customerPhone: z.string().max(32).default(''),
  amountPaise: z.number().int().positive().max(10_000_000_000),
  description: z.string().min(1).max(200),
});

const simulateWebhookSchema = z.object({
  paymentId: z.string().min(1).max(128),
  dealId: z.string().min(1).max(128),
  amountPaise: z.number().int().positive(),
  paymentMethod: z.enum(['UPI', 'CARD', 'NETBANKING', 'CASH_VERIFIED']).default('UPI'),
  providerEventId: z.string().min(1).max(128),
  outcome: z.enum(['PAID', 'PENDING', 'FAILED']).default('PAID'),
  tamperSignature: z.boolean().optional(),
});

export function createPaymentRouter(container: AppContainer): Router {
  const router = Router();
  const { providers, webhookStore, requireAuth, processedWebhookEvents, getMerchantStoreName } = container;

  router.post('/api/v1/payments/links', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = createLinkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payment link request.', details: parsed.error.flatten() });
      return;
    }
    try {
      const merchantName = await getMerchantStoreName(req.user!.uid);
      const link = await providers.payment.createPaymentLink({
        merchantId: req.user!.uid,
        merchantName,
        ...parsed.data,
      });
      res.status(201).json(link);
    } catch (err: unknown) {
      console.error('Create payment link failed:', err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Payment provider failed to create link.',
      });
    }
  });

  router.post('/api/v1/payments/simulate-webhook', requireAuth, (req: AuthRequest, res: Response) => {
    const parsed = simulateWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid webhook simulation payload.', details: parsed.error.flatten() });
      return;
    }

    if (!providers.payment.isMock || !providers.payment.simulateTransaction) {
      res.status(403).json({
        error:
          'Mock simulation endpoint is disabled when a live PaymentProvider is active. Use signed Razorpay webhooks instead.',
      });
      return;
    }

    const { paymentId, dealId, amountPaise, paymentMethod, providerEventId, outcome, tamperSignature } =
      parsed.data;
    const webhookPayload = JSON.stringify({
      event: `payment_link.${outcome.toLowerCase()}`,
      providerEventId,
      paymentId,
      dealId,
      amountPaise,
      paymentMethod,
      outcome,
      merchantUid: req.user!.uid,
    });

    const simResult = providers.payment.simulateTransaction(
      webhookPayload,
      providerEventId,
      outcome,
      Boolean(tamperSignature),
    );

    if (!simResult.signatureValid) {
      res.status(401).json({
        verified: false,
        realGatewayVerified: false,
        isSimulated: true,
        error: 'Invalid webhook HMAC-SHA256 signature. Event rejected.',
      });
      return;
    }

    const idempotencyKey = `${req.user!.uid}:${providerEventId}`;
    if (processedWebhookEvents.has(idempotencyKey)) {
      const existing = processedWebhookEvents.get(idempotencyKey)!;
      res.status(200).json({
        verified: true,
        isSimulated: true,
        realGatewayVerified: false,
        duplicate: true,
        outcome: existing.outcome,
        status: 'ALREADY_PROCESSED',
        providerEventId,
        webhookSignature: `mock_sandbox_hmac:${simResult.webhookSignature}`,
        settledAt: existing.processedAt,
        note: 'Duplicate webhook safely ignored via providerEventId idempotency ledger.',
      });
      return;
    }

    const processedAt = simResult.settledAt || new Date().toISOString();
    if (outcome === 'PAID' || outcome === 'FAILED') {
      processedWebhookEvents.set(idempotencyKey, {
        providerEventId,
        merchantUid: req.user!.uid,
        paymentId,
        dealId,
        amountPaise,
        outcome,
        isSimulated: true,
        realGatewayVerified: false,
        processedAt,
      });
    }

    res.status(200).json({
      verified: true,
      isSimulated: simResult.isSimulated,
      realGatewayVerified: simResult.realGatewayVerified,
      duplicate: false,
      outcome: simResult.outcome,
      status: simResult.outcome,
      providerEventId,
      webhookSignature: `mock_sandbox_hmac:${simResult.webhookSignature}`,
      settledAt: simResult.settledAt,
      note: simResult.note,
    });
  });

  router.post('/api/v1/payments/webhooks/:provider', async (req: RawBodyRequest, res: Response) => {
    try {
      const signature = String(
        req.headers['x-razorpay-signature'] || req.headers['x-payback-signature'] || '',
      );
      const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body ?? {});
      const eventIdHeader =
        typeof req.headers['x-razorpay-event-id'] === 'string'
          ? req.headers['x-razorpay-event-id']
          : undefined;

      const result = await processPaymentWebhook(
        { paymentProvider: providers.payment, store: webhookStore },
        {
          routeProvider: String(req.params.provider || ''),
          rawBody,
          signatureHeader: signature,
          eventIdHeader,
          parsedBody: req.body,
        },
      );

      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      console.error('Unhandled webhook processing error:', err);
      res.status(500).json({ error: 'Internal server error processing payment webhook.' });
    }
  });

  return router;
}
