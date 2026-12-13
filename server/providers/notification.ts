import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

export interface NotificationDispatchRequest {
  recipientPhone?: string;
  recipientEmail?: string;
  telegramChatId?: string;
  customerName: string;
  eventType:
    | 'PAYMENT_LINK'
    | 'PAYMENT_REMINDER'
    | 'DEAL_CONFIRMATION'
    | 'PAYMENT_RECEIPT'
    | 'REMINDER_CANCELLED';
  subject?: string;
  messageBody: string;
  /** Optional explicit payment link URL to feature in WhatsApp Cloud API messages/templates */
  paymentLinkUrl?: string;
  /** Optional formatted amount string (e.g. "₹5,000") for WhatsApp template parameters */
  amountText?: string;
}

export function normalizeWhatsAppPhone(phone?: string): string {
  const digits = (phone || '').replace(/[^\d]/g, '');
  if (digits.length < 10) return '';
  return digits.length === 10 ? `91${digits}` : digits;
}

function buildWhatsAppClickToChatUrl(e164Digits: string, messageBody: string): string {
  return `https://wa.me/${e164Digits}?text=${encodeURIComponent(messageBody.slice(0, 1200))}`;
}

function extractUrlFromMessage(messageBody: string, explicitUrl?: string): string {
  if (explicitUrl?.trim()) return explicitUrl.trim();
  const match = messageBody.match(/https?:\/\/\S+/i);
  return match ? match[0].replace(/[),.]+$/, '') : '';
}

export interface NotificationDispatchResult {
  providerName: 'MOCK' | 'WHATSAPP_LINK' | 'TELEGRAM_BOT' | 'EMAIL_SMTP' | 'WHATSAPP_CLOUD';
  providerMode: 'MOCK' | 'LIVE';
  channel: 'WHATSAPP_MOCK' | 'WHATSAPP_CLOUD';
  deliveryState: 'ACCEPTED_BY_PROVIDER' | 'FAILED';
  providerMessageId: string;
  externallySent: boolean;
  /** Optional one-tap free WhatsApp wa.me click-to-chat URL */
  actionUrl?: string;
  note: string;
}

export interface NotificationProvider {
  readonly providerName: 'MOCK' | 'WHATSAPP_LINK' | 'TELEGRAM_BOT' | 'EMAIL_SMTP' | 'WHATSAPP_CLOUD';
  dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult>;
}

export class MockNotificationProvider implements NotificationProvider {
  readonly providerName = 'MOCK' as const;
  private readonly recordedMessages: Array<NotificationDispatchRequest & { recordedAt: string; id: string }> = [];

  async dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult> {
    const target = (req.recipientPhone || req.recipientEmail || '').trim();
    if (target.length < 5) {
      return {
        providerName: 'MOCK',
        providerMode: 'MOCK',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: 'Recipient contact (phone or email) is missing or invalid.',
      };
    }

    const id = `wamid_mock_${crypto.randomBytes(6).toString('hex')}`;
    this.recordedMessages.push({
      ...req,
      id,
      recordedAt: new Date().toISOString(),
    });
    if (this.recordedMessages.length > 200) {
      this.recordedMessages.shift();
    }

    return {
      providerName: 'MOCK',
      providerMode: 'MOCK',
      channel: 'WHATSAPP_MOCK',
      deliveryState: 'ACCEPTED_BY_PROVIDER',
      providerMessageId: id,
      externallySent: false,
      note: 'Recorded locally by MockNotificationProvider (no external message sent).',
    };
  }

  getRecordedMessages() {
    return [...this.recordedMessages];
  }
}

/**
 * 100% Free WhatsApp Click-to-Chat Provider (NOTIFICATION_PROVIDER=whatsapp-link).
 * Generates official https://wa.me/<phone>?text=<message> links with ZERO Meta WhatsApp Business
 * API account or per-message cost, and records every message in the outbox.
 */
export class WhatsAppClickToChatProvider implements NotificationProvider {
  readonly providerName = 'WHATSAPP_LINK' as const;
  private readonly recordedMessages: Array<
    NotificationDispatchRequest & { recordedAt: string; id: string; actionUrl: string }
  > = [];

