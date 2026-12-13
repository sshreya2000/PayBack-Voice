package com.aibridge.paybackvoice.notification;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * 100% Free WhatsApp Click-to-Chat Provider (NOTIFICATION_PROVIDER=whatsapp-link).
 * Generates official https://wa.me/<phone>?text=<message> links with zero Meta WhatsApp Business account required.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.notification", havingValue = "whatsapp-link")
public class WhatsAppClickToChatProvider implements NotificationProvider {

    @Override
    public String providerCode() {
        return "WHATSAPP_LINK";
    }

    @Override
    public NotificationResult dispatch(NotificationCommand command) {
        String digits = command.recipientPhone() == null ? "" : command.recipientPhone().replaceAll("[^\\d]", "");
        if (digits.length() < 10) {
            return new NotificationResult(providerCode(), false, "FAILED", "", "Valid 10+ digit phone number required.");
        }
        String e164 = digits.length() == 10 ? "91" + digits : digits;
        String waUrl = "https://wa.me/" + e164 + "?text=" + URLEncoder.encode(command.messageBody(), StandardCharsets.UTF_8);
        String id = "walink_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        return new NotificationResult(
                providerCode(),
                false,
                "ACCEPTED_BY_PROVIDER",
                id,
                "Free WhatsApp click-to-chat URL ready: " + waUrl
        );
    }
}
