package com.aibridge.paybackvoice.storage;

import com.google.cloud.storage.BlobId;
import com.google.cloud.storage.BlobInfo;
import com.google.cloud.storage.Storage;
import com.google.cloud.storage.StorageOptions;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.time.Instant;
import java.util.regex.Pattern;

/**
 * Google Cloud Storage Provider (STORAGE_PROVIDER=gcs).
 * Uses official Google Cloud Storage Java SDK with Application Default Credentials (ADC),
 * GOOGLE_APPLICATION_CREDENTIALS service account JSON, or Cloud Run Workload Identity.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.storage", havingValue = "gcs")
public class GoogleCloudStorageProvider implements StorageProvider {

    private static final Pattern SAFE_SEGMENT = Pattern.compile("^[a-zA-Z0-9_\\-]+$");
    private final String bucketName;
    private final Storage storage;

    public GoogleCloudStorageProvider(
            @Value("${payback.storage.gcs-bucket}") String bucketName,
            @Value("${payback.gcp.project-id:}") String projectId
    ) {
        if (bucketName == null || bucketName.isBlank()) {
            throw new IllegalStateException("GCS_BUCKET_NAME is required when STORAGE_PROVIDER=gcs.");
        }
        this.bucketName = bucketName.trim();
        StorageOptions.Builder builder = StorageOptions.newBuilder();
        if (projectId != null && !projectId.isBlank()) {
            builder.setProjectId(projectId.trim());
        }
        this.storage = builder.build().getService();
    }

    @Override
    public String providerCode() {
        return "GCS";
    }

    @Override
    public StoredAudio saveVoiceRecording(String merchantId, String jobId, String mimeType, byte[] bytes) throws IOException {
        if (!SAFE_SEGMENT.matcher(merchantId).matches() || !SAFE_SEGMENT.matcher(jobId).matches()) {
            throw new IllegalArgumentException("Invalid merchantId or jobId.");
        }
        String ext = mimeType != null && mimeType.contains("mp4") ? "m4a"
                : mimeType != null && mimeType.contains("wav") ? "wav" : "webm";
        String key = "voice/" + merchantId + "/" + jobId + "." + ext;
        BlobId blobId = BlobId.of(bucketName, key);
        BlobInfo blobInfo = BlobInfo.newBuilder(blobId)
                .setContentType(mimeType != null ? mimeType : "audio/webm")
                .build();
        storage.create(blobInfo, bytes);
        return new StoredAudio(providerCode(), key, "gs://" + bucketName + "/" + key, bytes.length, Instant.now());
    }

    @Override
    public byte[] readVoiceRecording(String objectKey) throws IOException {
        if (objectKey == null || !objectKey.startsWith("voice/") || objectKey.contains("..")) {
            throw new SecurityException("Invalid GCS object key.");
        }
        return storage.readAllBytes(BlobId.of(bucketName, objectKey));
    }

    @Override
    public void deleteVoiceRecording(String objectKey) throws IOException {
        if (objectKey == null || !objectKey.startsWith("voice/") || objectKey.contains("..")) {
            throw new SecurityException("Invalid GCS object key.");
        }
        storage.delete(BlobId.of(bucketName, objectKey));
    }
}
