import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AppContainer, VoiceJobRecord } from '../container.ts';
import type { MerchantContextSnapshot } from '../providers/ai.ts';
import {
  applyDealGuardrails,
  buildBlockedChatResponse,
  evaluateDealGuardrails,
  inspectPromptInput,
} from '../guardrails/modelArmor.ts';
import { getTodayIsoInTimezone } from '../lib/timezone.ts';
import type { AuthRequest } from '../middleware/auth.ts';

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/x-m4a',
  'audio/mp3',
]);

const voiceUploadSchema = z.object({
  audioBase64: z.string().max(16_000_000).optional(),
  mimeType: z.string().max(80).optional(),
  transcriptOverride: z.string().trim().min(3).max(4000).optional(),
  languageHint: z.enum(['English', 'Hindi', 'Kannada', 'Auto']).default('Auto'),
  idempotencyKey: z.string().max(128).optional(),
});

const agentChatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'model']),
        text: z.string().max(4000),
      }),
    )
    .max(20)
    .default([]),
  contextSnapshot: z.any(),
});

const evaluateDealGuardrailSchema = z.object({
  quotedPrice: z.number().nonnegative().nullable().default(null),
  agreedPrice: z.number().nonnegative().nullable().default(null),
  discount: z.number().nonnegative().nullable().default(null),
  transcript: z.string().max(4000).optional(),
});

const negotiateVoiceSchema = z.object({
  dealId: z.string().min(1).max(128),
  buyerMessage: z.string().trim().min(1).max(2000),
  languageHint: z.enum(['English', 'Hindi', 'Kannada', 'Auto']).default('Auto'),
  history: z
    .array(
      z.object({
        role: z.enum(['buyer', 'agent']),
        text: z.string().max(2000),
      }),
    )
    .max(16)
    .default([]),
  dealContext: z.object({
    storeName: z.string().min(1).max(120),
    customerId: z.string().max(128).default(''),
    customerName: z.string().min(1).max(120),
    productName: z.string().min(1).max(200),
    agreedRupees: z.number().nonnegative(),
    verifiedPaidRupees: z.number().nonnegative(),
    outstandingRupees: z.number().nonnegative(),
    paymentDueDate: z.string().max(32).default(''),
    lastPromiseText: z.string().max(500).default(''),
  }),
});

