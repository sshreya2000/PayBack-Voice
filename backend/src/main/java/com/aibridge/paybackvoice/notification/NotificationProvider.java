package com.aibridge.paybackvoice.notification;

public interface NotificationProvider {

    String providerCode();

    NotificationResult dispatch(NotificationCommand command);

    record NotificationCommand(
            String recipientPhone,
            String recipientEmail,
            String customerName,
            String eventType,
            String subject,
            String messageBody
    ) {}

    record NotificationResult(
            String providerCode,
            boolean externallySent,
            String deliveryState,
            String providerMessageId,
            String note
    ) {}
}
