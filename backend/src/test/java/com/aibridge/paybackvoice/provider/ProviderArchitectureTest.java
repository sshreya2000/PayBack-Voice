package com.aibridge.paybackvoice.provider;

import com.aibridge.paybackvoice.ai.GeminiAIProvider;
import com.aibridge.paybackvoice.ai.OllamaAIProvider;
import com.aibridge.paybackvoice.domain.DealEntity;
import com.aibridge.paybackvoice.notification.EmailNotificationProvider;
import com.aibridge.paybackvoice.notification.MockNotificationProvider;
import com.aibridge.paybackvoice.notification.NotificationProvider;
import com.aibridge.paybackvoice.notification.WhatsAppNotificationProvider;
import com.aibridge.paybackvoice.payment.MockPaymentProvider;
import com.aibridge.paybackvoice.payment.PaymentProvider;
import com.aibridge.paybackvoice.payment.RazorpayPaymentProvider;
import com.aibridge.paybackvoice.service.PaymentWebhookService;
import com.aibridge.paybackvoice.storage.GoogleCloudStorageProvider;
import com.aibridge.paybackvoice.storage.LocalStorageProvider;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

class ProviderArchitectureTest {

    @Test
    void startupValidatorPassesInDefaultMockAndLocalModeWithoutPaidCredentials() {
        var validator = new ProviderConfigValidator(
                "mock", "mock", "gemini", "local",
                "", "", "", "", "", "", "", "http://localhost:11434", ""
        );
        assertTrue(validator.validate().isEmpty());
    }

    @Test
    void startupValidatorFailsFastWhenLiveProvidersLackRequiredCredentials() {
        var validator = new ProviderConfigValidator(
                "razorpay", "whatsapp", "ollama", "gcs",
                "", "", "", "", "", "", "", "http://169.254.169.254", ""
        );
        List<String> errors = validator.validate();
        assertTrue(errors.stream().anyMatch(e -> e.contains("RAZORPAY_KEY_ID")));
        assertTrue(errors.stream().anyMatch(e -> e.contains("WHATSAPP_ACCESS_TOKEN")));
        assertTrue(errors.stream().anyMatch(e -> e.contains("OLLAMA_BASE_URL")));
        assertTrue(errors.stream().anyMatch(e -> e.contains("GCS_BUCKET_NAME")));
    }

    @Test
    void mockPaymentProviderSimulatesPaidPendingFailedAndNeverMarksRealVerified() {
        var mock = new MockPaymentProvider("test_secret_123");
        assertTrue(mock.isMock());

        var link = mock.createPaymentLink(new PaymentProvider.CreateLinkCommand(
                UUID.randomUUID(), UUID.randomUUID(), "Priya Sharma", "+919845022190",
                new BigDecimal("23500.00"), "3-Seater Teak Sofa Balance"
        ));
        assertTrue(link.simulated());
        assertTrue(link.providerLinkId().startsWith("plink_mock_"));

        for (var outcome : PaymentProvider.SimulatedOutcome.values()) {
            var res = mock.simulateTransaction("{\"event\":\"test\"}", "evt_" + outcome, outcome);
            assertEquals(outcome, res.outcome());
            assertTrue(res.simulated());
            assertFalse(res.realGatewayVerified(), "Mock payment must NEVER be treated as real gateway verified");
            assertTrue(mock.verifyWebhookSignature("{\"event\":\"test\"}", res.webhookSignature()));
        }
        assertFalse(mock.verifyWebhookSignature("{\"event\":\"test\"}", "0".repeat(64)));
    }

