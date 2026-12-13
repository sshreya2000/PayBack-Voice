package com.aibridge.paybackvoice.payment;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.UUID;

/**
 * Sandbox payment provider enabled by default (PAYMENT_PROVIDER=mock).
 * Simulates PAID, PENDING, and FAILED transactions while enforcing realGatewayVerified = false.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.payment", havingValue = "mock", matchIfMissing = true)
public class MockPaymentProvider implements PaymentProvider {

    private final byte[] webhookSecretBytes;

    public MockPaymentProvider(@Value("${payback.razorpay.webhook-secret:}") String configuredSecret) {
        if (configuredSecret != null && !configuredSecret.isBlank()) {
            this.webhookSecretBytes = configuredSecret.trim().getBytes(StandardCharsets.UTF_8);
        } else {
            byte[] ephemeral = new byte[32];
            new SecureRandom().nextBytes(ephemeral);
            this.webhookSecretBytes = ephemeral;
        }
    }

    @Override
    public String providerCode() {
        return "MOCK_RAZORPAY";
    }

    @Override
    public boolean isMock() {
        return true;
    }

    @Override
    public PaymentLinkResult createPaymentLink(CreateLinkCommand command) {
        if (command.amountInr() == null || command.amountInr().compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Payment link amount must be strictly positive.");
        }
        String linkId = "plink_mock_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        return new PaymentLinkResult(
                providerCode(),
                linkId,
                "https://payback-voice.local/pay/mock/" + linkId,
                Instant.now().plus(72, ChronoUnit.HOURS),
                true
        );
    }

    public String signPayload(String rawPayload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(webhookSecretBytes, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(rawPayload.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to sign mock webhook payload", ex);
        }
    }

    @Override
    public boolean verifyWebhookSignature(String rawPayload, String signatureHeader) {
        if (signatureHeader == null || signatureHeader.length() != 64) {
            return false;
        }
        String expected = signPayload(rawPayload);
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                signatureHeader.getBytes(StandardCharsets.UTF_8)
        );
    }

    @Override
    public SimulatedTransactionResult simulateTransaction(
            String rawPayload,
            String providerEventId,
            SimulatedOutcome outcome
    ) {
        String signature = signPayload(rawPayload);
        Instant settledAt = outcome == SimulatedOutcome.PAID ? Instant.now() : null;
        String note = switch (outcome) {
            case PAID -> "Mock sandbox simulated PAID. NEVER treated as real bank-verified settlement.";
            case PENDING -> "Mock sandbox simulated PENDING awaiting customer UPI approval.";
            case FAILED -> "Mock sandbox simulated FAILED (UPI declined/timeout).";
        };
        return new SimulatedTransactionResult(
                providerCode(),
                outcome,
                true,
                false, // STRICT INVARIANT: Mock payments are never real gateway-verified
                providerEventId,
                signature,
                settledAt,
                note
        );
    }
}
