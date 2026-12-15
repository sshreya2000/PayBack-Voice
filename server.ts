import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppContainer } from './server/container.ts';
import type { RawBodyRequest } from './server/middleware/auth.ts';
import { createPaymentRouter } from './server/routes/paymentRoutes.ts';
import { createReminderAndWorkflowRouter } from './server/routes/reminderAndWorkflowRoutes.ts';
import { createTelephonyRouter } from './server/routes/telephonyRoutes.ts';
import { createVoiceRouter } from './server/routes/voiceRoutes.ts';
import { runDueRemindersTick } from './server/services/schedulerRunner.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const container = createAppContainer(process.env);
  const { providers, guardrailConfig, schedulerStore, voiceJobs, storedAudioCount, processedWebhookEvents } =
    container;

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

  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'UP',
      service: 'payback-voice-api',
      environment: process.env.APP_ENV || 'local',
      providers: {
        ai: providers.ai.providerName,
        aiMode: providers.config.vertexAiEnabled
          ? 'vertexai'
          : providers.config.aiProvider === 'ollama'
            ? 'ollama'
            : 'gemini-api',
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

  app.use(createVoiceRouter(container));
  app.use(createPaymentRouter(container));
  app.use(createReminderAndWorkflowRouter(container));
  app.use(createTelephonyRouter(container));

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
