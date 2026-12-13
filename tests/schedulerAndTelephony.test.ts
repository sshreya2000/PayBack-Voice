import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { parseGeminiJson } from '../server/gemini.ts';
import { MockNotificationProvider } from '../server/providers/notification.ts';
import {
  isWithinQuietHours,
  runDueRemindersTick,
  type SchedulerCustomerRecord,
  type SchedulerDealRecord,
  type SchedulerMerchantRecord,
  type SchedulerReminderRecord,
  type SchedulerStore,
} from '../server/services/schedulerRunner.ts';
import {
  buildNegotiationTwiml,
  initiateOutboundCall,
  verifyTwilioSignature,
} from '../server/services/telephony.ts';

test('parseGeminiJson strips markdown fences and surrounding prose safely', () => {
  const fenced = '```json\n{"customerName":"Priya","agreedPrice":23500}\n```';
  assert.deepEqual(parseGeminiJson(fenced), { customerName: 'Priya', agreedPrice: 23500 });

  const withProse = 'Here is the extracted JSON:\n{"customerName":"Arjun","agreedPrice":42000}\nThank you.';
  assert.deepEqual(parseGeminiJson(withProse), { customerName: 'Arjun', agreedPrice: 42000 });

  assert.throws(() => parseGeminiJson('not json at all'), /non-JSON output/);
});

test('isWithinQuietHours handles overnight windows in Asia/Kolkata accurately', () => {
  // 2026-12-13T17:00:00Z = 22:30 IST (inside 21:00-09:00)
  const nightIst = new Date('2026-12-13T17:00:00.000Z');
  assert.equal(isWithinQuietHours('21:00', '09:00', 'Asia/Kolkata', nightIst), true);

  // 2026-12-13T05:30:00Z = 11:00 IST (outside 21:00-09:00)
  const dayIst = new Date('2026-12-13T05:30:00.000Z');
  assert.equal(isWithinQuietHours('21:00', '09:00', 'Asia/Kolkata', dayIst), false);
});