  async dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult> {
    const e164Digits = normalizeWhatsAppPhone(req.recipientPhone);
    if (!e164Digits) {
      return {
        providerName: 'WHATSAPP_LINK',
        providerMode: 'MOCK',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: 'Valid 10+ digit phone number is required to generate a WhatsApp wa.me link.',
      };
    }

    const actionUrl = buildWhatsAppClickToChatUrl(e164Digits, req.messageBody);
    const id = `walink_${crypto.randomBytes(6).toString('hex')}`;

    this.recordedMessages.push({
      ...req,
      id,
      actionUrl,
      recordedAt: new Date().toISOString(),
    });
    if (this.recordedMessages.length > 200) {
      this.recordedMessages.shift();
    }

    return {
      providerName: 'WHATSAPP_LINK',
      providerMode: 'MOCK',
      channel: 'WHATSAPP_MOCK',
      deliveryState: 'ACCEPTED_BY_PROVIDER',
      providerMessageId: id,
      externallySent: false,
      actionUrl,
      note: 'Generated free WhatsApp Click-to-Chat (wa.me) link — zero Meta Business account required.',
    };
  }

  getRecordedMessages() {
    return [...this.recordedMessages];
  }
}

/**
 * 100% Free Telegram Bot API Provider (NOTIFICATION_PROVIDER=telegram).
 * Create a free bot via @BotFather with zero credit card or business verification.
 */
export class TelegramNotificationProvider implements NotificationProvider {
  readonly providerName = 'TELEGRAM_BOT' as const;
  private readonly botToken: string;
  private readonly defaultChatId: string;

  constructor(botToken: string, defaultChatId = '') {
    if (!botToken.trim()) {
      throw new Error('TelegramNotificationProvider requires TELEGRAM_BOT_TOKEN.');
    }
    this.botToken = botToken.trim();
    this.defaultChatId = defaultChatId.trim();
  }

  async dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult> {
    const chatId = (req.telegramChatId || this.defaultChatId).trim();
    if (!chatId) {
      return {
        providerName: 'TELEGRAM_BOT',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: 'Telegram chat ID is required (set TELEGRAM_DEFAULT_CHAT_ID or pass telegramChatId).',
      };
    }

    const response = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(this.botToken)}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: `[PayBack Voice · ${req.eventType}]\nCustomer: ${req.customerName}\n\n${req.messageBody.slice(0, 1200)}`,
        }),
      },
    );

    if (!response.ok) {
      const errText = await response.text();
      return {
        providerName: 'TELEGRAM_BOT',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: `Telegram Bot API error (${response.status}): ${errText.slice(0, 180)}`,
      };
    }

    const data = (await response.json()) as { result?: { message_id?: number } };
    const messageId = `tg_${data.result?.message_id ?? crypto.randomBytes(4).toString('hex')}`;

    return {
      providerName: 'TELEGRAM_BOT',
      providerMode: 'LIVE',
      channel: 'WHATSAPP_MOCK',
      deliveryState: 'ACCEPTED_BY_PROVIDER',
      providerMessageId: messageId,
      externallySent: true,
      note: 'Delivered via free Telegram Bot API.',
    };
  }
}

/**
 * Open-Source SMTP Email Provider using Nodemailer (NOTIFICATION_PROVIDER=email).
 * Works with free Gmail SMTP (smtp.gmail.com + App Password), Brevo free tier,
 * or open-source Mailpit (localhost:1025 in docker-compose.yml).
 */
export class EmailNotificationProvider implements NotificationProvider {
  readonly providerName = 'EMAIL_SMTP' as const;
  private readonly fromAddress: string;
  private readonly smtpHost: string;
  private readonly smtpPort: number;
  private readonly smtpUser: string;
  private readonly smtpPass: string;
  private readonly smtpSecure: boolean;
  private readonly webhookUrl: string;

