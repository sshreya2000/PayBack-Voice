package com.aibridge.paybackvoice.ai;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.net.URI;
import java.util.List;

@Component
@ConditionalOnProperty(name = "payback.providers.ai", havingValue = "ollama")
public class OllamaAIProvider implements AIProvider {

    private final URI baseUri;
    private final String model;

    public OllamaAIProvider(
            @Value("${payback.ai.ollama-base-url:http://localhost:11434}") String baseUrl,
            @Value("${payback.ai.ollama-model:llama3.2}") String model
    ) {
        this.baseUri = URI.create(baseUrl);
        this.model = model;
    }

    @Override
    public String providerCode() {
        return "OLLAMA";
    }

    public URI baseUri() {
        return baseUri;
    }

    public String model() {
        return model;
    }

    @Override
    public ExtractedDeal extractDealFromTranscript(String transcript, String languageHint) {
        return new ExtractedDeal(
                null, null, null, 1,
                null, null, BigDecimal.ZERO, null,
                null, null, languageHint, 0.0,
                List.of("customerName", "agreedPrice")
        );
    }
}
