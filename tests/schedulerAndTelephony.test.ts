import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { parseGeminiJson } from '../server/gemini.ts';
import { MockNotificationProvider } from '../server/providers/notification.ts';
import {
  diffDaysIso,
  isReminderDueNow,
  isWithinQuietHours,
  normalizeScheduleConfig,
  runDueRemindersTick,
  syncAutoDueRemindersForMerchant,
  type SchedulerAutoDueDealRecord,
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

test('Auto due-date reminders synthesize for last 2 days and dispatch only at selected scheduled times', async () => {
  assert.equal(diffDaysIso('2026-12-15', '2026-12-17'), 2);
  assert.equal(diffDaysIso('2026-12-15', '2026-12-15'), 0);
  assert.equal(isReminderDueNow('2026-12-15T10:00', '2026-12-15', '10:05'), true);
  assert.equal(isReminderDueNow('2026-12-15T18:00', '2026-12-15', '10:05'), false);
  assert.deepEqual(normalizeScheduleConfig({ daysBeforeDue: 2, scheduledTimes: ['18:00', '10:00', '10:00'] }).scheduledTimes, ['10:00', '18:00']);

  const storedReminders = new Map<string, SchedulerReminderRecord>();
  const autoDeals: SchedulerAutoDueDealRecord[] = [
    {
      id: 'deal_2d',
      customerId: 'c1',
      customerName: 'Sanjana',
      customerPhone: '918431466015',
      productName: 'Sofa Set',
      outstandingPaise: 500000,
      paymentDueDate: '2026-12-17', // 2 days away on 2026-12-15 -> inside last 2 days
      status: 'APPROVED',
    },
    {
      id: 'deal_3d',
      customerId: 'c2',
      customerName: 'Arjun',
      customerPhone: '919845022190',
      productName: 'Dining Table',
      outstandingPaise: 1200000,
      paymentDueDate: '2026-12-18', // 3 days away -> outside last 2 days window
      status: 'APPROVED',
    },
  ];
  const dealsMap = new Map<string, SchedulerDealRecord>([
    ['deal_2d', { id: 'deal_2d', status: 'APPROVED', outstandingPaise: 500000, customerPhone: '918431466015' }],
    ['deal_3d', { id: 'deal_3d', status: 'APPROVED', outstandingPaise: 1200000, customerPhone: '919845022190' }],
  ]);

  const store: SchedulerStore = {
    serverTimestamp: () => 'TS',
    async listMerchants() {
      return [
        {
          id: 'merch_1',
          ownerUid: 'merch_1',
          storeName: 'PayBack Demo Store',
          timezone: 'Asia/Kolkata',
          quietHoursStart: '21:00',
          quietHoursEnd: '09:00',
          autoRemindersEnabled: true,
        },
      ];
    },
    async getScheduleConfig() {
      return { enabled: true, daysBeforeDue: 2, scheduledTimes: ['10:00', '18:00'] };
    },
    async listAutoDueDeals() {
      return autoDeals;
    },
    async ensureReminderIfAbsent(_m, reminderId, data) {
      if (storedReminders.has(reminderId)) return false;
      storedReminders.set(reminderId, {
        id: reminderId,
        merchantId: 'merch_1',
        ownerUid: 'merch_1',
        dealId: String(data.dealId),
        customerId: String(data.customerId),
        customerName: String(data.customerName),
        customerPhone: String(data.customerPhone),
        messagePreview: String(data.messagePreview),
        scheduledFor: String(data.scheduledFor),
        status: String(data.status),
        retryCount: 0,
      });
      return true;
    },
    async deleteReminderIfStillScheduled(_m, reminderId) {
      const existing = storedReminders.get(reminderId);
      if (!existing || existing.status !== 'SCHEDULED') return false;
      storedReminders.delete(reminderId);
      return true;
    },
    async listRunnableReminders() {
      return Array.from(storedReminders.values()).filter((r) => r.status === 'SCHEDULED');
    },
    async getDeal(_m, id) {
      return dealsMap.get(id) ?? null;
    },
    async getCustomer() {
      return { id: 'c1', optedOutReminders: false };
    },
    async updateReminder(_m, id, data) {
      const existing = storedReminders.get(id);
      if (existing && data.status) existing.status = String(data.status);
    },
    async createNotificationLog() {},
    async createAuditLog() {},
  };

  const notifProvider = new MockNotificationProvider();

  // At 10:05 IST on 2026-12-15 (04:35 UTC): creates 10:00 and 18:00 for deal_2d only, dispatches ONLY 10:00
  const morningRun = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    now: new Date('2026-12-15T04:35:00.000Z'),
  });
  assert.equal(storedReminders.size, 2);
  assert.equal(morningRun.dispatched, 1);
  assert.equal(morningRun.deferredFutureDate, 1);
  assert.equal(storedReminders.get('auto_deal_2d_20261215_1000')?.status, 'ACCEPTED_BY_PROVIDER');
  assert.equal(storedReminders.get('auto_deal_2d_20261215_1800')?.status, 'SCHEDULED');

  // Re-running at 10:15 IST never duplicates the 10:00 reminder
  const secondMorningRun = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    now: new Date('2026-12-15T04:45:00.000Z'),
  });
  assert.equal(storedReminders.size, 2);
  assert.equal(secondMorningRun.dispatched, 0);

  // At 18:05 IST on 2026-12-15 (12:35 UTC): 18:00 slot dispatches automatically
  const eveningRun = await runDueRemindersTick({
    store,
    notificationProvider: notifProvider,
    now: new Date('2026-12-15T12:35:00.000Z'),
  });
  assert.equal(eveningRun.dispatched, 1);
  assert.equal(storedReminders.get('auto_deal_2d_20261215_1800')?.status, 'ACCEPTED_BY_PROVIDER');
});

