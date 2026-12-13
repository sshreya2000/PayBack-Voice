import { validateProviderConfig, type ProviderConfig, type ProviderValidationResult } from './config.ts';
import { GeminiAIProvider, OllamaAIProvider, type AIProvider } from './ai.ts';
import {
  EmailNotificationProvider,
  MockNotificationProvider,
  TelegramNotificationProvider,
  WhatsAppClickToChatProvider,
  WhatsAppNotificationProvider,
  type NotificationProvider,
} from './notification.ts';
import {
  MockPaymentProvider,
  RazorpayPaymentProvider,
  UpiDirectPaymentProvider,
  type PaymentProvider,
} from './payment.ts';
import {
  GoogleCloudStorageProvider,
  LocalStorageProvider,
  type StorageProvider,
} from './storage.ts';

export interface ProviderRegistry {
  config: ProviderConfig;
  validation: ProviderValidationResult;
  payment: PaymentProvider;
  notification: NotificationProvider;
  ai: AIProvider;
  storage: StorageProvider;
}

export function createProviderRegistry(
  env: Record<string, string | undefined> = process.env,
): ProviderRegistry {
  const validation = validateProviderConfig(env);
  if (!validation.valid) {
    throw new Error(
      `Provider configuration validation failed at startup:\n- ${validation.errors.join('\n- ')}`,
    );
  }

  const { config } = validation;

  let payment: PaymentProvider;
  if (config.paymentProvider === 'razorpay') {
    payment = new RazorpayPaymentProvider(
      env.RAZORPAY_KEY_ID || '',
      env.RAZORPAY_KEY_SECRET || '',
      env.RAZORPAY_WEBHOOK_SECRET || '',
    );
  } else if (config.paymentProvider === 'upi-direct') {
    payment = new UpiDirectPaymentProvider(
      config.merchantUpiId,
      config.merchantUpiName,
      env.RAZORPAY_WEBHOOK_SECRET,
    );
  } else {
    payment = new MockPaymentProvider(env.RAZORPAY_WEBHOOK_SECRET);
  }

  let notification: NotificationProvider;
  if (config.notificationProvider === 'whatsapp') {
    notification = new WhatsAppNotificationProvider(
      env.WHATSAPP_ACCESS_TOKEN || '',
      env.WHATSAPP_PHONE_NUMBER_ID || '',
      {
        apiVersion: env.WHATSAPP_API_VERSION,
        templateName: env.WHATSAPP_TEMPLATE_NAME,
        templateLanguage: env.WHATSAPP_TEMPLATE_LANG,
      },
    );
  } else if (config.notificationProvider === 'telegram') {
    notification = new TelegramNotificationProvider(
      env.TELEGRAM_BOT_TOKEN || '',
      env.TELEGRAM_DEFAULT_CHAT_ID || '',
    );
  } else if (config.notificationProvider === 'email') {
    notification = new EmailNotificationProvider({
      fromAddress: env.EMAIL_FROM || '',
      smtpHost: env.SMTP_HOST || '',
      smtpPort: env.SMTP_PORT ? Number(env.SMTP_PORT) : 587,
      smtpUser: env.SMTP_USER || '',
      smtpPass: env.SMTP_PASS || '',
      smtpSecure: env.SMTP_SECURE === 'true',
      webhookUrl: env.EMAIL_WEBHOOK_URL || '',
    });
  } else if (config.notificationProvider === 'whatsapp-link') {
    notification = new WhatsAppClickToChatProvider();
  } else {
    notification = new MockNotificationProvider();
  }

  const ai: AIProvider =
    config.aiProvider === 'ollama'
      ? new OllamaAIProvider(config.ollamaBaseUrl, config.ollamaModel)
      : new GeminiAIProvider();

  const storage: StorageProvider =
    config.storageProvider === 'gcs'
      ? new GoogleCloudStorageProvider(config.gcsBucketName, {
        projectId: config.gcpProjectId || undefined,
        keyFilename: env.GOOGLE_APPLICATION_CREDENTIALS || undefined,
      })
      : new LocalStorageProvider(config.localStorageDir);

  return {
    config,
    validation,
    payment,
    notification,
    ai,
    storage,
  };
}
