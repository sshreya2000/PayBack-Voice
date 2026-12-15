/**
 * Returns today's YYYY-MM-DD date string in the configured IANA timezone.
 */
export function getTodayIsoInTimezone(timezone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  }
}
