/**
 * Exact integer-paise financial arithmetic helpers.
 * All monetary amounts in PayBack Voice are stored as exact integer paise
 * (1 INR = 100 paise) — never floating-point arithmetic.
 */

export function rupeesToPaise(rupees: number | string | null | undefined): number {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const cleaned = String(rupees).replace(/,/g, '').replace(/₹/g, '').trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 100);
  }
  const negative = cleaned.startsWith('-');
  if (negative) return 0;
  const [wholePart, fracPart = ''] = cleaned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const whole = Number.parseInt(wholePart || '0', 10);
  const frac = Number.parseInt(paddedFrac, 10);
  return whole * 100 + frac;
}

export function paiseToRupeesString(paise: number): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(paise) ? paise : 0));
  const whole = Math.floor(safe / 100);
  const frac = safe % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0')}`;
}

export function formatINR(paise: number, showDecimals = false): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(paise) ? paise : 0));
  const whole = Math.floor(safe / 100);
  const frac = safe % 100;
  const formattedWhole = whole.toLocaleString('en-IN');
  if (!showDecimals && frac === 0) {
    return `₹${formattedWhole}`;
  }
  return `₹${formattedWhole}.${String(frac).padStart(2, '0')}`;
}

export function calculateOutstandingPaise(agreedPaise: number, verifiedPaidPaise: number): number {
  const agreed = Math.max(0, Math.trunc(agreedPaise));
  const paid = Math.max(0, Math.trunc(verifiedPaidPaise));
  return Math.max(0, agreed - paid);
}

export function formatTimestamp(ts: unknown, timezone = 'Asia/Kolkata'): string {
  if (!ts) return '—';
  let date: Date | null = null;
  if (typeof ts === 'string') {
    const parsed = new Date(ts);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  } else if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    date = (ts as { toDate: () => Date }).toDate();
  } else if (ts instanceof Date) {
    date = ts;
  }
  if (!date) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('en-IN');
  }
}

export function formatDateShort(dateStr: string | null | undefined): string {
  if (!dateStr) return 'Not set';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

export function generateId(prefix: string): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `${prefix}_${Date.now().toString(36)}_${suffix}`;
}
