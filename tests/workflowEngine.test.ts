import assert from 'node:assert/strict';
import test from 'node:test';
import { MockNotificationProvider } from '../server/providers/notification.ts';
import {
  runDueRemindersTick,
  type SchedulerCustomerRecord,
  type SchedulerDealRecord,
  type SchedulerMerchantRecord,
  type SchedulerReminderRecord,
  type SchedulerStore,
} from '../server/services/schedulerRunner.ts';
import {
  createDealWorkflowSteps,
  notifyWorkflowStepNow,
  updateWorkflowStep,
  type WorkflowEngineStore,
} from '../server/services/workflowEngine.ts';
import type { DealWorkflowStepRecord } from '../src/types/domain.ts';

test('createDealWorkflowSteps schedules multi-stage handover + advance payment flows and links reminders', async () => {
  const workflows = new Map<string, DealWorkflowStepRecord>();
  const reminders = new Map<string, Record<string, unknown>>();
  const notifications: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];

  const store: WorkflowEngineStore = {
    serverTimestamp: () => 'TS',
    async getMerchantSummary() {
      return { storeName: 'PayBack Furniture', ownerUid: 'm1' };
    },
    async listWorkflows(_m, dealId) {
      return Array.from(workflows.values()).filter((w) => !dealId || w.dealId === dealId);
    },
    async getWorkflow(_m, stepId) {
      return workflows.get(stepId) ?? null;
    },
    async saveWorkflow(_m, stepId, data) {
      workflows.set(stepId, data as unknown as DealWorkflowStepRecord);
    },
    async updateWorkflow(_m, stepId, data) {
      const existing = workflows.get(stepId);
      if (existing) {
        workflows.set(stepId, { ...existing, ...data } as DealWorkflowStepRecord);
      }
    },
    async saveReminder(_m, reminderId, data) {
      reminders.set(reminderId, data);
    },
    async updateReminderIfExists(_m, reminderId, data) {
      const existing = reminders.get(reminderId);
      if (existing) reminders.set(reminderId, { ...existing, ...data });
    },
    async createNotificationLog(_m, _logId, data) {
      notifications.push(data);
    },
    async createAuditLog(_m, _logId, data) {
      audits.push(data);
    },
  };

  const created = await createDealWorkflowSteps({
    store,
    merchantId: 'm1',
    ownerUid: 'm1',
    dealId: 'deal_sofa_1',
    customerName: 'Sanjana',
    customerPhone: '918431466015',
    defaultScheduledTimes: ['10:00', '18:00'],
    notificationChannel: 'WHATSAPP_CLOUD',
    steps: [
      {
        stepType: 'PAYMENT_ADVANCE',
        title: 'Receive Advance Payment',
        itemSummary: 'Sofa + 2 Chairs',
        scheduledDate: '2026-12-15',
        amountRupees: 5000,
      },
      {
        stepType: 'DELIVERY_HANDOVER',
        title: 'Handover 3-Seater Sofa',
        itemSummary: '3-Seater Sofa',
        scheduledDate: '2026-12-16',
        scheduledTime: '17:00',
      },
      {
        stepType: 'DELIVERY_HANDOVER',
        title: 'Deliver Remaining 2 Chairs (+2 days)',
        itemSummary: '2 Wooden Chairs',
        scheduledDate: '2026-12-18',
      },
    ],
  });

  assert.equal(created.length, 3);
  assert.equal(reminders.size, 3);
  assert.equal(audits.length, 1);

  assert.equal(created[0].stepType, 'PAYMENT_ADVANCE');
  assert.equal(created[0].amountPaise, 500000);
  assert.equal(reminders.get(created[0].linkedReminderId)?.scheduledFor, '2026-12-15T10:00');
  assert.equal(reminders.get(created[1].linkedReminderId)?.scheduledFor, '2026-12-16T17:00');
  assert.equal(reminders.get(created[2].linkedReminderId)?.scheduledFor, '2026-12-18T10:00');

  // Notify step 1 immediately
  const notifProvider = new MockNotificationProvider();
  const notifyRes = await notifyWorkflowStepNow({
    store,
    notificationProvider: notifProvider,
    merchantId: 'm1',
    stepId: created[0].id,
    paymentLinkUrl: 'https://rzp.io/rzp/test123',
  });
  assert.equal(notifyRes.dispatched, true);
  assert.equal(notifyRes.step.status, 'NOTIFIED');
  assert.equal(notifications.length, 1);
  assert.ok(String(notifications[0].messageBody).includes('https://rzp.io/rzp/test123'));

  // Completing step 2 skips its linked reminder automatically
  const completed = await updateWorkflowStep({
    store,
    merchantId: 'm1',
    stepId: created[1].id,
    status: 'COMPLETED',
  });
  assert.equal(completed?.status, 'COMPLETED');
  assert.equal(reminders.get(created[1].linkedReminderId)?.status, 'SKIPPED_SETTLED');
});

