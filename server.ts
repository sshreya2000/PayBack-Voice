import 'dotenv/config';
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import { negotiateWithBuyer, type MerchantContextSnapshot } from './server/gemini.ts';
import {
  applyDealGuardrails,
  buildBlockedChatResponse,
  evaluateDealGuardrails,
  inspectPromptInput,
  loadGuardrailConfig,
} from './server/guardrails/modelArmor.ts';
import { createProviderRegistry } from './server/providers/index.ts';
import {
  createAdminFirestoreSchedulerStore,
  runDueRemindersTick,
} from './server/services/schedulerRunner.ts';
import {
  buildNegotiationTwiml,
  initiateOutboundCall,
  isTwilioConfigured,
  loadTwilioConfig,
  verifyTwilioSignature,
} from './server/services/telephony.ts';
import {
  createAdminFirestoreWebhookStore,
  processPaymentWebhook,
} from './server/webhooks/razorpayWebhook.ts';
import type { ExtractedDealResult } from './src/types/domain.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Validate and initialize all 4 providers at startup (fail fast on invalid live config)
const providers = createProviderRegistry(process.env);
const guardrailConfig = loadGuardrailConfig(process.env);
console.log(
  `[PayBack Voice] Providers initialized -> payment=${providers.payment.providerName}, notification=${providers.notification.providerName}, ai=${providers.ai.providerName}, storage=${providers.storage.providerName}`,
);
console.log(
  `[PayBack Voice] Model Armor guardrails -> maxDiscountPercent=${guardrailConfig.maxDiscountPercent}%, maxDiscountInr=₹${guardrailConfig.maxDiscountInr}, blockPromptInjection=${guardrailConfig.blockPromptInjection}`,
);
if (providers.validation.warnings.length > 0) {
  for (const warning of providers.validation.warnings) {
    console.warn(`[PayBack Voice] Config warning: ${warning}`);
  }
}

// Initialize Firebase Admin using existing app for ID token verification & server-side Firestore webhooks
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const adminDb =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(adminApp, firebaseConfig.firestoreDatabaseId)
    : getFirestore(adminApp);
const webhookStore = createAdminFirestoreWebhookStore(adminDb, () => FieldValue.serverTimestamp());
const schedulerStore = createAdminFirestoreSchedulerStore(adminDb, () => FieldValue.serverTimestamp());
const twilioConfig = loadTwilioConfig(process.env);

interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

interface RawBodyRequest extends Request {
  rawBody?: string;
}

const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing Bearer token.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty Bearer token.' });
    return;
  }
  try {
    req.user = await adminAuth.verifyIdToken(token);
    next();
  } catch (err) {
    console.error('Firebase ID token verification failed:', err);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired authentication token.' });
  }
};

// Bounded in-memory async voice job registry + idempotency cache
interface VoiceJobRecord {
  jobId: string;
  merchantUid: string;
  idempotencyHash: string;
  status: 'PROCESSING' | 'NEEDS_REVIEW' | 'FAILED';
  createdAtMs: number;
  elapsedMs?: number;
  storageUri?: string;
  storageProvider?: string;
  extraction?: ExtractedDealResult;
  error?: string;
}

const voiceJobs = new Map<string, VoiceJobRecord>();
const voiceIdempotencyIndex = new Map<string, string>(); // `${uid}:${hash}` -> jobId

