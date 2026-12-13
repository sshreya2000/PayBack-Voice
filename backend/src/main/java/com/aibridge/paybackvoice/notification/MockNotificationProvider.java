package com.aibridge.paybackvoice.notification;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Default notification provider (NOTIFICATION_PROVIDER=mock).
 * Records outbound notifications in memory without sending real external WhatsApp/email messages.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.notification", havingValue = "mock", matchIfMissing = true)
public class MockNotificationProvider implements NotificationProvider {

    public record RecordedMessage(String id, NotificationCommand command, Instant recordedAt) {}

    private final List<RecordedMessage> recordedMessages = new CopyOnWriteArrayList<>();

    @Override
    public String providerCode() {
        return "MOCK";
    }

    @Override
    public NotificationResult dispatch(NotificationCommand command) {
        String contact = command.recipientPhone() != null && !command.recipientPhone().isBlank()
                ? command.recipientPhone()
                : command.recipientEmail();

        if (contact == null || contact.trim().length() < 5) {
            return new NotificationResult(providerCode(), false, "FAILED", "", "Missing recipient contact.");
        }

        String id = "wamid_mock_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        recordedMessages.add(new RecordedMessage(id, command, Instant.now()));
        return new NotificationResult(
                providerCode(),
                false,
                "ACCEPTED_BY_PROVIDER",
                id,
                "Recorded locally by MockNotificationProvider (no external message sent)."
        );
    }

    public List<RecordedMessage> getRecordedMessages() {
        return List.copyOf(recordedMessages);
    }
}
