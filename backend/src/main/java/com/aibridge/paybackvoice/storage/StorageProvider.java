package com.aibridge.paybackvoice.storage;

import java.io.IOException;
import java.time.Instant;

public interface StorageProvider {

    String providerCode();

    StoredAudio saveVoiceRecording(String merchantId, String jobId, String mimeType, byte[] bytes) throws IOException;

    byte[] readVoiceRecording(String objectKey) throws IOException;

    void deleteVoiceRecording(String objectKey) throws IOException;

    record StoredAudio(
            String providerCode,
            String objectKey,
            String storageUri,
            long sizeBytes,
            Instant storedAt
    ) {}
}
