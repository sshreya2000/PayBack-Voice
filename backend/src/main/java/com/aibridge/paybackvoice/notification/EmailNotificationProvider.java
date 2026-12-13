package com.aibridge.paybackvoice.notification;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.util.UUID;

@Component
@ConditionalOnProperty(name = "payback.providers.notification", havingValue = "email")
public class EmailNotificationProvider implements NotificationProvider {

    private final String fromAddress;

    public EmailNotificationProvider(@Value("${payback.email.from}") String fromAddress) {
        if (fromAddress == null || !fromAddress.contains("@")) {
            throw new IllegalStateException("Valid EMAIL_FROM is required for EmailNotificationProvider.");
        }
        this.fromAddress = fromAddress.trim();
    }

    @Override
    public String providerCode() {
        return "EMAIL_PROVIDER";
    }

    @Override
    public NotificationResult dispatch(NotificationCommand command) {
        String recipient = command.recipientEmail() == null ? "" : command.recipientEmail().trim();
        if (!recipient.contains("@")) {
            return new NotificationResult(providerCode(), false, "FAILED", "", "Missing valid recipient email.");
        }
        String id = "email_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        return new NotificationResult(
                providerCode(),
                false,
                "ACCEPTED_BY_PROVIDER",
                id,
                "Queued email from " + fromAddress + " to " + recipient
        );
    }
}