    @Test
    void webhookServiceIsIdempotentAndRejectsTamperedSignatures() {
        var mock = new MockPaymentProvider("webhook_secret_xyz");
        var service = new PaymentWebhookService(mock);
        String payload = "{\"amount\":23500}";
        String sig = mock.signPayload(payload);
        UUID dealId = UUID.randomUUID();

        var first = service.processWebhook(payload, sig, "evt_unique_1", dealId, new BigDecimal("23500.00"));
        assertFalse(first.duplicate());
        assertTrue(first.simulated());
        assertFalse(first.realGatewayVerified());

        var replay = service.processWebhook(payload, sig, "evt_unique_1", dealId, new BigDecimal("23500.00"));
        assertTrue(replay.duplicate());

        assertThrows(SecurityException.class, () ->
                service.processWebhook(payload, "f".repeat(64), "evt_bad", dealId, new BigDecimal("100.00"))
        );
    }

    @Test
    void razorpayProviderRequiresCredentialsAndVerifiesHmac() {
        assertThrows(IllegalStateException.class, () -> new RazorpayPaymentProvider("", "", ""));
        var rzp = new RazorpayPaymentProvider("rzp_test_1", "secret_1", "whsec_1");
        assertFalse(rzp.isMock());
        assertFalse(rzp.verifyWebhookSignature("{}", "invalid"));
    }

    @Test
    void notificationProvidersRecordMockAndValidateLiveConfigs() {
        var mock = new MockNotificationProvider();
        var res = mock.dispatch(new NotificationProvider.NotificationCommand(
                "+919845022190", null, "Priya Sharma", "PAYMENT_REMINDER", null, "Gentle reminder"
        ));
        assertEquals("ACCEPTED_BY_PROVIDER", res.deliveryState());
        assertFalse(res.externallySent());
        assertEquals(1, mock.getRecordedMessages().size());

        assertThrows(IllegalStateException.class, () -> new WhatsAppNotificationProvider("", ""));
        var email = new EmailNotificationProvider("billing@store.in");
        var emailRes = email.dispatch(new NotificationProvider.NotificationCommand(
                null, "priya@example.in", "Priya Sharma", "PAYMENT_RECEIPT", "Receipt", "Paid"
        ));
        assertEquals("ACCEPTED_BY_PROVIDER", emailRes.deliveryState());
    }

    @Test
    void storageProvidersSaveLocallyBlockTraversalAndValidateGcsBucket(@TempDir Path tempDir) throws Exception {
        var local = new LocalStorageProvider(tempDir.toString());
        byte[] sampleAudio = "RIFF-mock-audio-bytes".getBytes(StandardCharsets.UTF_8);
        var stored = local.saveVoiceRecording("merchant_01", "vjob_01", "audio/webm", sampleAudio);

        assertEquals("LOCAL_FS", stored.providerCode());
        assertTrue(stored.storageUri().startsWith("local://voice/merchant_01/vjob_01.webm"));
        assertArrayEquals(sampleAudio, local.readVoiceRecording(stored.objectKey()));

        assertThrows(SecurityException.class, () -> local.readVoiceRecording("../../etc/passwd"));
        local.deleteVoiceRecording(stored.objectKey());

        assertThrows(IllegalStateException.class, () -> new GoogleCloudStorageProvider("", ""));
        var gcs = new GoogleCloudStorageProvider("payback-voice-audio", "demo-gcp-project");
        assertEquals("GCS", gcs.providerCode());
    }

    @Test
    void aiProvidersAndDealOverpaymentGuardWork() {
        assertEquals("GEMINI", new GeminiAIProvider("http://localhost:8001", "").providerCode());
        assertEquals("OLLAMA", new OllamaAIProvider("http://localhost:11434", "llama3.2").providerCode());

        var deal = new DealEntity();
        deal.setAgreedAmountInr(new BigDecimal("25500.00"));
        deal.setOutstandingAmountInr(new BigDecimal("25500.00"));
        deal.setStatus("ACTIVE");
        deal.applyPayment(new BigDecimal("2000.00"));
        assertEquals("PARTIALLY_PAID", deal.getStatus());
        assertEquals(new BigDecimal("23500.00"), deal.getOutstandingAmountInr());
        assertThrows(IllegalArgumentException.class, () -> deal.applyPayment(new BigDecimal("24000.00")));
    }
}