  constructor(options: {
    fromAddress: string;
    smtpHost?: string;
    smtpPort?: number;
    smtpUser?: string;
    smtpPass?: string;
    smtpSecure?: boolean;
    webhookUrl?: string;
  }) {
    if (!options.fromAddress.trim() || !options.fromAddress.includes('@')) {
      throw new Error('EmailNotificationProvider requires a valid EMAIL_FROM address.');
    }
    this.fromAddress = options.fromAddress.trim();
    this.smtpHost = (options.smtpHost || '').trim();
    this.smtpPort = Number(options.smtpPort || 587);
    this.smtpUser = (options.smtpUser || '').trim();
    this.smtpPass = (options.smtpPass || '').trim();
    this.smtpSecure = Boolean(options.smtpSecure ?? this.smtpPort === 465);
    this.webhookUrl = (options.webhookUrl || '').trim();
  }

  async dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult> {
    const recipient = (req.recipientEmail || '').trim();
    if (!recipient || !recipient.includes('@')) {
      return {
        providerName: 'EMAIL_SMTP',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: 'Valid recipient email address is required for EmailNotificationProvider.',
      };
    }

    const subject = req.subject || `PayBack Voice · ${req.eventType.replace(/_/g, ' ')}`;

    if (this.smtpHost) {
      const transporter = nodemailer.createTransport({
        host: this.smtpHost,
        port: this.smtpPort,
        secure: this.smtpSecure,
        auth: this.smtpUser ? { user: this.smtpUser, pass: this.smtpPass } : undefined,
      });

      const info = await transporter.sendMail({
        from: this.fromAddress,
        to: recipient,
        subject,
        text: req.messageBody.slice(0, 2000),
      });

      return {
        providerName: 'EMAIL_SMTP',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'ACCEPTED_BY_PROVIDER',
        providerMessageId: info.messageId || `smtp_${crypto.randomBytes(6).toString('hex')}`,
        externallySent: true,
        note: `Sent via open-source SMTP (${this.smtpHost}:${this.smtpPort}).`,
      };
    }

    if (this.webhookUrl) {
      const parsedUrl = new URL(this.webhookUrl);
      if (parsedUrl.protocol !== 'https:') {
        throw new Error('EMAIL_WEBHOOK_URL must use https.');
      }
      const response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: this.fromAddress,
          to: recipient,
          subject,
          text: req.messageBody,
        }),
      });
      if (!response.ok) {
        return {
          providerName: 'EMAIL_SMTP',
          providerMode: 'LIVE',
          channel: 'WHATSAPP_MOCK',
          deliveryState: 'FAILED',
          providerMessageId: '',
          externallySent: false,
          note: `Email gateway returned HTTP ${response.status}.`,
        };
      }
      return {
        providerName: 'EMAIL_SMTP',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_MOCK',
        deliveryState: 'ACCEPTED_BY_PROVIDER',
        providerMessageId: `email_${crypto.randomBytes(6).toString('hex')}`,
        externallySent: true,
        note: `Accepted by HTTPS email webhook from ${this.fromAddress}.`,
      };
    }

    return {
      providerName: 'EMAIL_SMTP',
      providerMode: 'MOCK',
      channel: 'WHATSAPP_MOCK',
      deliveryState: 'ACCEPTED_BY_PROVIDER',
      providerMessageId: `email_queued_${crypto.randomBytes(6).toString('hex')}`,
      externallySent: false,
      note: `Email queued from ${this.fromAddress} to ${recipient} (no SMTP_HOST configured).`,
    };
  }
}

export interface WhatsAppCloudOptions {
  apiVersion?: string;
  templateName?: string;
  templateLanguage?: string;
}

export class WhatsAppNotificationProvider implements NotificationProvider {
  readonly providerName = 'WHATSAPP_CLOUD' as const;
  private readonly accessToken: string;
  private readonly phoneNumberId: string;
  private readonly apiVersion: string;
  private readonly templateName: string;
  private readonly templateLanguage: string;

