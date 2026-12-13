package com.aibridge.paybackvoice.payment;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Map;

/**
 * Live/Test Razorpay payment gateway provider (PAYMENT_PROVIDER=razorpay).
 * Credentials are strictly loaded from environment variables.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.payment", havingValue = "razorpay")
public class RazorpayPaymentProvider implements PaymentProvider {

    private final String keyId;
    private final String keySecret;
    private final String webhookSecret;
    private final RestClient restClient;

    public RazorpayPaymentProvider(
            @Value("${payback.razorpay.key-id}") String keyId,
            @Value("${payback.razorpay.key-secret}") String keySecret,
            @Value("${payback.razorpay.webhook-secret}") String webhookSecret
    ) {
        if (keyId == null || keyId.isBlank() || keySecret == null || keySecret.isBlank() || webhookSecret == null || webhookSecret.isBlank()) {
            throw new IllegalStateException("RazorpayPaymentProvider requires RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET.");
        }
        this.keyId = keyId.trim();
        this.keySecret = keySecret.trim();
        this.webhookSecret = webhookSecret.trim();
        this.restClient = RestClient.builder().baseUrl("https://api.razorpay.com/v1").build();
    }

    @Override
    public String providerCode() {
        return "RAZORPAY_TEST";
    }

    @Override
    public boolean isMock() {
        return false;
    }

    @Override
    public PaymentLinkResult createPaymentLink(CreateLinkCommand command) {
        if (command.amountInr() == null || command.amountInr().compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Amount must be positive.");
        }
        long amountPaise = command.amountInr()
                .multiply(BigDecimal.valueOf(100))
                .setScale(0, RoundingMode.HALF_UP)
                .longValueExact();

        long expireBy = Instant.now().plus(72, ChronoUnit.HOURS).getEpochSecond();
        String basicAuth = Base64.getEncoder()
                .encodeToString((keyId + ":" + keySecret).getBytes(StandardCharsets.UTF_8));

        @SuppressWarnings("unchecked")
        Map<String, Object> response = restClient.post()
                .uri("/payment_links")
                .header("Authorization", "Basic " + basicAuth)
                .body(Map.of(
                        "amount", amountPaise,
                        "currency", "INR",
                        "description", command.description(),
                        "reference_id", command.dealId().toString().substring(0, 32),
                        "expire_by", expireBy,
                        "customer", Map.of("name", command.customerName(), "contact", command.customerPhone())
                ))
                .retrieve()
                .body(Map.class);

        String id = response != null ? String.valueOf(response.get("id")) : "";
        String shortUrl = response != null ? String.valueOf(response.get("short_url")) : "";
        return new PaymentLinkResult(providerCode(), id, shortUrl, Instant.ofEpochSecond(expireBy), false);
    }

    @Override
    public boolean verifyWebhookSignature(String rawPayload, String signatureHeader) {
        if (signatureHeader == null || signatureHeader.length() != 64) {
            return false;
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(webhookSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expected = HexFormat.of().formatHex(mac.doFinal(rawPayload.getBytes(StandardCharsets.UTF_8)));
            return MessageDigest.isEqual(
                    expected.getBytes(StandardCharsets.UTF_8),
                    signatureHeader.getBytes(StandardCharsets.UTF_8)
            );
        } catch (Exception ex) {
            return false;
        }
    }
}
