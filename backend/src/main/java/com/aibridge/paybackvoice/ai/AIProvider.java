package com.aibridge.paybackvoice.ai;

import java.math.BigDecimal;
import java.util.List;

public interface AIProvider {

    String providerCode();

    ExtractedDeal extractDealFromTranscript(String transcript, String languageHint);

    record ExtractedDeal(
            String customerName,
            String customerPhone,
            String productName,
            int quantity,
            BigDecimal quotedPrice,
            BigDecimal agreedPrice,
            BigDecimal discount,
            BigDecimal advanceMentioned,
            String offerExpiryDate,
            String paymentDueDate,
            String language,
            double confidence,
            List<String> missingFields
    ) {}
}
