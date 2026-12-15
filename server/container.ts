import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import type { ExtractedDealResult } from '../src/types/domain.ts';
import { loadGuardrailConfig, type GuardrailConfig } from './guardrails/modelArmor.ts';
import { createProviderRegistry, type ProviderRegistry } from './providers/index.ts';
import {
  createAdminFirestoreSchedulerStore,
  type SchedulerStore,
} from './services/schedulerRunner.ts';
import { loadTwilioConfig, type TwilioConfig } from './services/telephony.ts';
import {
  createAdminFirestoreWorkflowStore,
  type WorkflowEngineStore,
} from './services/workflowEngine.ts';
import { createAdminFirestoreWebhookStore, type WebhookStore } from './webhooks/razorpayWebhook.ts';
import { createRateLimiter, createRequireAuth } from './middleware/auth.ts';

export interface VoiceJobRecord {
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

export interface ProcessedMockWebhookEvent {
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

export interface AppContainer {
  providers: ProviderRegistry;
  guardrailConfig: GuardrailConfig;
  twilioConfig: TwilioConfig;
  adminAuth: Auth;
  adminDb: Firestore;
  webhookStore: WebhookStore;
  schedulerStore: SchedulerStore;
  workflowStore: WorkflowEngineStore;
  requireAuth: ReturnType<typeof createRequireAuth>;
  checkRateLimit: ReturnType<typeof createRateLimiter>;
  voiceJobs: Map<string, VoiceJobRecord>;
  voiceIdempotencyIndex: Map<string, string>;
  storedAudioCount: { total: number };
  processedWebhookEvents: Map<string, ProcessedMockWebhookEvent>;
  serverTimestamp: () => unknown;
  persistVoiceJob(job: VoiceJobRecord): Promise<void>;
  loadVoiceJob(merchantUid: string, jobId: string): Promise<VoiceJobRecord | null>;
  findVoiceJobByHash(merchantUid: string, idempotencyHash: string): Promise<VoiceJobRecord | null>;
  getMerchantStoreName(merchantUid: string): Promise<string>;
  getNotificationChannel(): 'WHATSAPP_CLOUD' | 'WHATSAPP_MOCK';
}

export function createAppContainer(
  env: Record<string, string | undefined> = process.env,
): AppContainer {
  const providers = createProviderRegistry(env);
  const guardrailConfig = loadGuardrailConfig(env);
  const twilioConfig = loadTwilioConfig(env);

  console.log(
    `[PayBack Voice] Providers initialized -> payment=${providers.payment.providerName}, notification=${providers.notification.providerName}, ai=${providers.ai.providerName}, storage=${providers.storage.providerName}`,
  );
  console.log(
    `[PayBack Voice] Model Armor guardrails -> maxDiscountPercent=${guardrailConfig.maxDiscountPercent}%, maxDiscountInr=₹${guardrailConfig.maxDiscountInr}, blockPromptInjection=${guardrailConfig.blockPromptInjection}`,
  );
  for (const warning of providers.validation.warnings) {
    console.warn(`[PayBack Voice] Config warning: ${warning}`);
  }

  const adminApp = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId });
  const adminAuth = getAuth(adminApp);
  const adminDb =
    firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(adminApp, firebaseConfig.firestoreDatabaseId)
      : getFirestore(adminApp);

  const serverTimestamp = () => FieldValue.serverTimestamp();
  const webhookStore = createAdminFirestoreWebhookStore(adminDb, serverTimestamp);
  const schedulerStore = createAdminFirestoreSchedulerStore(adminDb, serverTimestamp);
  const workflowStore = createAdminFirestoreWorkflowStore(adminDb, serverTimestamp);

  const voiceJobs = new Map<string, VoiceJobRecord>();
  const voiceIdempotencyIndex = new Map<string, string>();
  const storedAudioCount = { total: 0 };
  const processedWebhookEvents = new Map<string, ProcessedMockWebhookEvent>();

  return {
    providers,
    guardrailConfig,
    twilioConfig,
    adminAuth,
    adminDb,
    webhookStore,
    schedulerStore,
    workflowStore,
    requireAuth: createRequireAuth(adminAuth),
    checkRateLimit: createRateLimiter(),
    voiceJobs,
    voiceIdempotencyIndex,
    storedAudioCount,
    processedWebhookEvents,
    serverTimestamp,

    async persistVoiceJob(job: VoiceJobRecord): Promise<void> {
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
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
      } catch {
        // Non-fatal fallback to in-memory cache when local ADC is unavailable
      }
    },

    async loadVoiceJob(merchantUid: string, jobId: string): Promise<VoiceJobRecord | null> {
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
    },

    async findVoiceJobByHash(
      merchantUid: string,
      idempotencyHash: string,
    ): Promise<VoiceJobRecord | null> {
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
    },

    async getMerchantStoreName(merchantUid: string): Promise<string> {
      try {
        const snap = await adminDb.collection('merchants').doc(merchantUid).get();
        const name = snap.exists ? String(snap.data()?.storeName || '').trim() : '';
        if (name) return name;
      } catch {
        // Non-fatal fallback
      }
      return providers.config.merchantUpiName || 'PayBack Voice';
    },

    getNotificationChannel(): 'WHATSAPP_CLOUD' | 'WHATSAPP_MOCK' {
      return providers.notification.providerName === 'WHATSAPP_CLOUD'
        ? 'WHATSAPP_CLOUD'
        : 'WHATSAPP_MOCK';
    },
  };
}
