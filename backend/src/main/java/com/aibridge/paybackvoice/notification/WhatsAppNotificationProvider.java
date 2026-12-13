package com.aibridge.paybackvoice.notification;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.util.Map;

@Component
@ConditionalOnProperty(name = "payback.providers.notification", havingValue = "whatsapp")
public class WhatsAppNotificationProvider implements NotificationProvider {

    private final String accessToken;
    private final String phoneNumberId;
    private final RestClient restClient;

    public WhatsAppNotificationProvider(
            @Value("${payback.whatsapp.access-token}") String accessToken,
            @Value("${payback.whatsapp.phone-number-id}") String phoneNumberId
    ) {
        if (accessToken == null || accessToken.isBlank() || phoneNumberId == null || phoneNumberId.isBlank()) {
            throw new IllegalStateException("WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required.");
        }
        this.accessToken = accessToken.trim();
        this.phoneNumberId = phoneNumberId.trim();
        this.restClient = RestClient.builder().baseUrl("https://graph.facebook.com/v21.0").build();
    }

    @Override
    public String providerCode() {
        return "WHATSAPP_CLOUD";
    }

    @Override
    public NotificationResult dispatch(NotificationCommand command) {
        String digits = command.recipientPhone() == null ? "" : command.recipientPhone().replaceAll("[^\\d]", "");
        if (digits.length() < 10) {
            return new NotificationResult(providerCode(), false, "FAILED", "", "Invalid recipient phone number.");
        }

        restClient.post()
                .uri("/{phoneId}/messages", phoneNumberId)
                .header("Authorization", "Bearer " + accessToken)
                .body(Map.of(
                        "messaging_product", "whatsapp",
                        "to", digits,
                        "type", "text",
                        "text", Map.of("body", command.messageBody())
                ))
                .retrieve()
                .toBodilessEntity();

        return new NotificationResult(
                providerCode(),
                true,
                "ACCEPTED_BY_PROVIDER",
                "wamid_live",
                "Accepted by Meta WhatsApp Business Cloud API."
        );
    }
}
