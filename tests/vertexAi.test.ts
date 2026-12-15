import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentFunctionDeclarations,
  executeAssistantToolCall,
  getClient,
  resolveGeminiClientConfig,
  supportsThinkingLevel,
} from '../server/gemini.ts';
import { GeminiAIProvider } from '../server/providers/ai.ts';
import { validateProviderConfig } from '../server/providers/config.ts';

test('Vertex AI config uses GOOGLE_CLOUD_PROJECT + asia-south1 without requiring GEMINI_API_KEY', () => {
  const result = validateProviderConfig({
    APP_ENV: 'production',
    AI_PROVIDER: 'gemini',
    VERTEX_AI_ENABLED: 'true',
    GOOGLE_CLOUD_PROJECT: 'payback-voice',
    VERTEX_LOCATION: 'asia-south1',
    PAYMENT_PROVIDER: 'razorpay',
    RAZORPAY_KEY_ID: 'rzp_test_1',
    RAZORPAY_KEY_SECRET: 'rzp_sec_1',
    RAZORPAY_WEBHOOK_SECRET: 'whsec_1',
    STORAGE_PROVIDER: 'gcs',
    GCS_BUCKET_NAME: 'payback-voice-768',
  });

  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.config.vertexAiEnabled, true);
  assert.equal(result.config.gcpProjectId, 'payback-voice');
  assert.equal(result.config.vertexLocation, 'asia-south1');
  assert.equal(result.config.vertexModel, 'gemini-3.5-flash');
  assert.equal(result.config.vertexAudioModel, 'gemini-3.5-flash');
  assert.equal(
    result.warnings.some((w) => w.includes('GEMINI_API_KEY')),
    false,
    'Vertex AI mode must not warn about missing GEMINI_API_KEY',
  );
});

test('Vertex AI validation fails cleanly when VERTEX_AI_ENABLED=true lacks a real GCP project', () => {
  const result = validateProviderConfig({
    AI_PROVIDER: 'gemini',
    VERTEX_AI_ENABLED: 'true',
    GOOGLE_CLOUD_PROJECT: '',
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('GOOGLE_CLOUD_PROJECT')));
});

test('resolveGeminiClientConfig selects Vertex AI with ADC and gemini-3.5-flash for audio & text', () => {
  const cfg = resolveGeminiClientConfig({
    GOOGLE_CLOUD_PROJECT: 'payback-voice',
    VERTEX_LOCATION: 'asia-south1',
  });

  assert.equal(cfg.mode, 'vertexai');
  assert.equal(cfg.project, 'payback-voice');
  assert.equal(cfg.location, 'asia-south1');
  assert.equal(cfg.apiKey, undefined);
  assert.equal(cfg.defaultModel, 'gemini-3.5-flash');
  assert.equal(cfg.audioModel, 'gemini-3.5-flash');

  const selection = getClient({
    GOOGLE_CLOUD_PROJECT: 'payback-voice',
    VERTEX_LOCATION: 'asia-south1',
  });
  assert.equal(selection.mode, 'vertexai');
  assert.equal(selection.ai.vertexai, true);

  const globalCfg = resolveGeminiClientConfig({
    GOOGLE_CLOUD_PROJECT: 'payback-voice',
    VERTEX_LOCATION: 'global',
  });
  assert.equal(globalCfg.defaultModel, 'gemini-3.8-flash');
  assert.equal(globalCfg.audioModel, 'gemini-3.8-flash');

  const splitCfg = resolveGeminiClientConfig({
    GOOGLE_CLOUD_PROJECT: 'payback-voice',
    VERTEX_LOCATION: 'asia-south1',
    VERTEX_GEMINI_MODEL: 'gemini-3.5-flash',
    VERTEX_AUDIO_MODEL: 'gemini-3.5-flash-lite',
  });
  assert.equal(splitCfg.defaultModel, 'gemini-3.5-flash');
  assert.equal(splitCfg.audioModel, 'gemini-3.5-flash-lite');
});

test('resolveGeminiClientConfig supports explicit Developer API fallback when VERTEX_AI_ENABLED=false', () => {
  const cfg = resolveGeminiClientConfig({
    VERTEX_AI_ENABLED: 'false',
    GEMINI_API_KEY: 'test_dev_api_key',
  });
  assert.equal(cfg.mode, 'developer-api');
  assert.equal(cfg.apiKey, 'test_dev_api_key');

  assert.throws(
    () => resolveGeminiClientConfig({ VERTEX_AI_ENABLED: 'false', GEMINI_API_KEY: '' }),
    /Set GOOGLE_CLOUD_PROJECT for Vertex AI/,
  );
});

