import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import { inspectPromptInput } from '../guardrails/modelArmor.ts';
import { getTodayIsoInTimezone } from '../lib/timezone.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  buildNegotiationTwiml,
  initiateOutboundCall,
  isTwilioConfigured,
  verifyTwilioSignature,
} from '../services/telephony.ts';

const initiateCallSchema = z.object({
  dealId: z.string().min(1).max(128),
  toPhone: z.string().max(32).default(''),
  customerName: z.string().min(1).max(120),
  languageHint: z.enum(['English', 'Hindi', 'Kannada', 'Auto']).default('English'),
});

export function createTelephonyRouter(container: AppContainer): Router {
  const router = Router();
  const { providers, guardrailConfig, twilioConfig, adminDb, requireAuth, getMerchantStoreName } =
    container;

  router.post('/api/v1/telephony/calls', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = initiateCallSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid call request.', details: parsed.error.flatten() });
      return;
    }
    try {
      const baseUrl =
        process.env.APP_URL && !process.env.APP_URL.startsWith('MY_')
          ? process.env.APP_URL.replace(/\/$/, '')
          : `${req.protocol}://${req.get('host')}`;
      const twimlUrl = `${baseUrl}/api/v1/telephony/twilio/voice?merchantId=${encodeURIComponent(req.user!.uid)}&dealId=${encodeURIComponent(parsed.data.dealId)}&language=${encodeURIComponent(parsed.data.languageHint)}`;
      const callRes = await initiateOutboundCall({
        toPhone: parsed.data.toPhone,
        twimlUrl,
        config: twilioConfig,
      });
      res.status(201).json(callRes);
    } catch (err: unknown) {
      console.error('Initiate outbound call failed:', err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to initiate voice call.',
      });
    }
  });

  router.post(
    '/api/v1/telephony/twilio/voice',
    express.urlencoded({ extended: false }),
    async (req: Request, res: Response) => {
      if (isTwilioConfigured(twilioConfig)) {
        const sig = String(req.headers['x-twilio-signature'] || '');
        const fullUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
        if (!verifyTwilioSignature(twilioConfig.authToken, fullUrl, req.body || {}, sig)) {
          res.status(401).type('text/plain').send('Invalid Twilio signature.');
          return;
        }
      }

      const merchantId = String(req.query.merchantId || '');
      const dealId = String(req.query.dealId || '');
      const language = String(req.query.language || 'English');
      const speechResult = typeof req.body?.SpeechResult === 'string' ? req.body.SpeechResult.trim() : '';

      const fallbackStoreName = merchantId
        ? await getMerchantStoreName(merchantId)
        : providers.config.merchantUpiName || 'PayBack Voice';
      let sayText = `Namaste, this is ${fallbackStoreName} calling regarding your pending balance. When would you like us to send the UPI payment link?`;
      let hangup = false;

      if (speechResult && merchantId && dealId) {
        try {
          const dealSnap = await adminDb
            .collection('merchants')
            .doc(merchantId)
            .collection('deals')
            .doc(dealId)
            .get();
          const merchantSnap = await adminDb.collection('merchants').doc(merchantId).get();
          if (dealSnap.exists) {
            const dealData = dealSnap.data() || {};
            const merchData = merchantSnap.data() || {};
            const storeName = String(merchData.storeName || '').trim() || fallbackStoreName;
            const todayIso = getTodayIsoInTimezone(String(merchData.timezone || 'Asia/Kolkata'));
            const inputCheck = inspectPromptInput(speechResult);
            if (!inputCheck.allowed && guardrailConfig.blockPromptInjection) {
              sayText = `Thank you. Someone from ${storeName} will follow up with you directly.`;
              hangup = true;
            } else {
              const neg = await providers.ai.negotiateBuyer({
                buyerMessage: inputCheck.sanitizedText || speechResult,
                history: [],
                dealContext: {
                  storeName,
                  customerName: String(dealData.customerName || 'Customer'),
                  productName: String(dealData.productName || 'Order'),
                  agreedRupees: Math.round(Number(dealData.agreedPaise || 0) / 100),
                  verifiedPaidRupees: Math.round(Number(dealData.verifiedPaidPaise || 0) / 100),
                  outstandingRupees: Math.round(Number(dealData.outstandingPaise || 0) / 100),
                  paymentDueDate: String(dealData.paymentDueDate || ''),
                  lastPromiseText: '',
                  languageHint: language,
                  todayIso,
                  maxDiscountPercent: guardrailConfig.maxDiscountPercent,
                },
              });
              sayText = neg.replyText;
              hangup = neg.sentiment === 'OPT_OUT' || Boolean(neg.proposedPromiseDate);
            }
          }
        } catch (err) {
          console.error('Twilio voice negotiation turn failed:', err);
        }
      }

      const gatherUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
      const xml = buildNegotiationTwiml({
        sayText,
        gatherActionUrl: gatherUrl,
        language,
        hangup,
      });
      res.status(200).type('application/xml').send(xml);
    },
  );

  return router;
}