test('Delivery handover workflow reminders still fire when payment was received in advance (zero balance)', async () => {
  const updatedStatuses = new Map<string, string>();
  const notifiedSteps: string[] = [];

  const reminders: SchedulerReminderRecord[] = [
    {
      id: 'wfrem_step_handover',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_paid_adv',
      customerId: 'c1',
      customerName: 'Sanjana',
      customerPhone: '918431466015',
      templateName: 'WORKFLOW_DELIVERY_HANDOVER',
      messagePreview: 'Handover 3-Seater Sofa today.',
      scheduledFor: '2026-12-16T10:00',
      status: 'SCHEDULED',
      retryCount: 0,
    },
    {
      id: 'rem_pay_paid',
      merchantId: 'm1',
      ownerUid: 'm1',
      dealId: 'deal_paid_adv',
      customerId: 'c1',
      customerName: 'Sanjana',
      customerPhone: '918431466015',
      templateName: 'DUE_TODAY_AUTO',
      messagePreview: 'Balance payment reminder.',
      scheduledFor: '2026-12-16T10:00',
      status: 'SCHEDULED',
      retryCount: 0,
    },
  ];

  const store: SchedulerStore = {
    serverTimestamp: () => 'TS',
    async listMerchants(): Promise<SchedulerMerchantRecord[]> {
      return [
        {
          id: 'm1',
          ownerUid: 'm1',
          timezone: 'Asia/Kolkata',
          quietHoursStart: '21:00',
          quietHoursEnd: '09:00',
          autoRemindersEnabled: true,
        },
      ];
    },
    async listRunnableReminders() {
      return reminders;
    },
    async getDeal(): Promise<SchedulerDealRecord> {
      return { id: 'deal_paid_adv', status: 'COMPLETED', outstandingPaise: 0, customerPhone: '918431466015' };
    },
    async getCustomer(): Promise<SchedulerCustomerRecord> {
      return { id: 'c1', optedOutReminders: false };
    },
    async updateReminder(_m, id, data) {
      updatedStatuses.set(id, String(data.status));
    },
    async markWorkflowNotified(_m, stepId) {
      notifiedSteps.push(stepId);
    },
    async createNotificationLog() {},
    async createAuditLog() {},
  };

  const summary = await runDueRemindersTick({
    store,
    notificationProvider: new MockNotificationProvider(),
    now: new Date('2026-12-16T05:00:00.000Z'), // 10:30 IST
  });

  assert.equal(summary.dispatched, 1);
  assert.equal(summary.skippedSettled, 1);
  assert.equal(updatedStatuses.get('wfrem_step_handover'), 'ACCEPTED_BY_PROVIDER');
  assert.equal(updatedStatuses.get('rem_pay_paid'), 'SKIPPED_SETTLED');
  assert.deepEqual(notifiedSteps, ['step_handover']);
});
