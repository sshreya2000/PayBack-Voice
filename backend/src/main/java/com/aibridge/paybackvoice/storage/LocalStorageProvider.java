package com.aibridge.paybackvoice.storage;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.regex.Pattern;

/**
 * Local filesystem storage provider (STORAGE_PROVIDER=local).
 * Saves uploaded voice recordings safely inside the configured base directory with strict path confinement.
 */
@Component
@ConditionalOnProperty(name = "payback.providers.storage", havingValue = "local", matchIfMissing = true)
public class LocalStorageProvider implements StorageProvider {

    private static final Pattern SAFE_SEGMENT = Pattern.compile("^[a-zA-Z0-9_\\-]+$");
    private final Path baseDir;

    public LocalStorageProvider(@Value("${payback.storage.local-dir:.local_storage}") String localDir) {
        this.baseDir = Path.of(localDir).toAbsolutePath().normalize();
    }

    @Override
    public String providerCode() {
        return "LOCAL_FS";
    }

    private Path resolveConfined(String objectKey) {
        Path resolved = baseDir.resolve(objectKey).normalize();
        if (!resolved.startsWith(baseDir)) {
            throw new SecurityException("Path traversal blocked for storage key: " + objectKey);
        }
        return resolved;
    }

    @Override
    public StoredAudio saveVoiceRecording(String merchantId, String jobId, String mimeType, byte[] bytes) throws IOException {
        if (!SAFE_SEGMENT.matcher(merchantId).matches() || !SAFE_SEGMENT.matcher(jobId).matches()) {
            throw new IllegalArgumentException("Invalid merchantId or jobId.");
        }
        if (bytes == null || bytes.length == 0 || bytes.length > 15 * 1024 * 1024) {
            throw new IllegalArgumentException("Audio size must be between 1 byte and 15 MB.");
        }
        String ext = mimeType != null && mimeType.contains("mp4") ? "m4a"
                : mimeType != null && mimeType.contains("wav") ? "wav" : "webm";
        String key = "voice/" + merchantId + "/" + jobId + "." + ext;
        Path target = resolveConfined(key);
        Files.createDirectories(target.getParent());
        Files.write(target, bytes);
        return new StoredAudio(providerCode(), key, "local://" + key, bytes.length, Instant.now());
    }

    @Override
    public byte[] readVoiceRecording(String objectKey) throws IOException {
        return Files.readAllBytes(resolveConfined(objectKey));
    }

    @Override
    public void deleteVoiceRecording(String objectKey) throws IOException {
        Files.deleteIfExists(resolveConfined(objectKey));
    }
}
