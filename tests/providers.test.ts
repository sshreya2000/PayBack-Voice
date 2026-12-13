import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateProviderConfig } from '../server/providers/config.ts';
import { createProviderRegistry } from '../server/providers/index.ts';
import {
  MockPaymentProvider,
  RazorpayPaymentProvider,
  UpiDirectPaymentProvider,
} from '../server/providers/payment.ts';
import {
  EmailNotificationProvider,
  MockNotificationProvider,
  TelegramNotificationProvider,
  WhatsAppClickToChatProvider,
  WhatsAppNotificationProvider,
} from '../server/providers/notification.ts';
import { GeminiAIProvider, OllamaAIProvider } from '../server/providers/ai.ts';
import { GoogleCloudStorageProvider, LocalStorageProvider } from '../server/providers/storage.ts';

test('Startup config validator works out-of-the-box with free providers and zero Meta/Razorpay credentials', () => {
  const result = validateProviderConfig({});
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.config.paymentProvider, 'mock');
  assert.equal(result.config.notificationProvider, 'whatsapp-link');
  assert.equal(result.config.aiProvider, 'gemini');
  assert.equal(result.config.storageProvider, 'local');
});

test('Startup config auto-selects GCS and UPI Direct when GCS_BUCKET_NAME and MERCHANT_UPI_ID are configured', () => {
  const result = validateProviderConfig({
    GOOGLE_CLOUD_PROJECT: 'payback-gcp-prod',
    GCS_BUCKET_NAME: 'payback-voice-audio-prod',
    MERCHANT_UPI_ID: 'sharmafurniture@okaxis',
  });
  assert.equal(result.valid, true);
  assert.equal(result.config.storageProvider, 'gcs');
  assert.equal(result.config.paymentProvider, 'upi-direct');
  assert.equal(result.config.notificationProvider, 'whatsapp-link');
  assert.equal(result.config.aiProvider, 'gemini');
});

test('Startup config validator fails fast when live providers lack required credentials or safe hosts', () => {
  const result = validateProviderConfig({
    PAYMENT_PROVIDER: 'razorpay',
    NOTIFICATION_PROVIDER: 'telegram',
    AI_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: 'http://169.254.169.254/latest/meta-data',
    STORAGE_PROVIDER: 'gcs',
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('RAZORPAY_KEY_ID')));
  assert.ok(result.errors.some((e) => e.includes('TELEGRAM_BOT_TOKEN')));
  assert.ok(result.errors.some((e) => e.includes('OLLAMA_BASE_URL')));
  assert.ok(result.errors.some((e) => e.includes('GCS_BUCKET_NAME')));

  assert.throws(() => createProviderRegistry({ PAYMENT_PROVIDER: 'razorpay' }), /Provider configuration validation failed/);
});

test('UpiDirectPaymentProvider generates valid free NPCI upi://pay deep links with ₹0 gateway fees', async () => {
  assert.throws(() => new UpiDirectPaymentProvider('not-a-vpa'), /MERCHANT_UPI_ID/);

  const upi = new UpiDirectPaymentProvider('sharmafurniture@okaxis', 'Sharma Furniture');
  assert.equal(upi.providerName, 'UPI_DIRECT');
  assert.equal(upi.isMock, false);

  const link = await upi.createPaymentLink({
    merchantId: 'm1',
    dealId: 'deal_priya',
    customerName: 'Priya Sharma',
    customerPhone: '+919845022190',
    amountPaise: 2350000,
    description: '3-Seater Teak Sofa Balance',
  });
  assert.equal(link.provider, 'UPI_DIRECT');
  assert.equal(link.isSimulated, false);
  assert.ok(link.paymentLinkUrl.startsWith('upi://pay?'));
  assert.ok(link.paymentLinkUrl.includes('pa=sharmafurniture%40okaxis'));
  assert.ok(link.paymentLinkUrl.includes('am=23500.00'));
  assert.ok(link.paymentLinkUrl.includes('cu=INR'));
});

