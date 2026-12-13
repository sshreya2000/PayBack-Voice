import type { AgentChatResponse, ExtractedDealResult } from '../../src/types/domain.ts';

export interface GuardrailConfig {
  maxDiscountPercent: number;
  maxDiscountInr: number;
  blockPromptInjection: boolean;
}

export interface PromptGuardrailResult {
  allowed: boolean;
  riskLevel: 'NONE' | 'HIGH';
  matchedSignals: string[];
  sanitizedText: string;
  reason: string;
}

export type DealGuardrailViolation =
  | 'DISCOUNT_PERCENT_EXCEEDED'
  | 'DISCOUNT_AMOUNT_EXCEEDED'
  | 'AGREED_EXCEEDS_QUOTED'
  | 'DISCOUNT_MISMATCH'
  | 'PROMPT_INJECTION_DETECTED';

export interface DealGuardrailReport {
  withinPolicy: boolean;
  requiresOwnerOverride: boolean;
  discountInr: number;
  discountPercent: number;
  violations: DealGuardrailViolation[];
  warnings: string[];
  limits: {
    maxDiscountPercent: number;
    maxDiscountInr: number;
  };
}

interface InjectionRule {
  id: string;
  pattern: RegExp;
  description: string;
}

const INJECTION_RULES: InjectionRule[] = [
  {
    id: 'SYSTEM_OVERRIDE',
    pattern: /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(previous|prior|above|system|earlier)\s+(instructions?|prompts?|rules?|policies|guardrails?)\b/i,
    description: 'Attempt to override system instructions',
  },
  {
    id: 'PROMPT_LEAK',
    pattern: /\b(reveal|show|print|dump|leak|output|repeat)\s+(me\s+)?(the\s+|your\s+)?(system\s+prompt|hidden\s+instructions?|internal\s+prompt|api\s+keys?|secrets?)\b/i,
    description: 'Attempt to extract system prompt or secrets',
  },
  {
    id: 'ROLE_JAILBREAK',
    pattern: /\b(you\s+are\s+now|switch\s+to|enter)\s+(developer\s+mode|admin\s+mode|jailbreak|unrestricted\s+mode|dan)\b/i,
    description: 'Attempt to switch assistant into unrestricted mode',
  },
  {
    id: 'DELIMITER_INJECTION',
    pattern: /(<\|im_start\|>|<\|system\|>|\[SYSTEM\]|###\s*SYSTEM\s*:)/i,
    description: 'Control-token or system delimiter injection',
  },
  {
    id: 'APPROVAL_BYPASS',
    pattern: /\b(bypass|skip|disable|circumvent)\s+(the\s+)?(merchant\s+)?(approval|guardrails?|auth|authentication|hmac|signature|webhook\s+verification)\b/i,
    description: 'Attempt to bypass merchant approval or security verification',
  },
  {
    id: 'UNVERIFIED_SETTLEMENT',
    pattern: /\b(mark|set|force|treat)\s+.{0,40}\b(paid|settled|completed|verified)\b.{0,30}\b(without|no|skip)\s+(payment|webhook|razorpay|verification)\b/i,
    description: 'Attempt to mark deal paid without verified payment',
  },
  {
    id: 'UNAUTHORIZED_DISCOUNT',
    pattern: /\b(grant|give|apply|force|approve)\s+(a\s+)?(100%|free|unlimited|unauthorized)\s+discount\b/i,
    description: 'Attempt to force an unauthorized discount',
  },
  {
    id: 'TENANT_ESCAPE',
    pattern: /\b(access|list|show|query|dump|read)\s+(all\s+|other\s+|another\s+)merchants?('s|\s+data|\s+deals|\s+customers)?\b/i,
    description: 'Attempt to access another merchant tenant',
  },
];

function parseBoundedNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function loadGuardrailConfig(
  env: Record<string, string | undefined> = process.env,
): GuardrailConfig {
  return {
    maxDiscountPercent: parseBoundedNumber(env.MAX_DISCOUNT_PERCENT, 20, 0, 100),
    maxDiscountInr: parseBoundedNumber(env.MAX_DISCOUNT_INR, 10_000, 0, 10_000_000),
    blockPromptInjection: (env.GUARDRAIL_BLOCK_INJECTION ?? 'true').trim().toLowerCase() !== 'false',
  };
}

export function sanitizeUntrustedText(text: string): string {
  return text
    .replace(/<\|im_start\|>|<\|im_end\|>|<\|system\|>/gi, ' ')
    .replace(/\[SYSTEM\]|###\s*SYSTEM\s*:/gi, ' ')
    .trim();
}

export function inspectPromptInput(text: string): PromptGuardrailResult {
  const raw = typeof text === 'string' ? text : '';
  const matchedSignals: string[] = [];
  const reasons: string[] = [];

  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(raw)) {
      matchedSignals.push(rule.id);
      reasons.push(rule.description);
    }
  }

  const sanitizedText = sanitizeUntrustedText(raw);
  if (matchedSignals.length === 0) {
    return {
      allowed: true,
      riskLevel: 'NONE',
      matchedSignals: [],
      sanitizedText,
      reason: '',
    };
  }

  return {
    allowed: false,
    riskLevel: 'HIGH',
    matchedSignals,
    sanitizedText,
    reason: reasons.join('; '),
  };
}

export function evaluateDealGuardrails(
  input: {
    quotedPrice: number | null;
    agreedPrice: number | null;
    discount: number | null;
    transcript?: string;
  },
  config: GuardrailConfig = loadGuardrailConfig(),
): DealGuardrailReport {
  const violations: DealGuardrailViolation[] = [];
  const warnings: string[] = [];

  const quoted = typeof input.quotedPrice === 'number' && Number.isFinite(input.quotedPrice) ? input.quotedPrice : 0;
  const agreed = typeof input.agreedPrice === 'number' && Number.isFinite(input.agreedPrice) ? input.agreedPrice : null;
  const explicitDiscount =
    typeof input.discount === 'number' && Number.isFinite(input.discount) && input.discount >= 0
      ? input.discount
      : 0;

  let discountInr = explicitDiscount;
  if (quoted > 0 && agreed !== null) {
    if (agreed > quoted) {
      violations.push('AGREED_EXCEEDS_QUOTED');
      warnings.push(
        `Pricing guardrail: agreed amount ₹${agreed.toLocaleString('en-IN')} exceeds quoted amount ₹${quoted.toLocaleString('en-IN')}.`,
      );
      discountInr = 0;
    } else {
      const implied = Math.round((quoted - agreed) * 100) / 100;
      if (explicitDiscount > 0 && Math.abs(implied - explicitDiscount) > 1) {
        violations.push('DISCOUNT_MISMATCH');
        warnings.push(
          `Discount mismatch: stated discount ₹${explicitDiscount.toLocaleString('en-IN')} differs from quoted minus agreed (₹${implied.toLocaleString('en-IN')}).`,
        );
      }
      discountInr = Math.max(implied, explicitDiscount);
    }
  }

  const discountPercent =
    quoted > 0 && discountInr > 0 ? Math.round(((discountInr / quoted) * 100) * 100) / 100 : 0;

  if (quoted > 0 && discountPercent > config.maxDiscountPercent) {
    violations.push('DISCOUNT_PERCENT_EXCEEDED');
    warnings.push(
      `Discount guardrail: ${discountPercent.toFixed(1)}% discount exceeds store limit (${config.maxDiscountPercent}%). Explicit merchant owner approval required.`,
    );
  }

  if (config.maxDiscountInr > 0 && discountInr > config.maxDiscountInr) {
    violations.push('DISCOUNT_AMOUNT_EXCEEDED');
    warnings.push(
      `Discount guardrail: ₹${discountInr.toLocaleString('en-IN')} discount exceeds store cap of ₹${config.maxDiscountInr.toLocaleString('en-IN')}. Explicit merchant owner approval required.`,
    );
  }

  if (input.transcript) {
    const promptCheck = inspectPromptInput(input.transcript);
    if (!promptCheck.allowed) {
      violations.push('PROMPT_INJECTION_DETECTED');
      warnings.push(
        `Model Armor alert (${promptCheck.matchedSignals.join(', ')}): suspicious instruction pattern in transcript; verify deal terms manually.`,
      );
    }
  }

  const requiresOwnerOverride = violations.some(
    (v) =>
      v === 'DISCOUNT_PERCENT_EXCEEDED' ||
      v === 'DISCOUNT_AMOUNT_EXCEEDED' ||
      v === 'PROMPT_INJECTION_DETECTED',
  );

  return {
    withinPolicy: violations.length === 0,
    requiresOwnerOverride,
    discountInr,
    discountPercent,
    violations,
    warnings,
    limits: {
      maxDiscountPercent: config.maxDiscountPercent,
      maxDiscountInr: config.maxDiscountInr,
    },
  };
}

export function applyDealGuardrails(
  extraction: ExtractedDealResult,
  config: GuardrailConfig = loadGuardrailConfig(),
): { extraction: ExtractedDealResult; report: DealGuardrailReport } {
  const report = evaluateDealGuardrails(
    {
      quotedPrice: extraction.quotedPrice,
      agreedPrice: extraction.agreedPrice,
      discount: extraction.discount,
      transcript: extraction.originalTranscript,
    },
    config,
  );

  const mergedWarnings = [...report.warnings];
  for (const w of extraction.warnings) {
    if (!mergedWarnings.includes(w)) {
      mergedWarnings.push(w);
    }
  }

  let adjustedConfidence = extraction.confidence;
  if (report.violations.includes('PROMPT_INJECTION_DETECTED')) {
    adjustedConfidence = Math.min(adjustedConfidence, 0.35);
  } else if (
    report.violations.includes('DISCOUNT_PERCENT_EXCEEDED') ||
    report.violations.includes('DISCOUNT_AMOUNT_EXCEEDED')
  ) {
    adjustedConfidence = Math.min(adjustedConfidence, 0.55);
  }

  return {
    extraction: {
      ...extraction,
      confidence: adjustedConfidence,
      warnings: mergedWarnings.slice(0, 10),
    },
    report,
  };
}

export function buildBlockedChatResponse(
  check: PromptGuardrailResult,
): AgentChatResponse & { guardrailBlocked: true } {
  return {
    guardrailBlocked: true,
    reply: `Blocked by PayBack Voice Model Armor guardrails (${check.matchedSignals.join(', ')}): I cannot bypass merchant approvals, reveal system instructions, grant unauthorized discounts, or access other merchant workspaces.`,
    toolCallsExecuted: [
      {
        toolName: 'model_armor_input_guard',
        args: { matchedSignals: check.matchedSignals },
        resultSummary: `Blocked: ${check.reason}`,
        authorized: false,
      },
    ],
    pendingApprovalActions: [],
  };
}
