package com.aibridge.paybackvoice.provider;

import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Validates active provider selections and required live credentials at application startup.
 * Fails fast if a live provider is selected without credentials while allowing local/mock mode
 * to boot cleanly with zero Razorpay or WhatsApp secrets.
 */
@Component
public class ProviderConfigValidator {

    private static final Logger log = LoggerFactory.getLogger(ProviderConfigValidator.class);
    private static final Set<String> ALLOWED_LOCAL_OLLAMA_HOSTS = Set.of("localhost", "127.0.0.1", "ollama");

    private final String paymentProvider;
    private final String notificationProvider;
    private final String aiProvider;
    private final String storageProvider;

    private final String razorpayKeyId;
    private final String razorpayKeySecret;
    private final String razorpayWebhookSecret;

    private final String whatsappToken;
    private final String whatsappPhoneId;

    private final String emailFrom;
    private final String geminiApiKey;
    private final String ollamaBaseUrl;
    private final String gcsBucket;

    public ProviderConfigValidator(
            @Value("${payback.providers.payment:mock}") String paymentProvider,
            @Value("${payback.providers.notification:mock}") String notificationProvider,
            @Value("${payback.providers.ai:gemini}") String aiProvider,
            @Value("${payback.providers.storage:local}") String storageProvider,
            @Value("${payback.razorpay.key-id:}") String razorpayKeyId,
            @Value("${payback.razorpay.key-secret:}") String razorpayKeySecret,
            @Value("${payback.razorpay.webhook-secret:}") String razorpayWebhookSecret,
            @Value("${payback.whatsapp.access-token:}") String whatsappToken,
            @Value("${payback.whatsapp.phone-number-id:}") String whatsappPhoneId,
            @Value("${payback.email.from:}") String emailFrom,
            @Value("${payback.ai.gemini-api-key:}") String geminiApiKey,
            @Value("${payback.ai.ollama-base-url:http://localhost:11434}") String ollamaBaseUrl,
            @Value("${payback.storage.gcs-bucket:}") String gcsBucket
    ) {
        this.paymentProvider = normalize(paymentProvider, "mock");
        this.notificationProvider = normalize(notificationProvider, "mock");
        this.aiProvider = normalize(aiProvider, "gemini");
        this.storageProvider = normalize(storageProvider, "local");
        this.razorpayKeyId = safe(razorpayKeyId);
        this.razorpayKeySecret = safe(razorpayKeySecret);
        this.razorpayWebhookSecret = safe(razorpayWebhookSecret);
        this.whatsappToken = safe(whatsappToken);
        this.whatsappPhoneId = safe(whatsappPhoneId);
        this.emailFrom = safe(emailFrom);
        this.geminiApiKey = safe(geminiApiKey);
        this.ollamaBaseUrl = safe(ollamaBaseUrl);
        this.gcsBucket = safe(gcsBucket);
    }

    @PostConstruct
    public void validateOrThrow() {
        List<String> errors = validate();
        if (!errors.isEmpty()) {
            throw new IllegalStateException(
                    "Invalid PayBack Voice provider configuration:\n - " + String.join("\n - ", errors)
            );
        }
        log.info(
                "PayBack Voice providers validated: payment={}, notification={}, ai={}, storage={}",
                paymentProvider, notificationProvider, aiProvider, storageProvider
        );
    }

    public List<String> validate() {
        List<String> errors = new ArrayList<>();

        if (!Set.of("mock", "upi-direct", "razorpay").contains(paymentProvider)) {
            errors.add("PAYMENT_PROVIDER must be 'mock', 'upi-direct', or 'razorpay'.");
        } else if ("razorpay".equals(paymentProvider)) {
            if (razorpayKeyId.isBlank()) errors.add("RAZORPAY_KEY_ID is required when PAYMENT_PROVIDER=razorpay.");
            if (razorpayKeySecret.isBlank()) errors.add("RAZORPAY_KEY_SECRET is required when PAYMENT_PROVIDER=razorpay.");
            if (razorpayWebhookSecret.isBlank()) errors.add("RAZORPAY_WEBHOOK_SECRET is required when PAYMENT_PROVIDER=razorpay.");
        }

        if (!Set.of("mock", "whatsapp-link", "telegram", "whatsapp", "email").contains(notificationProvider)) {
            errors.add("NOTIFICATION_PROVIDER must be 'whatsapp-link', 'telegram', 'email', 'mock', or 'whatsapp'.");
        } else if ("whatsapp".equals(notificationProvider)) {
            if (whatsappToken.isBlank()) errors.add("WHATSAPP_ACCESS_TOKEN is required when NOTIFICATION_PROVIDER=whatsapp.");
            if (whatsappPhoneId.isBlank()) errors.add("WHATSAPP_PHONE_NUMBER_ID is required when NOTIFICATION_PROVIDER=whatsapp.");
        } else if ("email".equals(notificationProvider)) {
            if (emailFrom.isBlank() || !emailFrom.contains("@")) {
                errors.add("Valid EMAIL_FROM is required when NOTIFICATION_PROVIDER=email.");
            }
        }

        if (!Set.of("gemini", "ollama").contains(aiProvider)) {
            errors.add("AI_PROVIDER must be 'gemini' or 'ollama'.");
        } else if ("ollama".equals(aiProvider)) {
            try {
                URI uri = URI.create(ollamaBaseUrl);
                if (uri.getHost() == null || !ALLOWED_LOCAL_OLLAMA_HOSTS.contains(uri.getHost().toLowerCase())) {
                    errors.add("OLLAMA_BASE_URL must target a local host (localhost, 127.0.0.1, or ollama).");
                }
            } catch (IllegalArgumentException ex) {
                errors.add("OLLAMA_BASE_URL is not a valid URL.");
            }
        } else if (geminiApiKey.isBlank()) {
            log.warn("GEMINI_API_KEY is unset; Gemini extraction calls will fail until configured.");
        }

        if (!Set.of("local", "gcs").contains(storageProvider)) {
            errors.add("STORAGE_PROVIDER must be 'local' or 'gcs'.");
        } else if ("gcs".equals(storageProvider) && gcsBucket.isBlank()) {
            errors.add("GCS_BUCKET_NAME is required when STORAGE_PROVIDER=gcs.");
        }

        return errors;
    }

    private static String normalize(String val, String fallback) {
        return (val == null || val.isBlank()) ? fallback : val.trim().toLowerCase();
    }

    private static String safe(String val) {
        return val == null ? "" : val.trim();
    }
}
