import crypto from 'node:crypto';

export type SimulatedOutcome = 'PAID' | 'PENDING' | 'FAILED';

export interface CreatePaymentLinkRequest {
  merchantId: string;
  merchantName?: string;
  dealId: string;
  customerName: string;
  customerPhone: string;
  amountPaise: number;
  description: string;
}

export interface CreatePaymentLinkResponse {
  provider: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
  paymentLinkId: string;
  paymentLinkUrl: string;
  upiDeepLink?: string;
  expiresAt: string;
  isSimulated: boolean;
  modeLabel: string;
}

export interface SimulateTransactionResult {
  provider: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
  outcome: SimulatedOutcome;
  isSimulated: boolean;
  /** Always false for mock transactions — never treat a mock payment as a real verified payment */
  realGatewayVerified: boolean;
  signatureValid: boolean;
  providerEventId: string;
  webhookSignature: string;
  settledAt: string;
  note: string;
}

export interface PaymentProvider {
  readonly providerName: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
  readonly isMock: boolean;
  createPaymentLink(req: CreatePaymentLinkRequest): Promise<CreatePaymentLinkResponse>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean;
  signWebhookPayload(rawBody: string): string;
  simulateTransaction?(
    rawBody: string,
    providerEventId: string,
    outcome: SimulatedOutcome,
    tamperSignature?: boolean,
  ): SimulateTransactionResult;
}

const EPHEMERAL_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');

function getWebhookSecret(env: Record<string, string | undefined> = process.env): string {
  return env.RAZORPAY_WEBHOOK_SECRET?.trim() || EPHEMERAL_WEBHOOK_SECRET;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly providerName = 'MOCK_RAZORPAY' as const;
  readonly isMock = true;
  private readonly secret: string;

  constructor(secret?: string) {
    this.secret = secret?.trim() || getWebhookSecret();
  }

  async createPaymentLink(req: CreatePaymentLinkRequest): Promise<CreatePaymentLinkResponse> {
    if (!Number.isInteger(req.amountPaise) || req.amountPaise <= 0) {
      throw new Error('Payment link amount must be a positive integer in paise.');
    }
    const token = crypto.randomBytes(6).toString('hex');
    const paymentLinkId = `plink_mock_${token}`;
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || 'https://payback-voice.local';
    return {
      provider: 'MOCK_RAZORPAY',
      paymentLinkId,
      paymentLinkUrl: `${baseUrl}/pay/mock/${paymentLinkId}?deal=${encodeURIComponent(req.dealId)}`,
      expiresAt,
      isSimulated: true,
      modeLabel: 'Mock Sandbox Provider (Simulated Only)',
    };
  }

  signWebhookPayload(rawBody: string): string {
    return crypto.createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    if (!signatureHeader || signatureHeader.length !== 64) return false;
    const expected = this.signWebhookPayload(rawBody);
    try {
      return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signatureHeader, 'hex'));
    } catch {
      return false;
    }
  }

  simulateTransaction(
    rawBody: string,
    providerEventId: string,
    outcome: SimulatedOutcome,
    tamperSignature = false,
  ): SimulateTransactionResult {
    const validSig = this.signWebhookPayload(rawBody);
    const submittedSig = tamperSignature ? '0'.repeat(64) : validSig;
    const signatureValid = this.verifyWebhookSignature(rawBody, submittedSig);
    const nowIso = new Date().toISOString();

    const noteByOutcome: Record<SimulatedOutcome, string> = {
      PAID: 'Mock sandbox simulated SUCCESS. Not a real bank/gateway settlement.',
      PENDING: 'Mock sandbox simulated PENDING transaction awaiting customer UPI authorization.',
      FAILED: 'Mock sandbox simulated FAILED transaction (e.g. UPI declined / timeout).',
    };

    return {
      provider: 'MOCK_RAZORPAY',
      outcome,
      isSimulated: true,
      realGatewayVerified: false, // STRICT INVARIANT: Mock payments are NEVER treated as real verified payments
      signatureValid,
      providerEventId,
      webhookSignature: submittedSig,
      settledAt: outcome === 'PAID' ? nowIso : '',
      note: signatureValid ? noteByOutcome[outcome] : 'Invalid webhook HMAC-SHA256 signature.',
    };
  }
}

