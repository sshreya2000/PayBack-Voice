package com.aibridge.paybackvoice.payment;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

/**
 * Provider-agnostic payment gateway contract.
 * All financial values strictly use java.math.BigDecimal (never float/double).
 * Implementations must strictly preserve the invariant that mock payments are NEVER
 * marked as real gateway-verified settlements.
 */
public interface PaymentProvider {

    enum SimulatedOutcome {
        PAID,
        PENDING,
        FAILED
    }

    String providerCode();

    boolean isMock();

    PaymentLinkResult createPaymentLink(CreateLinkCommand command);

    boolean verifyWebhookSignature(String rawPayload, String signatureHeader);

    default SimulatedTransactionResult simulateTransaction(
            String rawPayload,
            String providerEventId,
            SimulatedOutcome outcome
    ) {
        throw new UnsupportedOperationException("Transaction simulation is only supported by MockPaymentProvider.");
    }

    record CreateLinkCommand(
            UUID merchantId,
            UUID dealId,
            String customerName,
            String customerPhone,
            BigDecimal amountInr,
            String description
    ) {}

    record PaymentLinkResult(
            String providerCode,
            String providerLinkId,
            String shortUrl,
            Instant expiresAt,
            boolean simulated
    ) {}

    record SimulatedTransactionResult(
            String providerCode,
            SimulatedOutcome outcome,
            boolean simulated,
            boolean realGatewayVerified,
            String providerEventId,
            String webhookSignature,
            Instant settledAt,
            String note
    ) {}
}
