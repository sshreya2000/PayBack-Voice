export type PaymentProviderType = 'mock' | 'upi-direct' | 'razorpay';
export type NotificationProviderType = 'mock' | 'whatsapp-link' | 'telegram' | 'email' | 'whatsapp';
export type AIProviderType = 'gemini' | 'ollama';
export type StorageProviderType = 'gcs' | 'local';

export interface ProviderConfig {
  appEnv: string;
  paymentProvider: PaymentProviderType;
  notificationProvider: NotificationProviderType;
  aiProvider: AIProviderType;
  storageProvider: StorageProviderType;
  gcpProjectId: string;
  vertexAiEnabled: boolean;
  vertexLocation: string;
  vertexModel: string;
  vertexAudioModel: string;
  gcsBucketName: string;
  localStorageDir: string;
  merchantUpiId: string;
  merchantUpiName: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
}

export interface ProviderValidationResult {
  valid: boolean;
  config: ProviderConfig;
  warnings: string[];
  errors: string[];
}

const ALLOWED_OLLAMA_HOSTS = new Set(['localhost', '127.0.0.1', 'ollama', 'host.docker.internal']);
const VALID_UPI_VPA_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/;

export function validateProviderConfig(
  env: Record<string, string | undefined> = process.env,
): ProviderValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const appEnv = (env.APP_ENV || 'local').trim().toLowerCase();
  const gcpProjectId = (env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || '').trim();
  const gcsBucketName = (env.GCS_BUCKET_NAME || '').trim();
  const merchantUpiId = (env.MERCHANT_UPI_ID || '').trim();
  const merchantUpiName = (env.MERCHANT_UPI_NAME || 'PayBack Voice Store').trim();

  // Smart Google-Cloud-first & Free/Open-Source defaults:
  // - Storage prefers GCS automatically when GCS_BUCKET_NAME is set, else safe local fallback.
  // - Payment prefers upi-direct automatically when MERCHANT_UPI_ID is set, else mock sandbox.
  // - Notification defaults to free whatsapp-link (zero Meta Business API required).
  const rawPayment = (env.PAYMENT_PROVIDER || (merchantUpiId ? 'upi-direct' : 'mock')).trim().toLowerCase();
  const rawNotification = (env.NOTIFICATION_PROVIDER || 'whatsapp-link').trim().toLowerCase();
  const rawAi = (env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  const rawStorage = (env.STORAGE_PROVIDER || (gcsBucketName ? 'gcs' : 'local')).trim().toLowerCase();

  if (rawPayment !== 'mock' && rawPayment !== 'upi-direct' && rawPayment !== 'razorpay') {
    errors.push(`Invalid PAYMENT_PROVIDER="${rawPayment}". Allowed: mock, upi-direct, razorpay.`);
  }
  if (
    rawNotification !== 'mock' &&
    rawNotification !== 'whatsapp-link' &&
    rawNotification !== 'telegram' &&
    rawNotification !== 'email' &&
    rawNotification !== 'whatsapp'
  ) {
    errors.push(
      `Invalid NOTIFICATION_PROVIDER="${rawNotification}". Allowed: whatsapp-link, telegram, email, mock, whatsapp.`,
    );
  }
  if (rawAi !== 'gemini' && rawAi !== 'ollama') {
    errors.push(`Invalid AI_PROVIDER="${rawAi}". Allowed: gemini, ollama.`);
  }
  if (rawStorage !== 'gcs' && rawStorage !== 'local') {
    errors.push(`Invalid STORAGE_PROVIDER="${rawStorage}". Allowed: gcs, local.`);
  }

  // PaymentProvider validation
  if (rawPayment === 'razorpay') {
    if (!env.RAZORPAY_KEY_ID?.trim()) errors.push('RAZORPAY_KEY_ID is required when PAYMENT_PROVIDER=razorpay.');
    if (!env.RAZORPAY_KEY_SECRET?.trim()) errors.push('RAZORPAY_KEY_SECRET is required when PAYMENT_PROVIDER=razorpay.');
    if (!env.RAZORPAY_WEBHOOK_SECRET?.trim()) {
      errors.push('RAZORPAY_WEBHOOK_SECRET is required when PAYMENT_PROVIDER=razorpay.');
    }
  } else if (rawPayment === 'upi-direct') {
    if (!merchantUpiId || !VALID_UPI_VPA_RE.test(merchantUpiId)) {
      errors.push(
        'Valid MERCHANT_UPI_ID (e.g., storename@okaxis) is required when PAYMENT_PROVIDER=upi-direct.',
      );
    } else {
      warnings.push(
        `PaymentProvider using free NPCI UPI Direct (${merchantUpiId}, ₹0 gateway fees). Settlement requires merchant bank/UTR verification.`,
      );
    }
  } else {
    warnings.push(
      'PaymentProvider running in MOCK sandbox mode (simulated payments are never marked live-verified). Set MERCHANT_UPI_ID for free NPCI UPI QR links.',
    );
  }

  // NotificationProvider validation
  if (rawNotification === 'whatsapp') {
    if (!env.WHATSAPP_ACCESS_TOKEN?.trim()) {
      errors.push('WHATSAPP_ACCESS_TOKEN is required when NOTIFICATION_PROVIDER=whatsapp.');
    }
    if (!env.WHATSAPP_PHONE_NUMBER_ID?.trim()) {
      errors.push('WHATSAPP_PHONE_NUMBER_ID is required when NOTIFICATION_PROVIDER=whatsapp.');
    }
  } else if (rawNotification === 'telegram') {
    if (!env.TELEGRAM_BOT_TOKEN?.trim()) {
      errors.push('TELEGRAM_BOT_TOKEN is required when NOTIFICATION_PROVIDER=telegram (free via @BotFather).');
    }
    if (!env.TELEGRAM_DEFAULT_CHAT_ID?.trim()) {
      warnings.push('TELEGRAM_DEFAULT_CHAT_ID is unset; specify a chat ID per dispatch or configure a default chat ID.');
    }
  } else if (rawNotification === 'email') {
    if (!env.EMAIL_FROM?.trim() || !env.EMAIL_FROM.includes('@')) {
      errors.push('Valid EMAIL_FROM is required when NOTIFICATION_PROVIDER=email.');
    }
    if (!env.SMTP_HOST?.trim() && !env.EMAIL_WEBHOOK_URL?.trim()) {
      errors.push('SMTP_HOST (e.g. smtp.gmail.com or localhost for Mailpit) or EMAIL_WEBHOOK_URL is required when NOTIFICATION_PROVIDER=email.');
    }
  } else if (rawNotification === 'whatsapp-link') {
    warnings.push(
      'NotificationProvider using free WhatsApp Click-to-Chat (wa.me links — zero Meta Business account required).',
    );
  } else {
    warnings.push('NotificationProvider running in MOCK mode (messages recorded in outbox without external delivery).');
  }

  // AIProvider validation (Vertex AI via ADC preferred when GCP project is configured)
  const ollamaBaseUrl = (env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim();
  const ollamaModel = (env.OLLAMA_MODEL || 'llama3.2').trim();
  const vertexProjectId = (env.VERTEX_PROJECT_ID || gcpProjectId).trim();
  const vertexLocation = (env.VERTEX_LOCATION || env.GOOGLE_CLOUD_LOCATION || 'asia-south1').trim();
  const regionalDefaultModel = vertexLocation.toLowerCase() === 'global' ? 'gemini-3.8-flash' : 'gemini-3.5-flash';
  const vertexModel = (env.VERTEX_GEMINI_MODEL || regionalDefaultModel).trim();
  const vertexAudioModel = (env.VERTEX_AUDIO_MODEL || vertexModel).trim();
  const rawVertexFlag = env.VERTEX_AI_ENABLED?.trim().toLowerCase();
  const hasRealProject = Boolean(vertexProjectId && vertexProjectId !== 'your-gcp-project-id');
  const vertexAiEnabled =
    rawAi === 'gemini' &&
    (rawVertexFlag === 'true' || (rawVertexFlag !== 'false' && hasRealProject));

  if (rawAi === 'gemini') {
    if (vertexAiEnabled) {
      if (!hasRealProject) {
        errors.push('GOOGLE_CLOUD_PROJECT (or VERTEX_PROJECT_ID) is required when VERTEX_AI_ENABLED=true.');
      }
      if (!vertexLocation || !/^[a-z0-9-]+$/.test(vertexLocation)) {
        errors.push(`Invalid VERTEX_LOCATION="${vertexLocation}". Expected a GCP region like asia-south1 or global.`);
      }
    } else if (!env.GEMINI_API_KEY?.trim()) {
      warnings.push(
        'Neither Vertex AI (GOOGLE_CLOUD_PROJECT) nor GEMINI_API_KEY is configured; Gemini AI endpoints will return a configuration error until provided.',
      );
    }
  } else if (rawAi === 'ollama') {
    try {
      const parsed = new URL(ollamaBaseUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push('OLLAMA_BASE_URL must use http or https scheme.');
      } else if (!ALLOWED_OLLAMA_HOSTS.has(parsed.hostname)) {
        errors.push(`OLLAMA_BASE_URL host "${parsed.hostname}" is not in the local allowlist.`);
      }
    } catch {
      errors.push(`OLLAMA_BASE_URL="${ollamaBaseUrl}" is not a valid URL.`);
    }
  }

  // StorageProvider validation (Google Cloud Storage preferred via ADC / Service Account)
  if (rawStorage === 'gcs') {
    if (!gcsBucketName) {
      errors.push('GCS_BUCKET_NAME is required when STORAGE_PROVIDER=gcs.');
    } else if (!/^[a-z0-9._-]+$/.test(gcsBucketName)) {
      errors.push(`Invalid GCS_BUCKET_NAME="${gcsBucketName}". Must be lowercase alphanumeric, dots, dashes, or underscores.`);
    }
  } else {
    warnings.push(
      'StorageProvider using local filesystem fallback. Set GCS_BUCKET_NAME (with Google Cloud ADC / Workload Identity) to store recordings in Google Cloud Storage.',
    );
  }

  const config: ProviderConfig = {
    appEnv,
    paymentProvider: (
      rawPayment === 'razorpay' || rawPayment === 'upi-direct' ? rawPayment : 'mock'
    ) as PaymentProviderType,
    notificationProvider: (
      ['whatsapp-link', 'telegram', 'email', 'whatsapp', 'mock'].includes(rawNotification)
        ? rawNotification
        : 'whatsapp-link'
    ) as NotificationProviderType,
    aiProvider: (rawAi === 'ollama' ? 'ollama' : 'gemini') as AIProviderType,
    storageProvider: (rawStorage === 'gcs' ? 'gcs' : 'local') as StorageProviderType,
    gcpProjectId: vertexProjectId,
    vertexAiEnabled,
    vertexLocation,
    vertexModel,
    vertexAudioModel,
    gcsBucketName,
    localStorageDir: (env.LOCAL_STORAGE_DIR || '.local_storage').trim(),
    merchantUpiId,
    merchantUpiName,
    ollamaBaseUrl,
    ollamaModel,
  };

  return {
    valid: errors.length === 0,
    config,
    warnings,
    errors,
  };
}
