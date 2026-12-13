package com.aibridge.paybackvoice.notification;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.util.Map;

/**
 * 100% Free Telegram Bot API Provider (NOTIFICATION_PROVIDER=telegram).
 * Create a bot via @BotFather with zero Meta business approval or per-message cost.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.notification", havingValue = "telegram")
public class TelegramNotificationProvider implements NotificationProvider {

    private final String botToken;
    private final String defaultChatId;
    private final RestClient restClient;

    public TelegramNotificationProvider(
            @Value("${payback.telegram.bot-token}") String botToken,
            @Value("${payback.telegram.default-chat-id:}") String defaultChatId
    ) {
        if (botToken == null || botToken.isBlank()) {
            throw new IllegalStateException("TELEGRAM_BOT_TOKEN is required when NOTIFICATION_PROVIDER=telegram.");
        }
        this.botToken = botToken.trim();
        this.defaultChatId = defaultChatId == null ? "" : defaultChatId.trim();
        this.restClient = RestClient.builder().baseUrl("https://api.telegram.org").build();
    }

    @Override
    public String providerCode() {
        return "TELEGRAM_BOT";
    }

    @Override
    public NotificationResult dispatch(NotificationCommand command) {
        if (defaultChatId.isBlank()) {
            return new NotificationResult(providerCode(), false, "FAILED", "", "TELEGRAM_DEFAULT_CHAT_ID is required.");
        }
        restClient.post()
                .uri("/bot{token}/sendMessage", botToken)
                .body(Map.of(
                        "chat_id", defaultChatId,
                        "text", "[PayBack Voice · " + command.eventType() + "] " + command.customerName() + "\n" + command.messageBody()
                ))
                .retrieve()
                .toBodilessEntity();

        return new NotificationResult(
                providerCode(),
                true,
                "ACCEPTED_BY_PROVIDER",
                "tg_sent",
                "Sent via free Telegram Bot API."
        );
    }
}