test('MockPaymentProvider simulates PAID/PENDING/FAILED, verifies HMAC, and NEVER marks realGatewayVerified', async () => {
  const provider = new MockPaymentProvider('test_webhook_secret_123');
  assert.equal(provider.providerName, 'MOCK_RAZORPAY');
  assert.equal(provider.isMock, true);

  const link = await provider.createPaymentLink({
    merchantId: 'merch_1',
    dealId: 'deal_priya',
    customerName: 'Priya Sharma',
    customerPhone: '+919845022190',
    amountPaise: 2350000,
    description: '3-Seater Teak Sofa Balance',
  });
  assert.equal(link.isSimulated, true);
  assert.ok(link.paymentLinkId.startsWith('plink_mock_'));

  const payload = JSON.stringify({ dealId: 'deal_priya', amountPaise: 2350000 });
  for (const outcome of ['PAID', 'PENDING', 'FAILED'] as const) {
    const sim = provider.simulateTransaction(payload, `evt_${outcome}`, outcome, false);
    assert.equal(sim.outcome, outcome);
    assert.equal(sim.signatureValid, true);
    assert.equal(sim.isSimulated, true);
    assert.equal(sim.realGatewayVerified, false, 'Mock payment must NEVER be treated as real gateway verified');
  }

  const tampered = provider.simulateTransaction(payload, 'evt_tampered', 'PAID', true);
  assert.equal(tampered.signatureValid, false);
});

test('RazorpayPaymentProvider requires credentials and verifies HMAC-SHA256 signatures', () => {
  assert.throws(() => new RazorpayPaymentProvider('', '', ''), /requires RAZORPAY_KEY_ID/);
  const rzp = new RazorpayPaymentProvider('rzp_test_key', 'rzp_test_secret', 'whsec_live_123');
  const body = JSON.stringify({ event: 'payment_link.paid', amount: 2350000 });
  const validSig = rzp.signWebhookPayload(body);
  assert.equal(rzp.verifyWebhookSignature(body, validSig), true);
  assert.equal(rzp.verifyWebhookSignature(body, 'a'.repeat(64)), false);
});

test('Free NotificationProviders: WhatsAppClickToChat (wa.me), TelegramBot, Nodemailer Email, and Mock', async () => {
  // 1. Free WhatsApp Click-to-Chat (Zero Meta Business API required)
  const waLink = new WhatsAppClickToChatProvider();
  const waRes = await waLink.dispatch({
    recipientPhone: '9845022190',
    customerName: 'Priya Sharma',
    eventType: 'PAYMENT_REMINDER',
    messageBody: 'Namaste Priya ji, reminder for ₹23,500 balance.',
  });
  assert.equal(waRes.providerName, 'WHATSAPP_LINK');
  assert.equal(waRes.deliveryState, 'ACCEPTED_BY_PROVIDER');
  assert.equal(waRes.externallySent, false);
  assert.ok(waRes.actionUrl?.startsWith('https://wa.me/919845022190?text='));
  assert.equal(waLink.getRecordedMessages().length, 1);

  // 2. Free Telegram Bot API validation
  assert.throws(() => new TelegramNotificationProvider(''), /TELEGRAM_BOT_TOKEN/);
  const tg = new TelegramNotificationProvider('123456:TEST_TOKEN', '');
  const tgNoChat = await tg.dispatch({
    customerName: 'Priya',
    eventType: 'PAYMENT_REMINDER',
    messageBody: 'Hello',
  });
  assert.equal(tgNoChat.deliveryState, 'FAILED');

  // 3. Open-Source Nodemailer Email provider validation
  assert.throws(() => new EmailNotificationProvider({ fromAddress: 'invalid' }), /EMAIL_FROM/);
  const email = new EmailNotificationProvider({ fromAddress: 'billing@paybackvoice.in' });
  const emailRes = await email.dispatch({
    recipientEmail: 'priya@example.in',
    customerName: 'Priya Sharma',
    eventType: 'PAYMENT_RECEIPT',
    messageBody: 'Receipt attached.',
  });
  assert.equal(emailRes.providerName, 'EMAIL_SMTP');
  assert.equal(emailRes.deliveryState, 'ACCEPTED_BY_PROVIDER');

  // 4. Mock & Optional WhatsApp Cloud validation
  const mock = new MockNotificationProvider();
  const mockRes = await mock.dispatch({
    recipientPhone: '+91 98450 22190',
    customerName: 'Priya',
    eventType: 'PAYMENT_LINK',
    messageBody: 'Test',
  });
  assert.equal(mockRes.deliveryState, 'ACCEPTED_BY_PROVIDER');
  assert.throws(() => new WhatsAppNotificationProvider('', ''), /WHATSAPP_ACCESS_TOKEN/);
});

