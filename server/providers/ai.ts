import type { AgentChatResponse, ExtractedDealResult } from '../../src/types/domain.ts';
import type { GuardrailConfig } from '../guardrails/modelArmor.ts';
import {
  extractStructuredDeal,
  extractStructuredDealFromAudio,
  negotiateWithBuyer,
  runMerchantAssistant,
  transcribeAudioNote,
} from '../gemini.ts';
import type {
  BuyerNegotiationInput,
  BuyerNegotiationResponse,
  MerchantContextSnapshot,
} from './aiTypes.ts';

export type {
  BuyerNegotiationInput,
  BuyerNegotiationResponse,
  MerchantContextSnapshot,
};

export interface AIProvider {
  readonly providerName: 'GEMINI' | 'OLLAMA';
  transcribeAudio(audioBase64: string, mimeType: string, languageHint: string): Promise<string>;
  extractDeal(transcript: string, languageHint: string, todayIso: string): Promise<ExtractedDealResult>;
  extractDealFromAudio(
    audioBase64: string,
    mimeType: string,
    languageHint: string,
    todayIso: string,
  ): Promise<ExtractedDealResult>;
  chatAssistant(
    userMessage: string,
    history: Array<{ role: 'user' | 'model'; text: string }>,
    context: MerchantContextSnapshot,
    guardrailConfig?: GuardrailConfig,
  ): Promise<AgentChatResponse>;
  negotiateBuyer(input: BuyerNegotiationInput): Promise<BuyerNegotiationResponse>;
}

export class GeminiAIProvider implements AIProvider {
  readonly providerName = 'GEMINI' as const;

  async transcribeAudio(audioBase64: string, mimeType: string, languageHint: string): Promise<string> {
    return transcribeAudioNote(audioBase64, mimeType, languageHint);
  }

  async extractDeal(
    transcript: string,
    languageHint: string,
    todayIso: string,
  ): Promise<ExtractedDealResult> {
    return extractStructuredDeal(transcript, languageHint, todayIso);
  }

  async extractDealFromAudio(
    audioBase64: string,
    mimeType: string,
    languageHint: string,
    todayIso: string,
  ): Promise<ExtractedDealResult> {
    return extractStructuredDealFromAudio(audioBase64, mimeType, languageHint, todayIso);
  }

  async chatAssistant(
    userMessage: string,
    history: Array<{ role: 'user' | 'model'; text: string }>,
    context: MerchantContextSnapshot,
    guardrailConfig?: GuardrailConfig,
  ): Promise<AgentChatResponse> {
    return runMerchantAssistant(userMessage, history, context, guardrailConfig);
  }

  async negotiateBuyer(input: BuyerNegotiationInput): Promise<BuyerNegotiationResponse> {
    return negotiateWithBuyer(input);
  }
}

