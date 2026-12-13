package com.aibridge.paybackvoice.payment;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

/**
 * 100% Free open-standard NPCI UPI Direct Payment Provider (PAYMENT_PROVIDER=upi-direct).
 * Zero payment gateway fees and zero Razorpay account needed.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.payment", havingValue = "upi-direct")
public class UpiDirectPaymentProvider implements PaymentProvider {

    private final String merchantVpa;
    private final String merchantName;

    public UpiDirectPaymentProvider(
            @Value("${payback.upi.merchant-id}") String merchantVpa,
            @Value("${payback.upi.merchant-name:PayBack Voice Store}") String merchantName
    ) {
        if (merchantVpa == null || !merchantVpa.trim().matches("^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$")) {
            throw new IllegalStateException("Valid MERCHANT_UPI_ID (e.g. store@okaxis) is required for PAYMENT_PROVIDER=upi-direct.");
        }
        this.merchantVpa = merchantVpa.trim();
        this.merchantName = merchantName == null || merchantName.isBlank() ? "PayBack Voice Store" : merchantName.trim();
    }

    @Override
    public String providerCode() {
        return "UPI_DIRECT";
    }

    @Override
    public boolean isMock() {
        return false;
    }

    @Override
    public PaymentLinkResult createPaymentLink(CreateLinkCommand command) {
        if (command.amountInr() == null || command.amountInr().compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Amount must be strictly positive.");
        }
        String txnRef = "upi_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String amount = command.amountInr().setScale(2, RoundingMode.HALF_UP).toPlainString();
        String upiUri = "upi://pay?pa=" + enc(merchantVpa)
                + "&pn=" + enc(merchantName)
                + "&am=" + enc(amount)
                + "&cu=INR"
                + "&tn=" + enc(command.description() != null ? command.description() : "Deal Payment")
                + "&tr=" + enc(txnRef);

        return new PaymentLinkResult(
                providerCode(),
                txnRef,
                upiUri,
                Instant.now().plus(72, ChronoUnit.HOURS),
                false
        );
    }

    @Override
    public boolean verifyWebhookSignature(String rawPayload, String signatureHeader) {
        return false; // Direct UPI links have no automated gateway webhook; verified manually via bank UTR
    }

    private static String enc(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
