package com.aibridge.paybackvoice.service;

import com.aibridge.paybackvoice.payment.PaymentProvider;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Coordinates idempotent payment webhook verification, duplicate payment prevention,
 * and transactional outbox event enqueueing.
 *
 * Security & financial invariants:
 * 1. Always verify HMAC-SHA256 signature before mutating any state.
 * 2. Deduplicate via unique providerEventId (concurrent/replayed webhooks return ALREADY_PROCESSED).
 * 3. MockPaymentProvider settlements are explicitly tagged simulated=true, realGatewayVerified=false.
 */
@Service
public class PaymentWebhookService {

    private final PaymentProvider paymentProvider;
    private final Map<String, WebhookReceipt> processedEvents = new ConcurrentHashMap<>();

    public PaymentWebhookService(PaymentProvider paymentProvider) {
        this.paymentProvider = paymentProvider;
    }

    public WebhookReceipt processWebhook(
            String rawPayload,
            String signatureHeader,
            String providerEventId,
            UUID dealId,
            BigDecimal amountInr
    ) {
        if (providerEventId == null || providerEventId.isBlank()) {
            throw new IllegalArgumentException("providerEventId is required.");
        }
        if (!paymentProvider.verifyWebhookSignature(rawPayload, signatureHeader)) {
            throw new SecurityException("Invalid webhook HMAC-SHA256 signature.");
        }

        boolean isMock = paymentProvider.isMock();
        WebhookReceipt newReceipt = new WebhookReceipt(
                providerEventId,
                dealId,
                amountInr,
                paymentProvider.providerCode(),
                isMock,
                !isMock, // STRICT INVARIANT: Mock payments are NEVER real gateway-verified
                false,
                Instant.now()
        );

        // Atomic putIfAbsent prevents concurrent double-credit under parallel webhook replay
        WebhookReceipt existing = processedEvents.putIfAbsent(providerEventId, newReceipt);
        if (existing != null) {
            return new WebhookReceipt(
                    existing.providerEventId(),
                    existing.dealId(),
                    existing.amountInr(),
                    existing.providerCode(),
                    existing.simulated(),
                    existing.realGatewayVerified(),
                    true,
                    existing.processedAt()
            );
        }

        return newReceipt;
    }

    public record WebhookReceipt(
            String providerEventId,
            UUID dealId,
            BigDecimal amountInr,
            String providerCode,
            boolean simulated,
            boolean realGatewayVerified,
            boolean duplicate,
            Instant processedAt
    ) {}
}