async function persistVoiceJob(job: VoiceJobRecord): Promise<void> {
  voiceJobs.set(job.jobId, job);
  try {
    await adminDb
      .collection('merchants')
      .doc(job.merchantUid)
      .collection('voiceJobs')
      .doc(job.jobId)
      .set(
        {
          ...job,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
  } catch {
    // Non-fatal fallback to in-memory cache when local ADC is unavailable
  }
}

async function loadVoiceJob(merchantUid: string, jobId: string): Promise<VoiceJobRecord | null> {
  const cached = voiceJobs.get(jobId);
  if (cached && cached.merchantUid === merchantUid) return cached;
  try {
    const snap = await adminDb
      .collection('merchants')
      .doc(merchantUid)
      .collection('voiceJobs')
      .doc(jobId)
      .get();
    if (!snap.exists) return null;
    const data = snap.data() as VoiceJobRecord | undefined;
    if (!data || data.merchantUid !== merchantUid) return null;
    voiceJobs.set(jobId, data);
    return data;
  } catch {
    return null;
  }
}

async function findVoiceJobByHash(merchantUid: string, idempotencyHash: string): Promise<VoiceJobRecord | null> {
  const dedupeKey = `${merchantUid}:${idempotencyHash}`;
  const cachedId = voiceIdempotencyIndex.get(dedupeKey);
  if (cachedId) {
    const cached = voiceJobs.get(cachedId);
    if (cached && cached.status !== 'FAILED') return cached;
  }
  try {
    const snap = await adminDb
      .collection('merchants')
      .doc(merchantUid)
      .collection('voiceJobs')
      .where('idempotencyHash', '==', idempotencyHash)
      .limit(2)
      .get();
    for (const docSnap of snap.docs) {
      const data = docSnap.data() as VoiceJobRecord;
      if (data.status !== 'FAILED') {
        voiceJobs.set(data.jobId, data);
        voiceIdempotencyIndex.set(dedupeKey, data.jobId);
        return data;
      }
    }
  } catch {
    // Ignore when local ADC unavailable
  }
  return null;
}
const storedAudioCount = { total: 0 };
const processedWebhookEvents = new Map<
  string,
  {
    providerEventId: string;
    merchantUid: string;
    paymentId: string;
    dealId: string;
    amountPaise: number;
    outcome: 'PAID' | 'PENDING' | 'FAILED';
    isSimulated: boolean;
    realGatewayVerified: boolean;
    processedAt: string;
  }
>();

// Simple per-user rate limiter (60 req/min on AI endpoints)
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(uid: string, limit = 60): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(uid);
  if (!bucket || now > bucket.resetAt) {
    rateLimitBuckets.set(uid, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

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

const notificationSchema = z.object({
  recipientPhone: z.string().max(32).optional(),
  recipientEmail: z.string().max(160).optional(),
  telegramChatId: z.string().max(64).optional(),
  customerName: z.string().min(1).max(120),
  eventType: z.enum([
    'PAYMENT_LINK',
    'PAYMENT_REMINDER',
    'DEAL_CONFIRMATION',
    'PAYMENT_RECEIPT',
    'REMINDER_CANCELLED',
  ]),
  subject: z.string().max(200).optional(),
  messageBody: z.string().min(1).max(1200),
  paymentLinkUrl: z.string().max(500).optional(),
  amountText: z.string().max(80).optional(),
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

const initiateCallSchema = z.object({
  dealId: z.string().min(1).max(128),
  toPhone: z.string().max(32).default(''),
  customerName: z.string().min(1).max(120),
  languageHint: z.enum(['English', 'Hindi', 'Kannada', 'Auto']).default('English'),
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '16mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    }),
  );

  // Operational Health Check (exposes sanitized active provider config & startup validation)
  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'UP',
      service: 'payback-voice-api',
      environment: process.env.APP_ENV || 'local',
      providers: {
        ai: providers.ai.providerName,
        aiMode: providers.config.vertexAiEnabled ? 'vertexai' : providers.config.aiProvider === 'ollama' ? 'ollama' : 'gemini-api',
        vertexLocation: providers.config.vertexAiEnabled ? providers.config.vertexLocation : undefined,
        vertexModel: providers.config.vertexAiEnabled ? providers.config.vertexModel : undefined,
        vertexAudioModel: providers.config.vertexAiEnabled ? providers.config.vertexAudioModel : undefined,
        payment: providers.payment.providerName,
        notification: providers.notification.providerName,
        storage: providers.storage.providerName,
        gcsBucketConfigured: Boolean(providers.config.gcsBucketName),
        database: 'firestore',
        isPaymentMock: providers.payment.isMock,
        isNotificationMock:
          providers.notification.providerName === 'MOCK' ||
          providers.notification.providerName === 'WHATSAPP_LINK',
      },
      validation: {
        valid: providers.validation.valid,
        warnings: providers.validation.warnings,
      },
      guardrails: {
        maxDiscountPercent: guardrailConfig.maxDiscountPercent,
        maxDiscountInr: guardrailConfig.maxDiscountInr,
        blockPromptInjection: guardrailConfig.blockPromptInjection,
      },
      stats: {
        activeVoiceJobs: voiceJobs.size,
        storedVoiceRecordings: storedAudioCount.total,
        verifiedWebhookEvents: processedWebhookEvents.size,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // ===========================================================================
  // MODULE B & C: Asynchronous Voice Deal Capture, StorageProvider & AIProvider
  // ===========================================================================
  app.post('/api/v1/deals/voice', requireAuth, async (req: AuthRequest, res: Response) => {
    const uid = req.user!.uid;
    if (!checkRateLimit(uid, 40)) {
      res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment before uploading another recording.' });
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

    // Content-hash idempotency (prevents duplicate processing if uploaded 10x)
    const rawKeyMaterial =
      idempotencyKey ||
      `${languageHint}:${transcriptOverride || audioBase64?.slice(0, 4096) || ''}:${audioBase64?.length || 0}`;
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

    // Non-blocking async storage + AI extraction pipeline
    void (async () => {
      try {
        const started = Date.now();
        let transcript = transcriptOverride?.trim() || '';
        if (audioBase64) {
          // Persist voice recording using active StorageProvider (LocalStorageProvider or GCS)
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

          transcript = await providers.ai.transcribeAudio(audioBase64, cleanMime, languageHint);
        }

        if (!transcript || transcript.includes('[NO_SPEECH_DETECTED]') || transcript.length < 3) {
          job.status = 'FAILED';
          job.error =
            'No intelligible speech detected in the recording. Please try speaking closer to the microphone or enter deal terms manually.';
          job.elapsedMs = Date.now() - started;
          await persistVoiceJob(job);
          return;
        }

        const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        const promptCheck = inspectPromptInput(transcript);
        const safeTranscript = promptCheck.sanitizedText || transcript;
        const rawExtraction = await providers.ai.extractDeal(safeTranscript, languageHint, todayIso);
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

  app.get('/api/v1/deals/jobs/:jobId', requireAuth, async (req: AuthRequest, res: Response) => {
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

  // ===========================================================================
  // MODULE F: PaymentProvider Abstraction & Webhook Pipeline
  // ===========================================================================
  app.post('/api/v1/payments/links', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = createLinkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payment link request.', details: parsed.error.flatten() });
      return;
    }
    try {
      const link = await providers.payment.createPaymentLink({
        merchantId: req.user!.uid,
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

  // Authenticated merchant simulator for MockPaymentProvider (PAID / PENDING / FAILED)
  // INVARIANT: Mock transactions ALWAYS return isSimulated=true & realGatewayVerified=false
  app.post('/api/v1/payments/simulate-webhook', requireAuth, (req: AuthRequest, res: Response) => {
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

    const { paymentId, dealId, amountPaise, paymentMethod, providerEventId, outcome, tamperSignature } = parsed.data;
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

    // Strict Idempotency Check on providerEventId (especially for PAID settlement replays)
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
    // Record idempotency lock for terminal PAID or FAILED events (PENDING can later settle)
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
      realGatewayVerified: simResult.realGatewayVerified, // ALWAYS false for mock
      duplicate: false,
      outcome: simResult.outcome,
      status: simResult.outcome,
      providerEventId,
      webhookSignature: `mock_sandbox_hmac:${simResult.webhookSignature}`,
      settledAt: simResult.settledAt,
      note: simResult.note,
    });
  });

  // Direct external gateway webhook endpoint (HMAC-SHA256 verified + durable Firestore transaction)
  app.post('/api/v1/payments/webhooks/:provider', async (req: RawBodyRequest, res: Response) => {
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

  // ===========================================================================
  // MODULE H: NotificationProvider Dispatch (Mock / WhatsApp / Email)
  // ===========================================================================
  app.post('/api/v1/notifications/dispatch', requireAuth, async (req: AuthRequest, res: Response) => {
    const parsed = notificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid notification dispatch request.', details: parsed.error.flatten() });
      return;
    }
    const result = await providers.notification.dispatch(parsed.data);
    res.json(result);
  });

  // ===========================================================================
  // MODULE I: AIProvider Assistant (Gemini / Ollama)
  // ===========================================================================
  app.post('/api/v1/agent/chat', requireAuth, async (req: AuthRequest, res: Response) => {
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
      );
      res.json(result);
    } catch (err: unknown) {
      console.error('AI Assistant execution failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI assistant failed to process your request.',
      });
    }
  });

  app.post('/api/v1/guardrails/evaluate-deal', requireAuth, (req: AuthRequest, res: Response) => {
    const parsed = evaluateDealGuardrailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid deal guardrail payload.', details: parsed.error.flatten() });
      return;
    }
    const report = evaluateDealGuardrails(parsed.data, guardrailConfig);
    res.json(report);
  });

  // ===========================================================================
  // MODULE J: Cloud Scheduler Autonomous Reminder Runner
  // ===========================================================================
  app.post('/api/v1/internal/reminders/run', async (req: Request, res: Response) => {
    const configuredSecret = (process.env.CLOUD_SCHEDULER_SECRET || '').trim();
    const providedSecret = String(req.headers['x-scheduler-secret'] || '').trim();
    if (configuredSecret) {
      const a = Buffer.from(configuredSecret, 'utf8');
      const b = Buffer.from(providedSecret, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Unauthorized: invalid scheduler secret.' });
        return;
      }
    } else {
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Unauthorized: configure CLOUD_SCHEDULER_SECRET or pass Bearer OIDC/Firebase token.' });
        return;
      }
      try {
        await adminAuth.verifyIdToken(authHeader.slice('Bearer '.length).trim());
      } catch {
        res.status(401).json({ error: 'Unauthorized: invalid scheduler token.' });
        return;
      }
    }

    try {
      const summary = await runDueRemindersTick({
        store: schedulerStore,
        notificationProvider: providers.notification,
      });
      res.json({ status: 'OK', ...summary });
    } catch (err: unknown) {
      console.error('Cloud Scheduler reminder run failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run scheduled reminders.',
      });
    }
  });

  app.post('/api/v1/reminders/run-due', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const ignoreQuietHours = Boolean(req.body?.ignoreQuietHours);
      const ignoreScheduledDate = Boolean(req.body?.ignoreScheduledDate);
      const reminderId =
        typeof req.body?.reminderId === 'string' && req.body.reminderId.trim()
          ? req.body.reminderId.trim()
          : undefined;
      const summary = await runDueRemindersTick({
        store: schedulerStore,
        notificationProvider: providers.notification,
        merchantId: req.user!.uid,
        reminderId,
        ignoreQuietHours,
        ignoreScheduledDate,
      });
      res.json({ status: 'OK', ...summary });
    } catch (err: unknown) {
      console.error('Merchant reminder tick failed:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process due reminders.',
      });
    }
  });

  // ===========================================================================
  // MODULE K: Buyer Live Voice Negotiation & Telephony (Twilio / In-App Voice)
  // ===========================================================================
  app.post('/api/v1/voice/negotiate', requireAuth, async (req: AuthRequest, res: Response) => {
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
      const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const d = parsed.data.dealContext;
      const negResult = await negotiateWithBuyer({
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
        pendingApprovalActions.push({
          id: `neg_prm_${Date.now()}`,
          type: 'UPDATE_PROMISE' as const,
          title: `Log Buyer Promise — ${d.customerName}`,
          description: `Buyer committed to pay ₹${(negResult.proposedAmountRupees ?? d.outstandingRupees).toLocaleString('en-IN')} on ${negResult.proposedPromiseDate}.`,
          dealId: parsed.data.dealId,
          customerId: d.customerId,
          customerName: d.customerName,
          promisedDate: negResult.proposedPromiseDate,
          promiseText: `Voice negotiation commitment: ₹${(negResult.proposedAmountRupees ?? d.outstandingRupees).toLocaleString('en-IN')} by ${negResult.proposedPromiseDate}`,
          amountRupees: negResult.proposedAmountRupees ?? d.outstandingRupees,
        });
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

  app.post('/api/v1/telephony/calls', requireAuth, async (req: AuthRequest, res: Response) => {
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

  app.post(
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

      let sayText = 'Namaste, this is PayBack Voice calling regarding your store balance. When would you like us to send the UPI payment link?';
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
            const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
            const inputCheck = inspectPromptInput(speechResult);
            if (!inputCheck.allowed && guardrailConfig.blockPromptInjection) {
              sayText = 'Thank you. Our store owner will follow up with you directly.';
              hangup = true;
            } else {
              const neg = await negotiateWithBuyer({
                buyerMessage: inputCheck.sanitizedText || speechResult,
                history: [],
                dealContext: {
                  storeName: String(merchData.storeName || 'Our Store'),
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

  // ===========================================================================
  // Vite Middleware (Dev) or Static Production Bundle (Prod)
  // ===========================================================================
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`PayBack Voice server listening on http://0.0.0.0:${port}`);
  });

  // Autonomous background reminder dispatcher (checks due reminders periodically without manual clicks)
  const autoReminderIntervalMs = Number(process.env.AUTO_REMINDER_INTERVAL_MS ?? '60000');
  if (Number.isFinite(autoReminderIntervalMs) && autoReminderIntervalMs > 0) {
    let autoTickRunning = false;
    setInterval(() => {
      if (autoTickRunning) return;
      autoTickRunning = true;
      void runDueRemindersTick({
        store: schedulerStore,
        notificationProvider: providers.notification,
      })
        .then((summary) => {
          if (summary.dispatched > 0 || summary.failed > 0 || summary.skippedSettled > 0) {
            console.log(
              `[PayBack Voice] Auto-reminder tick -> dispatched=${summary.dispatched}, failed=${summary.failed}, skippedSettled=${summary.skippedSettled}, deferredQuietHours=${summary.deferredQuietHours}`,
            );
          }
        })
        .catch((err) => {
          console.error('[PayBack Voice] Auto-reminder tick failed:', err);
        })
        .finally(() => {
          autoTickRunning = false;
        });
    }, Math.max(10_000, autoReminderIntervalMs));
  }
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