export function createVoiceRouter(container: AppContainer): Router {
  const router = Router();
  const {
    providers,
    guardrailConfig,
    requireAuth,
    checkRateLimit,
    voiceIdempotencyIndex,
    storedAudioCount,
    persistVoiceJob,
    loadVoiceJob,
    findVoiceJobByHash,
  } = container;

  router.post('/api/v1/deals/voice', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    if (!checkRateLimit(uid, 40)) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait a moment before uploading another recording.',
      });
      return;
    }

    const parsed = voiceUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid voice upload payload.', details: parsed.error.flatten() });
      return;
    }

    const { audioBase64, mimeType, transcriptOverride, languageHint, idempotencyKey } = parsed.data;
    if (!audioBase64 && !transcriptOverride) {
      res.status(400).json({ error: 'Either recorded audio or a voice transcript sample is required.' });
      return;
    }

    if (transcriptOverride) {
      const promptCheck = inspectPromptInput(transcriptOverride);
      if (!promptCheck.allowed && guardrailConfig.blockPromptInjection) {
        res.status(400).json({
          error: `Blocked by Model Armor guardrails (${promptCheck.matchedSignals.join(', ')}): ${promptCheck.reason}`,
        });
        return;
      }
    }

    const cleanMime = (mimeType || 'audio/webm').split(';')[0];
    if (audioBase64 && !ALLOWED_AUDIO_MIMES.has(cleanMime)) {
      res.status(400).json({ error: `Unsupported audio format: ${cleanMime}` });
      return;
    }

    const rawKeyMaterial = idempotencyKey || `${languageHint}:${transcriptOverride || audioBase64 || ''}`;
    const idempotencyHash = crypto.createHash('sha256').update(rawKeyMaterial).digest('hex').slice(0, 32);
    const dedupeKey = `${uid}:${idempotencyHash}`;

    const existingJob = await findVoiceJobByHash(uid, idempotencyHash);
    if (existingJob) {
      res.status(202).json({
        jobId: existingJob.jobId,
        status: existingJob.status,
        deduplicated: true,
        elapsedMs: existingJob.elapsedMs,
        storageUri: existingJob.storageUri,
        storageProvider: existingJob.storageProvider,
        extraction: existingJob.extraction,
      });
      return;
    }

    const jobId = `vjob_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const job: VoiceJobRecord = {
      jobId,
      merchantUid: uid,
      idempotencyHash,
      status: 'PROCESSING',
      createdAtMs: Date.now(),
    };
    voiceIdempotencyIndex.set(dedupeKey, jobId);
    await persistVoiceJob(job);

    void (async () => {
      try {
        const started = Date.now();
        const todayIso = getTodayIsoInTimezone();
        let rawExtraction;

        if (audioBase64) {
          const rawAudioBuffer = Buffer.from(audioBase64, 'base64');
          const safeMerchantSegment = uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'merchant';
          const storedObj = await providers.storage.saveVoiceRecording({
            merchantId: safeMerchantSegment,
            jobId,
            mimeType: cleanMime,
            data: rawAudioBuffer,
          });
          job.storageUri = storedObj.storageUri;
          job.storageProvider = storedObj.provider;
          storedAudioCount.total += 1;

          // Single-pass multimodal audio -> verbatim transcript + structured deal JSON
          rawExtraction = await providers.ai.extractDealFromAudio(
            audioBase64,
            cleanMime,
            languageHint,
            todayIso,
          );
        } else {
          const transcriptText = transcriptOverride?.trim() || '';
          const promptCheck = inspectPromptInput(transcriptText);
          const safeTranscript = promptCheck.sanitizedText || transcriptText;
          rawExtraction = await providers.ai.extractDeal(safeTranscript, languageHint, todayIso);
        }

        const transcript = (rawExtraction.originalTranscript || transcriptOverride || '').trim();
        if (!transcript || transcript.includes('[NO_SPEECH_DETECTED]') || transcript.length < 3) {
          job.status = 'FAILED';
          job.error =
            'No intelligible speech detected in the recording. Please speak clearly into the microphone or enter deal terms manually.';
          job.elapsedMs = Date.now() - started;
          await persistVoiceJob(job);
          return;
        }

        const hasDealFields = Boolean(
          rawExtraction.customerName?.trim() ||
            rawExtraction.productName?.trim() ||
            (rawExtraction.agreedPrice !== null && rawExtraction.agreedPrice > 0) ||
            (rawExtraction.quotedPrice !== null && rawExtraction.quotedPrice > 0) ||
            (rawExtraction.advanceMentioned !== null && rawExtraction.advanceMentioned > 0),
        );
        if (!hasDealFields) {
          job.status = 'FAILED';
          job.error =
            `Heard "${transcript}", but no deal details (customer, product, or price) were detected. Please speak the deal terms and record again.`;
          job.elapsedMs = Date.now() - started;
          await persistVoiceJob(job);
          return;
        }

        const transcriptCheck = inspectPromptInput(transcript);
        if (!transcriptCheck.allowed && guardrailConfig.blockPromptInjection) {
          job.status = 'FAILED';
          job.error = `Blocked by Model Armor guardrails (${transcriptCheck.matchedSignals.join(', ')}): ${transcriptCheck.reason}`;
          job.elapsedMs = Date.now() - started;
          await persistVoiceJob(job);
          return;
        }

        const { extraction } = applyDealGuardrails(
          { ...rawExtraction, originalTranscript: transcript },
          guardrailConfig,
        );
        job.extraction = extraction;
        job.status = 'NEEDS_REVIEW';
        job.elapsedMs = Date.now() - started;
        await persistVoiceJob(job);
      } catch (err: unknown) {
        console.error(`Voice extraction job ${jobId} failed:`, err);
        job.status = 'FAILED';
        job.error =
          err instanceof Error
            ? err.message
            : 'AI extraction encountered an error. You can retry or complete the deal manually.';
        job.elapsedMs = Date.now() - job.createdAtMs;
        await persistVoiceJob(job);
      }
    })();

    res.status(202).json({
      jobId,
      status: 'PROCESSING',
      deduplicated: false,
    });
  });

  router.get('/api/v1/deals/jobs/:jobId', requireAuth, async (req: AuthRequest, res: Response) => {
    const jobId = String(req.params.jobId || '');
    const job = await loadVoiceJob(req.user!.uid, jobId);
    if (!job || job.merchantUid !== req.user!.uid) {
      res.status(404).json({ error: 'Voice processing job not found.' });
      return;
    }
    res.json({
      jobId: job.jobId,
      status: job.status,
      elapsedMs: job.elapsedMs,
      storageUri: job.storageUri,
      storageProvider: job.storageProvider,
      extraction: job.extraction,
      error: job.error,
    });
  });

  router.post('/api/v1/agent/chat', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    if (!checkRateLimit(uid, 50)) {
      res.status(429).json({ error: 'Too many assistant requests. Please try again shortly.' });
      return;
    }
    const parsed = agentChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid assistant chat payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const inputCheck = inspectPromptInput(parsed.data.message);
      if (!inputCheck.allowed && guardrailConfig.blockPromptInjection) {
        res.status(200).json(buildBlockedChatResponse(inputCheck));
        return;
      }
      for (const h of parsed.data.history) {
        if (h.role === 'user') {
          const histCheck = inspectPromptInput(h.text);
          if (!histCheck.allowed && guardrailConfig.blockPromptInjection) {
            res.status(200).json(buildBlockedChatResponse(histCheck));
            return;
          }
        }
      }

      const result = await providers.ai.chatAssistant(
        inputCheck.sanitizedText || parsed.data.message,
        parsed.data.history,
        parsed.data.contextSnapshot as MerchantContextSnapshot,
        guardrailConfig,
      );
      res.json(result);
    } catch (err: unknown) {
      console.error('AI Assistant execution failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI assistant failed to process your request.',
      });
    }
  });

  router.post('/api/v1/guardrails/evaluate-deal', requireAuth, (req: AuthRequest, res: Response) => {
    const parsed = evaluateDealGuardrailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid deal guardrail payload.', details: parsed.error.flatten() });
      return;
    }
    const report = evaluateDealGuardrails(parsed.data, guardrailConfig);
    res.json(report);
  });

  router.post('/api/v1/voice/negotiate', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    if (!checkRateLimit(uid, 40)) {
      res.status(429).json({ error: 'Too many negotiation requests. Please wait shortly.' });
      return;
    }

    const parsed = negotiateVoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid negotiation request.', details: parsed.error.flatten() });
      return;
    }

    const inputCheck = inspectPromptInput(parsed.data.buyerMessage);
    if (!inputCheck.allowed && guardrailConfig.blockPromptInjection) {
      res.status(200).json({
        guardrailBlocked: true,
        replyText: `Polite policy notice (${inputCheck.matchedSignals.join(', ')}): Only the store owner can approve price changes or mark payments settled.`,
        proposedPromiseDate: null,
        proposedAmountRupees: null,
        shouldSendPaymentLink: false,
        sentiment: 'DISPUTING',
        warnings: [inputCheck.reason],
        pendingApprovalActions: [],
      });
      return;
    }

    try {
      const todayIso = getTodayIsoInTimezone();
      const d = parsed.data.dealContext;
      const negResult = await providers.ai.negotiateBuyer({
        buyerMessage: inputCheck.sanitizedText || parsed.data.buyerMessage,
        history: parsed.data.history,
        dealContext: {
          ...d,
          languageHint: parsed.data.languageHint,
          todayIso,
          maxDiscountPercent: guardrailConfig.maxDiscountPercent,
        },
      });

      const pendingApprovalActions = [];
      if (negResult.proposedPromiseDate) {
        const committedRupees = negResult.proposedAmountRupees ?? d.outstandingRupees;
        pendingApprovalActions.push({
          id: `neg_prm_${Date.now()}`,
          type: 'UPDATE_PROMISE' as const,
          title: `Log Buyer Promise — ${d.customerName}`,
          description: `Buyer committed to pay ₹${committedRupees.toLocaleString('en-IN')} on ${negResult.proposedPromiseDate}.`,
          dealId: parsed.data.dealId,
          customerId: d.customerId,
          customerName: d.customerName,
          promisedDate: negResult.proposedPromiseDate,
          promiseText: `Voice negotiation commitment: ₹${committedRupees.toLocaleString('en-IN')} by ${negResult.proposedPromiseDate}`,
          amountRupees: committedRupees,
        });

        if (negResult.proposedPromiseDate !== d.paymentDueDate) {
          const dealValidation = evaluateDealGuardrails(
            {
              quotedPrice: d.agreedRupees,
              agreedPrice: d.agreedRupees,
              discount: 0,
            },
            guardrailConfig,
          );
          pendingApprovalActions.push({
            id: `neg_deal_${Date.now() + 2}`,
            type: 'PREPARE_DEAL_UPDATE' as const,
            title: `Update Deal Due Date — ${d.customerName}`,
            description: `Update due date on ${d.productName} to ${negResult.proposedPromiseDate} based on validated negotiation.`,
            dealId: parsed.data.dealId,
            customerId: d.customerId,
            customerName: d.customerName,
            productName: d.productName,
            paymentDueDate: negResult.proposedPromiseDate,
            notes: `Negotiated commitment: ₹${committedRupees.toLocaleString('en-IN')} by ${negResult.proposedPromiseDate}`,
            guardrailWarnings: dealValidation.warnings,
          });
        }
      }
      if (negResult.shouldSendPaymentLink && d.outstandingRupees > 0) {
        const linkAmount = Math.min(
          d.outstandingRupees,
          negResult.proposedAmountRupees ?? d.outstandingRupees,
        );
        pendingApprovalActions.push({
          id: `neg_pay_${Date.now() + 1}`,
          type: 'PREPARE_PAYMENT_LINK' as const,
          title: `Send Razorpay UPI Link — ${d.customerName}`,
          description: `Create & send ₹${linkAmount.toLocaleString('en-IN')} payment link for ${d.productName}.`,
          dealId: parsed.data.dealId,
          customerId: d.customerId,
          customerName: d.customerName,
          amountRupees: linkAmount,
        });
      }

      res.json({
        ...negResult,
        pendingApprovalActions,
      });
    } catch (err: unknown) {
      console.error('Buyer voice negotiation failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Buyer negotiation failed.',
      });
    }
  });

  return router;
}