test('syncAutoDueRemindersForMerchant updates Reminder Queue live when window or time slots change', async () => {
  const stored = new Map<string, SchedulerReminderRecord>();
  let cfg = { enabled: true, daysBeforeDue: 2, scheduledTimes: ['10:00', '18:00'] };

  const store: SchedulerStore = {
    serverTimestamp: () => 'TS',
    async listMerchants() {
      return [
        {
          id: 'm1',
          ownerUid: 'm1',
          storeName: 'Demo',
          timezone: 'Asia/Kolkata',
          quietHoursStart: '21:00',
          quietHoursEnd: '09:00',
          autoRemindersEnabled: true,
        },
      ];
    },
    async getScheduleConfig() {
      return cfg;
    },
    async listAutoDueDeals() {
      return [
        {
          id: 'd_2d',
          customerId: 'c1',
          customerName: 'Sanjana',
          customerPhone: '918431466015',
          productName: 'Sofa',
          outstandingPaise: 500000,
          paymentDueDate: '2026-12-17',
          status: 'ACTIVE',
        },
        {
          id: 'd_3d',
          customerId: 'c2',
          customerName: 'Arjun',
          customerPhone: '919845022190',
          productName: 'Table',
          outstandingPaise: 800000,
          paymentDueDate: '2026-12-18',
          status: 'ACTIVE',
        },
      ];
    },
    async ensureReminderIfAbsent(_m, id, data) {
      if (stored.has(id)) return false;
      stored.set(id, {
        id,
        merchantId: 'm1',
        ownerUid: 'm1',
        dealId: String(data.dealId),
        customerId: String(data.customerId),
        customerName: String(data.customerName),
        customerPhone: String(data.customerPhone),
        messagePreview: String(data.messagePreview),
        scheduledFor: String(data.scheduledFor),
        status: 'SCHEDULED',
        retryCount: 0,
      });
      return true;
    },
    async deleteReminderIfStillScheduled(_m, id) {
      const cur = stored.get(id);
      if (!cur || cur.status !== 'SCHEDULED') return false;
      stored.delete(id);
      return true;
    },
    async listRunnableReminders() {
      return Array.from(stored.values());
    },
    async getDeal() {
      return null;
    },
    async getCustomer() {
      return { id: 'c1', optedOutReminders: false };
    },
    async updateReminder() {},
    async createNotificationLog() {},
    async createAuditLog() {},
  };

  const merchant = (await store.listMerchants())[0];
  const now = new Date('2026-12-15T04:00:00.000Z');

  // Window=2 days, times=[10:00, 18:00] -> 2 reminders for d_2d
  const first = await syncAutoDueRemindersForMerchant({ store, merchant, notificationChannel: 'WHATSAPP_CLOUD', now });
  assert.equal(first.createdCount, 2);
  assert.equal(stored.size, 2);

  // Change window to 3 days and time slots to [15:00] -> removes old [10:00, 18:00] and creates 15:00 for both deals
  cfg = { enabled: true, daysBeforeDue: 3, scheduledTimes: ['15:00'] };
  const second = await syncAutoDueRemindersForMerchant({ store, merchant, notificationChannel: 'WHATSAPP_CLOUD', now });
  assert.equal(second.removedCount, 2);
  assert.equal(second.createdCount, 2);
  assert.deepEqual(Array.from(stored.keys()).sort(), ['auto_d_2d_20261215_1500', 'auto_d_3d_20261215_1500']);
});
