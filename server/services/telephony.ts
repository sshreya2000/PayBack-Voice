import crypto from 'node:crypto';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export function loadTwilioConfig(
  env: Record<string, string | undefined> = process.env,
): TwilioConfig {
  return {
    accountSid: (env.TWILIO_ACCOUNT_SID || '').trim(),
    authToken: (env.TWILIO_AUTH_TOKEN || '').trim(),
    fromNumber: (env.TWILIO_FROM_NUMBER || '').trim(),
  };
}

export function isTwilioConfigured(cfg: TwilioConfig): boolean {
  return Boolean(cfg.accountSid && cfg.authToken && cfg.fromNumber);
}

/**
 * Verifies X-Twilio-Signature (HMAC-SHA1 base64 over URL + sorted POST parameters).
 */
export function verifyTwilioSignature(
  authToken: string,
  requestUrl: string,
  params: Record<string, unknown>,
  signatureHeader: string,
): boolean {
  if (!authToken || !signatureHeader) return false;
  const sortedKeys = Object.keys(params).sort();
  let data = requestUrl;
  for (const key of sortedKeys) {
    data += key + String(params[key] ?? '');
  }
  const expected = crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildNegotiationTwiml(params: {
  sayText: string;
  gatherActionUrl: string;
  language?: string;
  hangup?: boolean;
}): string {
  const safeSay = escapeXml(params.sayText);
  const safeUrl = escapeXml(params.gatherActionUrl);
  const langAttr = params.language === 'Hindi' ? 'hi-IN' : params.language === 'Kannada' ? 'kn-IN' : 'en-IN';

  if (params.hangup) {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Say language="${langAttr}">${safeSay}</Say>\n  <Hangup/>\n</Response>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather input="speech" method="POST" action="${safeUrl}" speechTimeout="auto" language="${langAttr}">\n    <Say language="${langAttr}">${safeSay}</Say>\n  </Gather>\n  <Say language="${langAttr}">Thank you. Our store will share the payment link on WhatsApp shortly.</Say>\n</Response>`;
}

export async function initiateOutboundCall(params: {
  toPhone: string;
  twimlUrl: string;
  config?: TwilioConfig;
}): Promise<{
  simulated: boolean;
  provider: 'TWILIO' | 'IN_APP_VOICE_SIMULATOR';
  callSid: string;
  status: string;
  note: string;
}> {
  const cfg = params.config ?? loadTwilioConfig();
  if (!isTwilioConfigured(cfg)) {
    return {
      simulated: true,
      provider: 'IN_APP_VOICE_SIMULATOR',
      callSid: `call_sim_${crypto.randomBytes(6).toString('hex')}`,
      status: 'SIMULATED_CONNECTED',
      note: 'Twilio credentials unset; using interactive in-app browser voice negotiation simulator.',
    };
  }

  const cleanTo = params.toPhone.replace(/[^\d+]/g, '');
  if (!cleanTo || cleanTo.length < 10) {
    throw new Error('Valid E.164 recipient phone number is required for Twilio outbound calls.');
  }

  const auth = Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64');
  const body = new URLSearchParams({
    To: cleanTo.startsWith('+') ? cleanTo : `+91${cleanTo}`,
    From: cfg.fromNumber,
    Url: params.twimlUrl,
  });

  const resp = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.accountSid)}/Calls.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    },
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Twilio API error (${resp.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await resp.json()) as { sid: string; status: string };
  return {
    simulated: false,
    provider: 'TWILIO',
    callSid: data.sid,
    status: data.status || 'queued',
    note: 'Live outbound Twilio voice call queued.',
  };
}
