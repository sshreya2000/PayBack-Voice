import type { User } from 'firebase/auth';
import type { MerchantProfile } from '../types/domain';

const GENERIC_OUTLET_NAMES = new Set([
  '',
  'payback voice store',
  'merchant store',
  'our store',
  'store',
  'my store',
]);

function formatEmailLocalPart(email?: string | null): string {
  if (!email) return '';
  const local = email.split('@')[0]?.trim() || '';
  if (!local) return '';
  const cleaned = local
    .replace(/[._-]+/g, ' ')
    .replace(/\d+$/g, '')
    .trim();
  const base = cleaned || local.replace(/[._-]+/g, ' ').trim();
  return base
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Derives a human-friendly user display name strictly from Firebase login details.
 */
export function deriveUserDisplayName(user: Pick<User, 'displayName' | 'email'> | null | undefined): string {
  const display = user?.displayName?.trim();
  if (display) return display.slice(0, 100);
  const fromEmail = formatEmailLocalPart(user?.email);
  if (fromEmail) return fromEmail.slice(0, 100);
  return 'Merchant';
}

/**
 * Derives a default outlet / store name from the authenticated user's login details.
 */
export function deriveOutletNameFromUser(user: Pick<User, 'displayName' | 'email'> | null | undefined): string {
  const baseName = deriveUserDisplayName(user);
  if (/\b(store|outlet|shop|traders|enterprises|furnitures|electronics|mart|emporium)\b/i.test(baseName)) {
    return baseName.slice(0, 120);
  }
  return `${baseName}'s Outlet`.slice(0, 120);
}

export function isGenericOutletName(name?: string | null): boolean {
  const normalized = (name || '').trim().toLowerCase();
  return GENERIC_OUTLET_NAMES.has(normalized);
}

/**
 * Resolves the active outlet display name, falling back to login-derived details
 * instead of any hardcoded store string.
 */
export function resolveOutletName(
  merchant: Pick<MerchantProfile, 'storeName'> | null | undefined,
  user: Pick<User, 'displayName' | 'email'> | null | undefined,
): string {
  const storeName = merchant?.storeName?.trim();
  if (storeName && !isGenericOutletName(storeName)) {
    return storeName;
  }
  return deriveOutletNameFromUser(user);
}

const CUSTOM_OUTLET_STORAGE_PREFIX = 'payback_custom_outlet_v1_';
const LAST_SYNCED_LOGIN_PREFIX = 'payback_synced_login_v1_';

export function hasCustomOutletOverride(uid: string): boolean {
  try {
    return window.localStorage.getItem(`${CUSTOM_OUTLET_STORAGE_PREFIX}${uid}`) === 'true';
  } catch {
    return false;
  }
}

export function setCustomOutletOverride(uid: string, custom: boolean): void {
  try {
    if (custom) {
      window.localStorage.setItem(`${CUSTOM_OUTLET_STORAGE_PREFIX}${uid}`, 'true');
    } else {
      window.localStorage.removeItem(`${CUSTOM_OUTLET_STORAGE_PREFIX}${uid}`);
    }
  } catch {
    // Ignore storage quota / SSR restrictions
  }
}

export function getLastSyncedLoginSignature(uid: string): string {
  try {
    return window.localStorage.getItem(`${LAST_SYNCED_LOGIN_PREFIX}${uid}`) || '';
  } catch {
    return '';
  }
}

export function setLastSyncedLoginSignature(uid: string, sig: string): void {
  try {
    window.localStorage.setItem(`${LAST_SYNCED_LOGIN_PREFIX}${uid}`, sig);
  } catch {
    // Ignore storage errors
  }
}