test('supportsThinkingLevel gates thinkingLevel away from unsupported models', () => {
  assert.equal(supportsThinkingLevel('gemini-2.5-flash'), false);
  assert.equal(supportsThinkingLevel('gemini-2.0-flash'), false);
  assert.equal(supportsThinkingLevel('gemini-3.5-transcribe'), false);
  assert.equal(supportsThinkingLevel('gemini-3.8-live'), false);
  assert.equal(supportsThinkingLevel('gemini-3.5-flash'), true);
  assert.equal(supportsThinkingLevel('gemini-3.8-flash'), true);
});

test('GeminiAIProvider exposes single-pass extractDealFromAudio and assistant has workflow tools', () => {
  const provider = new GeminiAIProvider();
  assert.equal(typeof provider.extractDealFromAudio, 'function');
  assert.equal(typeof provider.negotiateBuyer, 'function');

  const toolNames = agentFunctionDeclarations.map((d) => d.name);
  assert.ok(toolNames.includes('get_business_workflows'));
  assert.ok(toolNames.includes('prepare_workflow_step'));
  assert.ok(toolNames.includes('prepare_deal_draft'));
  assert.ok(toolNames.includes('prepare_deal_update'));
  assert.equal(toolNames.length, 11);

  const ctx = {
    storeName: 'Test Outlet',
    timezone: 'Asia/Kolkata',
    todayIso: '2026-12-15',
    customers: [],
    deals: [
      {
        id: 'deal_1',
        customerId: 'cust_1',
        customerName: 'Sanjana',
        productName: 'Sofa + 2 Chairs',
        status: 'ACTIVE',
        agreedRupees: 25000,
        verifiedPaidRupees: 5000,
        outstandingRupees: 20000,
        advanceMentionedRupees: 5000,
        paymentDueDate: '2026-12-18',
        offerExpiryDate: '',
        additionalPromises: '',
      },
    ],
    promises: [],
    reminders: [],
    workflows: [
      {
        id: 'wf_1',
        dealId: 'deal_1',
        customerName: 'Sanjana',
        stepType: 'DELIVERY_HANDOVER' as const,
        title: 'Handover 3-seater sofa',
        itemSummary: 'Sofa',
        scheduledDate: '2026-12-16',
        scheduledTime: '17:00',
        amountRupees: 0,
        status: 'SCHEDULED' as const,
      },
      {
        id: 'wf_2',
        dealId: 'deal_1',
        customerName: 'Sanjana',
        stepType: 'PAYMENT_BALANCE' as const,
        title: 'Later balance',
        itemSummary: 'Chairs',
        scheduledDate: '2026-12-30',
        scheduledTime: '10:00',
        amountRupees: 20000,
        status: 'SCHEDULED' as const,
      },
    ],
  };

  const weekly = executeAssistantToolCall('get_business_workflows', { dueScope: 'week' }, ctx);
  assert.equal((weekly.toolOutput as { count: number }).count, 1);
  assert.equal((weekly.toolOutput as { workflows: Array<{ id: string }> }).workflows[0].id, 'wf_1');

  const draft = executeAssistantToolCall(
    'prepare_workflow_step',
    {
      dealId: 'deal_1',
      customerName: 'Sanjana',
      stepType: 'DELIVERY_HANDOVER',
      title: 'Deliver 2 wooden chairs',
      scheduledDate: '2026-12-18',
      scheduledTime: '11:00',
    },
    ctx,
    0,
  );
  assert.equal(draft.pendingAction?.type, 'PREPARE_WORKFLOW_STEP');
  assert.equal(draft.pendingAction?.workflowTitle, 'Deliver 2 wooden chairs');

  const dealDraft = executeAssistantToolCall(
    'prepare_deal_draft',
    {
      customerName: 'Anita',
      productName: 'Dining Table',
      quotedRupees: 30000,
      agreedRupees: 20000,
      paymentDueDate: '2026-12-22',
    },
    ctx,
    1,
  );
  assert.equal(dealDraft.pendingAction?.type, 'PREPARE_DEAL_DRAFT');
  assert.equal((dealDraft.toolOutput as { withinPolicy: boolean }).withinPolicy, false);

  const blockedUpdate = executeAssistantToolCall(
    'prepare_deal_update',
    { dealId: 'deal_1', agreedRupees: 4000 },
    ctx,
    2,
  );
  assert.ok('error' in blockedUpdate.toolOutput);

  const validUpdate = executeAssistantToolCall(
    'prepare_deal_update',
    { dealId: 'deal_1', agreedRupees: 23000, paymentDueDate: '2026-12-25' },
    ctx,
    3,
  );
  assert.equal(validUpdate.pendingAction?.type, 'PREPARE_DEAL_UPDATE');
  assert.equal(validUpdate.pendingAction?.agreedRupees, 23000);
  assert.equal(validUpdate.pendingAction?.paymentDueDate, '2026-12-25');
});