/**
 * 100% Free Open-Standard NPCI UPI Direct Payment Provider (PAYMENT_PROVIDER=upi-direct).
 * Generates genuine UPI deep-links (`upi://pay?...`) compatible with Google Pay, PhonePe, Paytm, and BHIM
 * with ₹0 transaction fees and no Razorpay/third-party gateway account required.
 */
export class UpiDirectPaymentProvider implements PaymentProvider {
  readonly providerName = 'UPI_DIRECT' as const;
  readonly isMock = false;
  private readonly merchantVpa: string;
  private readonly merchantName: string;
  private readonly secret: string;

  constructor(merchantVpa: string, merchantName = 'PayBack Voice', secret?: string) {
    if (!merchantVpa.trim() || !/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/.test(merchantVpa.trim())) {
      throw new Error('UpiDirectPaymentProvider requires a valid MERCHANT_UPI_ID (e.g. store@okaxis).');
    }
    this.merchantVpa = merchantVpa.trim();
    this.merchantName = merchantName.trim().slice(0, 80) || 'PayBack Voice';
    this.secret = secret?.trim() || getWebhookSecret();
  }

  async createPaymentLink(req: CreatePaymentLinkRequest): Promise<CreatePaymentLinkResponse> {
    if (!Number.isInteger(req.amountPaise) || req.amountPaise <= 0) {
      throw new Error('Payment link amount must be a positive integer in paise.');
    }
    const token = crypto.randomBytes(6).toString('hex');
    const paymentLinkId = `upi_${token}`;
    const amountRupees = (req.amountPaise / 100).toFixed(2);
    const params = new URLSearchParams({
      pa: this.merchantVpa,
      pn: (req.merchantName || this.merchantName).trim().slice(0, 80),
      am: amountRupees,
      cu: 'INR',
      tn: req.description.slice(0, 60),
      tr: paymentLinkId,
    });
    const upiDeepLink = `upi://pay?${params.toString()}`;
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

    return {
      provider: 'UPI_DIRECT',
      paymentLinkId,
      paymentLinkUrl: upiDeepLink,
      upiDeepLink,
      expiresAt,
      isSimulated: false,
      modeLabel: `Free NPCI UPI Direct (${this.merchantVpa})`,
    };
  }

  signWebhookPayload(rawBody: string): string {
    return crypto.createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    if (!signatureHeader || signatureHeader.length !== 64) return false;
    const expected = this.signWebhookPayload(rawBody);
    try {
      return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signatureHeader, 'hex'));
    } catch {
      return false;
    }
  }
}

export class RazorpayPaymentProvider implements PaymentProvider {
  readonly providerName = 'RAZORPAY_TEST' as const;
  readonly isMock = false;
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;

  constructor(keyId: string, keySecret: string, webhookSecret: string) {
    if (!keyId.trim() || !keySecret.trim() || !webhookSecret.trim()) {
      throw new Error(
        'RazorpayPaymentProvider requires RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET.',
      );
    }
    this.keyId = keyId.trim();
    this.keySecret = keySecret.trim();
    this.webhookSecret = webhookSecret.trim();
  }

  async createPaymentLink(req: CreatePaymentLinkRequest): Promise<CreatePaymentLinkResponse> {
    if (!Number.isInteger(req.amountPaise) || req.amountPaise <= 0) {
      throw new Error('Payment link amount must be a positive integer in paise.');
    }
    const authHeader = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const expireBy = Math.floor(Date.now() / 1000) + 72 * 3600;
    const response = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: req.amountPaise,
        currency: 'INR',
        description: req.description.slice(0, 200),
        customer: {
          name: req.customerName,
          contact: req.customerPhone || undefined,
        },
        expire_by: expireBy,
        reference_id: req.dealId.slice(0, 40),
        notes: {
          merchantId: req.merchantId,
          dealId: req.dealId,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Razorpay API error (${response.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await response.json()) as { id: string; short_url: string; expire_by?: number };
    return {
      provider: 'RAZORPAY_TEST',
      paymentLinkId: data.id,
      paymentLinkUrl: data.short_url,
      expiresAt: new Date((data.expire_by ?? expireBy) * 1000).toISOString(),
      isSimulated: false,
      modeLabel: 'Razorpay Sandbox / Live API',
    };
  }

  signWebhookPayload(rawBody: string): string {
    return crypto.createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    if (!signatureHeader || signatureHeader.length !== 64) return false;
    const expected = this.signWebhookPayload(rawBody);
    try {
      return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signatureHeader, 'hex'));
    } catch {
      return false;
    }
  }
}
