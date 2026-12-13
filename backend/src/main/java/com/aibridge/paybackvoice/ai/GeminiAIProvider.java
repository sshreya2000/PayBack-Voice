package com.aibridge.paybackvoice.ai;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import java.util.Map;

/** AI inference is owned by Python. Java remains the authoritative business layer. */
@Component
@ConditionalOnProperty(name = "payback.providers.ai", havingValue = "gemini", matchIfMissing = true)
public class GeminiAIProvider implements AIProvider {
    private final RestClient client;
    private final String serviceToken;

    public GeminiAIProvider(
            @Value("${payback.ai.service-url:http://localhost:8001}") String serviceUrl,
            @Value("${payback.ai.service-token:}") String serviceToken) {
        this.client = RestClient.builder().baseUrl(serviceUrl).build();
        this.serviceToken = serviceToken;
    }

    @Override public String providerCode() { return "GEMINI"; }

    @Override public ExtractedDeal extractDealFromTranscript(String transcript, String languageHint) {
        if (serviceToken == null || serviceToken.isBlank()) {
            throw new IllegalStateException("AI_SERVICE_TOKEN is required for Java-to-Python extraction");
        }
        if (transcript == null || transcript.isBlank()) {
            throw new IllegalArgumentException("Transcript must not be empty");
        }
        ExtractedDeal result = client.post().uri("/api/v1/ai/extract")
                .header("X-AI-Service-Token", serviceToken)
                .body(Map.of("transcript", transcript, "language_hint", languageHint == null ? "" : languageHint))
                .retrieve().body(ExtractedDeal.class);
        if (result == null) throw new IllegalStateException("AI service returned no deal");
        return result;
    }
}