  constructor(accessToken: string, phoneNumberId: string, options?: WhatsAppCloudOptions) {
    if (!accessToken.trim() || !phoneNumberId.trim()) {
      throw new Error(
        'WhatsAppNotificationProvider requires WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID.',
      );
    }
    this.accessToken = accessToken.trim();
    this.phoneNumberId = phoneNumberId.trim();
    const rawVersion = (options?.apiVersion || 'v22.0').trim();
    this.apiVersion = /^v\d+\.\d+$/.test(rawVersion) ? rawVersion : 'v22.0';
    this.templateName = (options?.templateName || '').trim();
    this.templateLanguage = (options?.templateLanguage || 'en_US').trim() || 'en_US';
  }

  private buildPayload(normalizedPhone: string, req: NotificationDispatchRequest): Record<string, unknown> {
    if (!this.templateName) {
      return {
        messaging_product: 'whatsapp',
        to: normalizedPhone,
        type: 'text',
        text: {
          preview_url: true,
          body: req.messageBody.slice(0, 1200),
        },
      };
    }

    const linkOrMessage = extractUrlFromMessage(req.messageBody, req.paymentLinkUrl) || req.messageBody.slice(0, 500);
    const templateObj: Record<string, unknown> = {
      name: this.templateName,
      language: { code: this.templateLanguage },
    };

    if (this.templateName !== 'hello_world') {
      templateObj.components = [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: (req.customerName || 'Customer').slice(0, 120) },
            { type: 'text', text: (req.amountText || req.eventType.replace(/_/g, ' ')).slice(0, 120) },
            { type: 'text', text: linkOrMessage.slice(0, 500) },
          ],
        },
      ];
    }

    return {
      messaging_product: 'whatsapp',
      to: normalizedPhone,
      type: 'template',
      template: templateObj,
    };
  }

  async dispatch(req: NotificationDispatchRequest): Promise<NotificationDispatchResult> {
    const normalizedPhone = normalizeWhatsAppPhone(req.recipientPhone);
    if (!normalizedPhone) {
      return {
        providerName: 'WHATSAPP_CLOUD',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_CLOUD',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        note: 'Valid 10+ digit E.164 recipient phone number required for WhatsApp Cloud API.',
      };
    }

    const fallbackActionUrl = buildWhatsAppClickToChatUrl(normalizedPhone, req.messageBody);
    const endpoint = `https://graph.facebook.com/${this.apiVersion}/${encodeURIComponent(this.phoneNumberId)}/messages`;

    let response: globalThis.Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(this.buildPayload(normalizedPhone, req)),
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        providerName: 'WHATSAPP_CLOUD',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_CLOUD',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        actionUrl: fallbackActionUrl,
        note: `WhatsApp Cloud API network error: ${errMsg.slice(0, 180)}`,
      };
    }

    if (!response.ok) {
      const errText = await response.text();
      const isExpiredAuth = response.status === 401 || errText.includes('"code":190') || errText.includes('OAuthException');
      return {
        providerName: 'WHATSAPP_CLOUD',
        providerMode: 'LIVE',
        channel: 'WHATSAPP_CLOUD',
        deliveryState: 'FAILED',
        providerMessageId: '',
        externallySent: false,
        actionUrl: fallbackActionUrl,
        note: isExpiredAuth
          ? 'Meta WhatsApp access token expired or invalid (401 OAuthException). Generate a new token in Meta App Dashboard → WhatsApp → API Setup and update WHATSAPP_ACCESS_TOKEN.'
          : `WhatsApp Cloud API error (${response.status}): ${errText.slice(0, 200)}`,
      };
    }

    const data = (await response.json()) as { messages?: Array<{ id?: string }> };
    const messageId = data.messages?.[0]?.id || `wamid_${crypto.randomBytes(6).toString('hex')}`;

    return {
      providerName: 'WHATSAPP_CLOUD',
      providerMode: 'LIVE',
      channel: 'WHATSAPP_CLOUD',
      deliveryState: 'ACCEPTED_BY_PROVIDER',
      providerMessageId: messageId,
      externallySent: true,
      note: this.templateName
        ? `Sent via Meta WhatsApp Cloud API template "${this.templateName}".`
        : 'Sent via Meta WhatsApp Business Cloud API.',
    };
  }
}