test('runDueRemindersTick skips settled deals, cancels opted-out customers, respects quiet hours, and dispatches due reminders', async () => {
  const merchants: SchedulerMerchantRecord[] = [
    {
      id: 'm1',
      ownerUid: 'm1',
      timezone: 'Asia/Kolkata',
      quietHoursStart: '21:00',
      quietHoursEnd: '09:00',
      autoRemindersEnabled: true,
    },
  ];
  const deals = new Map<string, SchedulerDealRecord>([
    ['deal_due', { id: 'deal_due', status: 'ACTIVE', outstandingPaise: 2350000, customerPhone: '+919845022190' }],
    ['deal_paid', { id: 'deal_paid', status: 'COMPLETED', outstandingPaise: 0 }],
    ['deal_optout', { id: 'deal_optout', status: 'OVERDUE', outstandingPaise: 1500000 }],
  ]);
  const customers = new Map<string, SchedulerCustomerRecord>([
    ['cust_ok', { id: 'cust_ok', optedOutReminders: false }],
    ['cust_out', { id: 'cust_out', optedOutReminders: true }],
  ]);
  const reminders: SchedulerReminderRecord[] = [
    {
      id: 'rem_due',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_due',
      customerId: 'cust_ok',
      customerName: 'Priya',
      customerPhone: '+919845022190',
      messagePreview: 'Reminder 1',
      scheduledFor: '2026-12-13',
      status: 'SCHEDULED',
      retryCount: 0,
    },
    {
      id: 'rem_paid',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_paid',
      customerId: 'cust_ok',
      customerName: 'Meera',
      customerPhone: '',
      messagePreview: 'Reminder 2',
      scheduledFor: '2026-12-13',
      status: 'SCHEDULED',
      retryCount: 0,
    },
    {
      id: 'rem_optout',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_optout',
      customerId: 'cust_out',
      customerName: 'Arjun',
      customerPhone: '',
      messagePreview: 'Reminder 3',
      scheduledFor: '2026-12-13',
      status: 'SCHEDULED',
      retryCount: 0,
    },
    {
      id: 'rem_future',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_due',
      customerId: 'cust_ok',
      customerName: 'Priya Future',
      customerPhone: '',
      messagePreview: 'Reminder 4',
      scheduledFor: '2026-12-20',
      status: 'SCHEDULED',
      retryCount: 0,
    },
  ];
  const updatedStatuses = new Map<string, string>();
  let notifCount = 0;
  let auditCount = 0;

  const store: SchedulerStore = {
    serverTimestamp: () => 'TS',
    async listMerchants() {
      return merchants;
    },
    async listRunnableReminders() {
      return reminders;
    },
    async getDeal(_m, id) {
      return deals.get(id) ?? null;
    },
    async getCustomer(_m, id) {
      return customers.get(id) ?? null;
    },
    async updateReminder(_m, id, data) {
      updatedStatuses.set(id, String(data.status));
    },
    async createNotificationLog() {
      notifCount += 1;
    },
    async createAuditLog() {
      auditCount += 1;
    },
  };

  const notifProvider = new MockNotificationProvider();

  // During quiet hours (22:30 IST): settled & opt-out still clean up, due reminder defers
  const quietSummary = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    now: new Date('2026-12-13T17:00:00.000Z'),
  });
  assert.equal(quietSummary.skippedSettled, 1);
  assert.equal(quietSummary.cancelledOptOut, 1);
  assert.equal(quietSummary.deferredQuietHours, 1);
  assert.equal(quietSummary.deferredFutureDate, 1);
  assert.equal(quietSummary.dispatched, 0);

  // During daytime (11:00 IST): due reminder dispatches
  const daySummary = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    now: new Date('2026-12-13T05:30:00.000Z'),
  });
  assert.equal(daySummary.dispatched, 1);
  assert.equal(updatedStatuses.get('rem_due'), 'ACCEPTED_BY_PROVIDER');
  assert.equal(updatedStatuses.get('rem_paid'), 'SKIPPED_SETTLED');
  assert.equal(updatedStatuses.get('rem_optout'), 'CANCELLED');
  assert.equal(notifCount, 1);
  assert.equal(auditCount, 2);

  // Targeted immediate send bypasses quiet hours and future date when merchant clicks "Send Now"
  const targetedSummary = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    merchantId: 'merch_1',
    reminderId: 'rem_future',
    ignoreQuietHours: true,
    ignoreScheduledDate: true,
    now: new Date('2026-12-13T17:00:00.000Z'),
  });
  assert.equal(targetedSummary.dispatched, 1);
  assert.equal(updatedStatuses.get('rem_future'), 'ACCEPTED_BY_PROVIDER');
  assert.equal(notifCount, 2);
  assert.equal(auditCount, 3);
});

test('Twilio signature verification, TwiML XML escaping, and simulator fallback work cleanly', async () => {
  const token = 'twilio_auth_test_secret';
  const url = 'https://payback-voice.example.run.app/api/v1/telephony/twilio/voice?dealId=d1';
  const params = { SpeechResult: 'I will pay Monday', CallSid: 'CA123' };
  const data = url + 'CallSidCA123SpeechResultI will pay Monday';
  const sig = crypto.createHmac('sha1', token).update(data, 'utf8').digest('base64');

  assert.equal(verifyTwilioSignature(token, url, params, sig), true);
  assert.equal(verifyTwilioSignature(token, url, params, 'bad_sig'), false);

  const xml = buildNegotiationTwiml({
    sayText: 'Namaste Priya & Co <Balance ₹23,500>',
    gatherActionUrl: url,
    language: 'English',
  });
  assert.ok(xml.includes('Namaste Priya &amp; Co &lt;Balance ₹23,500&gt;'));
  assert.ok(xml.includes('<Gather input="speech"'));

  const simCall = await initiateOutboundCall({
    toPhone: '+919845022190',
    twimlUrl: url,
    config: { accountSid: '', authToken: '', fromNumber: '' },
  });
  assert.equal(simCall.simulated, true);
  assert.equal(simCall.provider, 'IN_APP_VOICE_SIMULATOR');
});
