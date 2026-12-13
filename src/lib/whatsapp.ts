import { formatINR } from './money';
import type { Deal, NotificationLog, PaymentRecord } from '../types/domain';

export function buildWhatsAppShareUrl(phone: string, text: string): string | null {
  const digits = phone.replace(/[^\d]/g, '');
  if (digits.length < 10) return null;
  const e164 = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${e164}?text=${encodeURIComponent(text.slice(0, 1200))}`;
}

export function buildPaymentLinkMessage(params: {
  customerName: string;
  amountPaise: number;
  productName?: string;
  paymentLinkUrl: string;
}): string {
  const productSuffix = params.productName ? ` (${params.productName})` : '';
  return `Namaste ${params.customerName}, here is your UPI payment link for ${formatINR(params.amountPaise)}${productSuffix}: ${params.paymentLinkUrl}`;
}

export function resolveNotificationDisplay(
  notification: NotificationLog,
  payments: PaymentRecord[],
  deals: Deal[],
): {
  messageBody: string;
  paymentLinkUrl?: string;
  amountText?: string;
} {
  const urlMatch = notification.messageBody.match(/https?:\/\/\S+/i);
  if (urlMatch) {
    return {
      messageBody: notification.messageBody,
      paymentLinkUrl: urlMatch[0].replace(/[),.]+$/, ''),
    };
  }

  if (notification.eventType === 'PAYMENT_LINK') {
    const plinkMatch = notification.messageBody.match(/\b(plink_[A-Za-z0-9]+|upip_[A-Za-z0-9]+|mock_plink_[A-Za-z0-9]+)\b/);
    const linkedPayment =
      (plinkMatch && payments.find((p) => p.paymentLinkId === plinkMatch[1])) ||
      payments.find((p) => p.dealId === notification.dealId && Boolean(p.paymentLinkUrl));
    const linkedDeal = deals.find((d) => d.id === notification.dealId);

    if (linkedPayment?.paymentLinkUrl) {
      return {
        messageBody: buildPaymentLinkMessage({
          customerName: notification.customerName,
          amountPaise: linkedPayment.amountPaise,
          productName: linkedDeal?.productName,
          paymentLinkUrl: linkedPayment.paymentLinkUrl,
        }),
        paymentLinkUrl: linkedPayment.paymentLinkUrl,
        amountText: formatINR(linkedPayment.amountPaise),
      };
    }
  }

  return { messageBody: notification.messageBody };
}