export class OllamaAIProvider implements AIProvider {
  readonly providerName = 'OLLAMA' as const;
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(baseUrl: string, model = 'llama3.2') {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('OllamaAIProvider requires an http/https OLLAMA_BASE_URL.');
    }
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.model = model.trim() || 'llama3.2';
  }

  async transcribeAudio(): Promise<string> {
    throw new Error(
      'OllamaAIProvider handles local text extraction only. Configure AI_PROVIDER=gemini or supply a transcript for audio transcription.',
    );
  }

  async extractDealFromAudio(
    audioBase64: string,
    mimeType: string,
    languageHint: string,
    todayIso: string,
  ): Promise<ExtractedDealResult> {
    const transcript = await this.transcribeAudio();
    return this.extractDeal(transcript, languageHint, todayIso);
  }

  async extractDeal(
    transcript: string,
    languageHint: string,
    todayIso: string,
  ): Promise<ExtractedDealResult> {
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: 'json',
        messages: [
          {
            role: 'system',
            content: `Extract structured Indian retail deal JSON (currency INR, today ${todayIso}). Never invent missing fields; list them in missingFields. Distinguish quotedPrice vs agreedPrice, offerExpiryDate vs paymentDueDate, and advanceMentioned.`,
          },
          { role: 'user', content: `Language: ${languageHint}\nTranscript: ${transcript}` },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama API error (${response.status}). Ensure local Ollama server is running.`);
    }

    const body = (await response.json()) as { message?: { content?: string } };
    const parsed = JSON.parse((body.message?.content || '{}').trim()) as Partial<ExtractedDealResult>;

    return {
      customerName: parsed.customerName ?? null,
      customerPhone: parsed.customerPhone ?? null,
      productName: parsed.productName ?? null,
      quantity: typeof parsed.quantity === 'number' && parsed.quantity > 0 ? Math.trunc(parsed.quantity) : 1,
      quotedPrice: typeof parsed.quotedPrice === 'number' ? parsed.quotedPrice : null,
      agreedPrice: typeof parsed.agreedPrice === 'number' ? parsed.agreedPrice : null,
      discount: typeof parsed.discount === 'number' ? parsed.discount : 0,
      advanceMentioned: typeof parsed.advanceMentioned === 'number' ? parsed.advanceMentioned : null,
      currency: 'INR',
      offerExpiryDate: parsed.offerExpiryDate ?? null,
      paymentDueDate: parsed.paymentDueDate ?? null,
      paymentTerms: parsed.paymentTerms ?? null,
      additionalPromises: parsed.additionalPromises ?? null,
      language: parsed.language || languageHint || 'English',
      originalTranscript: transcript,
      confidence: typeof parsed.confidence === 'number' ? Math.max(0, Math.min(1, parsed.confidence)) : 0.7,
      missingFields: Array.isArray(parsed.missingFields) ? parsed.missingFields.slice(0, 15) : [],
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.slice(0, 10) : [],
    };
  }

  async chatAssistant(
    userMessage: string,
    history: Array<{ role: 'user' | 'model'; text: string }>,
    context: MerchantContextSnapshot,
  ): Promise<AgentChatResponse> {
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          {
            role: 'system',
            content: `You are PayBack Voice assistant for ${context.storeName} (${context.timezone}). Answer strictly from provided store summary and never claim autonomous financial execution.`,
          },
          ...history.slice(-6).map((h) => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.text,
          })),
          {
            role: 'user',
            content: `${userMessage}\n\nStore summary: ${JSON.stringify({
              customersCount: context.customers.length,
              dealsCount: context.deals.length,
            })}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama API error (${response.status}).`);
    }
    const body = (await response.json()) as { message?: { content?: string } };
    return {
      reply: (body.message?.content || 'No response generated by Ollama.').trim(),
      toolCallsExecuted: [],
      pendingApprovalActions: [],
    };
  }

  async negotiateBuyer(input: BuyerNegotiationInput): Promise<BuyerNegotiationResponse> {
    const d = input.dealContext;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: 'json',
        messages: [
          {
            role: 'system',
            content: `You are calling on behalf of "${d.storeName}". Reply briefly in ${d.languageHint}. Never grant unapproved discounts or mark deals paid. Return JSON {replyText, proposedPromiseDate, proposedAmountRupees, shouldSendPaymentLink, sentiment, warnings}.`,
          },
          {
            role: 'user',
            content: `Customer ${d.customerName}, item ${d.productName}, outstanding ₹${d.outstandingRupees}. Buyer said: ${input.buyerMessage}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama API error (${response.status}).`);
    }
    const body = (await response.json()) as { message?: { content?: string } };
    const parsed = JSON.parse((body.message?.content || '{}').trim()) as Partial<BuyerNegotiationResponse>;
    return {
      replyText:
        typeof parsed.replyText === 'string' && parsed.replyText.trim()
          ? parsed.replyText.trim()
          : `Thank you ${d.customerName}. Please share a convenient date for the ₹${d.outstandingRupees.toLocaleString('en-IN')} balance with ${d.storeName}.`,
      proposedPromiseDate: typeof parsed.proposedPromiseDate === 'string' ? parsed.proposedPromiseDate : null,
      proposedAmountRupees: typeof parsed.proposedAmountRupees === 'number' ? parsed.proposedAmountRupees : null,
      shouldSendPaymentLink: Boolean(parsed.shouldSendPaymentLink),
      sentiment: parsed.sentiment || 'COOPERATIVE',
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    };
  }
}
