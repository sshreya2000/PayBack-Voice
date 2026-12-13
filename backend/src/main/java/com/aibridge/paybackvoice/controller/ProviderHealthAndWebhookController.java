package com.aibridge.paybackvoice.controller;

import com.aibridge.paybackvoice.ai.AIProvider;
import com.aibridge.paybackvoice.notification.NotificationProvider;
import com.aibridge.paybackvoice.payment.PaymentProvider;
import com.aibridge.paybackvoice.service.PaymentWebhookService;
import com.aibridge.paybackvoice.storage.StorageProvider;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1")
public class ProviderHealthAndWebhookController {

    private final PaymentProvider paymentProvider;
    private final NotificationProvider notificationProvider;
    private final AIProvider aiProvider;
    private final StorageProvider storageProvider;
    private final PaymentWebhookService webhookService;

    public ProviderHealthAndWebhookController(
            PaymentProvider paymentProvider,
            NotificationProvider notificationProvider,
            AIProvider aiProvider,
            StorageProvider storageProvider,
            PaymentWebhookService webhookService
    ) {
        this.paymentProvider = paymentProvider;
        this.notificationProvider = notificationProvider;
        this.aiProvider = aiProvider;
        this.storageProvider = storageProvider;
        this.webhookService = webhookService;
    }

    @GetMapping("/providers/status")
    public Map<String, Object> providerStatus() {
        return Map.of(
                "payment", paymentProvider.providerCode(),
                "paymentIsMock", paymentProvider.isMock(),
                "notification", notificationProvider.providerCode(),
                "ai", aiProvider.providerCode(),
                "storage", storageProvider.providerCode()
        );
    }

    @PostMapping("/payments/webhooks/razorpay")
    public ResponseEntity<?> handleRazorpayWebhook(
            @RequestHeader(value = "X-Razorpay-Signature", required = false) String signature,
            @RequestHeader(value = "X-Provider-Event-Id", required = false) String eventId,
            @RequestBody String rawPayload
    ) {
        try {
            var receipt = webhookService.processWebhook(
                    rawPayload,
                    signature,
                    eventId != null ? eventId : "evt_" + UUID.randomUUID(),
                    UUID.randomUUID(),
                    BigDecimal.ONE
            );
            return ResponseEntity.ok(receipt);
        } catch (SecurityException ex) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of("error", ex.getMessage()));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("error", ex.getMessage()));
        }
    }
}