test('WhatsAppNotificationProvider normalizes Indian phones, sends text with preview_url, or sends template payload', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; body: Record<string, any> }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = JSON.parse(String(init?.body || '{}'));
    captured.push({ url, body });

    if (body.to === '910000000000') {
      return new Response('{"error":{"message":"Test recipient missing"}}', { status: 400 });
    }
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.test123' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // Default text mode with preview_url + 10-digit 91 normalization
    const textProvider = new WhatsAppNotificationProvider('token_1', '1492785877256173', {
      apiVersion: 'v25.0',
    });
    const textRes = await textProvider.dispatch({
      recipientPhone: '8431466015',
      customerName: 'Ramesh Traders',
      eventType: 'PAYMENT_LINK',
      messageBody: 'Namaste Ramesh, pay ₹5,000 here: https://rzp.io/i/abc123',
      paymentLinkUrl: 'https://rzp.io/i/abc123',
      amountText: '₹5,000',
    });
    assert.equal(textRes.deliveryState, 'ACCEPTED_BY_PROVIDER');
    assert.equal(textRes.externallySent, true);
    assert.equal(textRes.providerMessageId, 'wamid.test123');
    assert.equal(captured[0].url, 'https://graph.facebook.com/v25.0/1492785877256173/messages');
    assert.equal(captured[0].body.to, '918431466015');
    assert.equal(captured[0].body.type, 'text');
    assert.equal(captured[0].body.text.preview_url, true);

    // Template mode for business-initiated messages outside 24h window
    const tplProvider = new WhatsAppNotificationProvider('token_1', '1492785877256173', {
      apiVersion: 'v25.0',
      templateName: 'jaspers_market_order_confirmation_v1',
      templateLanguage: 'en_US',
    });
    const tplRes = await tplProvider.dispatch({
      recipientPhone: '+91 84314 66015',
      customerName: 'Ramesh Traders',
      eventType: 'PAYMENT_LINK',
      messageBody: 'Pay here: https://rzp.io/i/abc123',
      paymentLinkUrl: 'https://rzp.io/i/abc123',
      amountText: '₹5,000',
    });
    assert.equal(tplRes.deliveryState, 'ACCEPTED_BY_PROVIDER');
    assert.equal(captured[1].body.to, '918431466015');
    assert.equal(captured[1].body.type, 'template');
    assert.equal(captured[1].body.template.name, 'jaspers_market_order_confirmation_v1');
    assert.equal(captured[1].body.template.components[0].parameters[2].text, 'https://rzp.io/i/abc123');

    // Error handling includes fallback wa.me actionUrl
    const failRes = await textProvider.dispatch({
      recipientPhone: '910000000000',
      customerName: 'Fail User',
      eventType: 'PAYMENT_LINK',
      messageBody: 'Pay here: https://rzp.io/i/abc123',
    });
    assert.equal(failRes.deliveryState, 'FAILED');
    assert.equal(failRes.externallySent, false);
    assert.ok(failRes.actionUrl?.startsWith('https://wa.me/910000000000?text='));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AIProviders: GeminiAIProvider and OllamaAIProvider instantiate cleanly', async () => {
  const geminiReg = createProviderRegistry({ AI_PROVIDER: 'gemini' });
  assert.ok(geminiReg.ai instanceof GeminiAIProvider);

  const ollamaReg = createProviderRegistry({
    AI_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: 'http://localhost:11434',
    OLLAMA_MODEL: 'llama3.2',
  });
  assert.ok(ollamaReg.ai instanceof OllamaAIProvider);
  await assert.rejects(
    () => ollamaReg.ai.transcribeAudio('AAAA', 'audio/webm', 'English'),
    /OllamaAIProvider handles local text extraction only/,
  );
});

test('StorageProviders: GoogleCloudStorageProvider (ADC SDK) validates bucket & prefix; LocalStorageProvider saves safely', async () => {
  assert.throws(() => new GoogleCloudStorageProvider(''), /GCS_BUCKET_NAME/);
  const gcs = new GoogleCloudStorageProvider('payback-voice-audio-bucket', {
    projectId: 'payback-gcp-demo',
  });
  assert.equal(gcs.providerName, 'GCS');
  await assert.rejects(() => gcs.readVoiceRecording('../../etc/passwd'), /Invalid GCS object key/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'payback-voice-storage-'));
  try {
    const local = new LocalStorageProvider(tmpDir);
    const sampleBytes = Buffer.from('WEBM_MOCK_VOICE_RECORDING_BYTES_2026', 'utf-8');
    const saved = await local.saveVoiceRecording({
      merchantId: 'merch_abc',
      jobId: 'vjob_123',
      mimeType: 'audio/webm;codecs=opus',
      data: sampleBytes,
    });
    assert.equal(saved.provider, 'LOCAL_FS');
    assert.deepEqual(await local.readVoiceRecording(saved.objectKey), sampleBytes);
    await assert.rejects(() => local.readVoiceRecording('../../etc/passwd'), /path traversal blocked/);
    await local.deleteVoiceRecording(saved.objectKey);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
