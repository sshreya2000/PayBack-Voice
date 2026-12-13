import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Storage } from '@google-cloud/storage';

export interface StoredAudioObject {
  provider: 'LOCAL_FS' | 'GCS';
  objectKey: string;
  storageUri: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storedAt: string;
}

export interface StorageProvider {
  readonly providerName: 'LOCAL_FS' | 'GCS';
  saveVoiceRecording(params: {
    merchantId: string;
    jobId: string;
    mimeType: string;
    data: Buffer;
  }): Promise<StoredAudioObject>;
  readVoiceRecording(objectKey: string): Promise<Buffer>;
  deleteVoiceRecording(objectKey: string): Promise<void>;
}

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_\-]+$/;

function extensionForMime(mimeType: string): string {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  if (clean === 'audio/mp4' || clean === 'audio/x-m4a') return 'm4a';
  if (clean === 'audio/mpeg' || clean === 'audio/mp3') return 'mp3';
  if (clean === 'audio/wav') return 'wav';
  if (clean === 'audio/ogg') return 'ogg';
  return 'webm';
}

export class LocalStorageProvider implements StorageProvider {
  readonly providerName = 'LOCAL_FS' as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveConfinedPath(relativeKey: string): string {
    const normalized = path.resolve(this.baseDir, relativeKey);
    if (!normalized.startsWith(this.baseDir + path.sep)) {
      throw new Error('Invalid storage path: path traversal blocked.');
    }
    return normalized;
  }

  async saveVoiceRecording(params: {
    merchantId: string;
    jobId: string;
    mimeType: string;
    data: Buffer;
  }): Promise<StoredAudioObject> {
    if (!SAFE_SEGMENT_RE.test(params.merchantId) || !SAFE_SEGMENT_RE.test(params.jobId)) {
      throw new Error('Invalid merchantId or jobId for local storage.');
    }
    if (params.data.byteLength === 0 || params.data.byteLength > 15 * 1024 * 1024) {
      throw new Error('Audio payload must be between 1 byte and 15 MB.');
    }

    const ext = extensionForMime(params.mimeType);
    const objectKey = path.posix.join('voice', params.merchantId, `${params.jobId}.${ext}`);
    const fullPath = this.resolveConfinedPath(objectKey);

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, params.data);

    const sha256 = crypto.createHash('sha256').update(params.data).digest('hex');

    return {
      provider: 'LOCAL_FS',
      objectKey,
      storageUri: `local://${objectKey}`,
      mimeType: params.mimeType.split(';')[0] || 'audio/webm',
      sizeBytes: params.data.byteLength,
      sha256,
      storedAt: new Date().toISOString(),
    };
  }

  async readVoiceRecording(objectKey: string): Promise<Buffer> {
    const fullPath = this.resolveConfinedPath(objectKey);
    return fs.readFile(fullPath);
  }

  async deleteVoiceRecording(objectKey: string): Promise<void> {
    const fullPath = this.resolveConfinedPath(objectKey);
    await fs.rm(fullPath, { force: true });
  }
}

/**
 * Google Cloud Storage Provider using official @google-cloud/storage SDK.
 * Automatically authenticates with Google Cloud Application Default Credentials (ADC):
 *  - GOOGLE_APPLICATION_CREDENTIALS service account JSON file
 *  - `gcloud auth application-default login`
 *  - Google Cloud Run / GKE Workload Identity metadata server
 */
export class GoogleCloudStorageProvider implements StorageProvider {
  readonly providerName = 'GCS' as const;
  private readonly bucketName: string;
  private readonly storage: Storage;

  constructor(bucketName: string, options?: { projectId?: string; keyFilename?: string }) {
    if (!bucketName.trim() || !/^[a-z0-9._-]+$/.test(bucketName.trim())) {
      throw new Error('GoogleCloudStorageProvider requires a valid GCS_BUCKET_NAME.');
    }
    this.bucketName = bucketName.trim();
    this.storage = new Storage({
      projectId: options?.projectId?.trim() || undefined,
      keyFilename: options?.keyFilename?.trim() || undefined,
    });
  }

  private validateObjectKey(objectKey: string): string {
    const clean = objectKey.replace(/^\/+/, '');
    if (!clean.startsWith('voice/') || clean.includes('..')) {
      throw new Error('Invalid GCS object key: must stay inside voice/ prefix.');
    }
    return clean;
  }

  async saveVoiceRecording(params: {
    merchantId: string;
    jobId: string;
    mimeType: string;
    data: Buffer;
  }): Promise<StoredAudioObject> {
    if (!SAFE_SEGMENT_RE.test(params.merchantId) || !SAFE_SEGMENT_RE.test(params.jobId)) {
      throw new Error('Invalid merchantId or jobId for GCS object key.');
    }
    if (params.data.byteLength === 0 || params.data.byteLength > 15 * 1024 * 1024) {
      throw new Error('Audio payload must be between 1 byte and 15 MB.');
    }
    const ext = extensionForMime(params.mimeType);
    const objectKey = `voice/${params.merchantId}/${params.jobId}.${ext}`;
    const cleanMime = params.mimeType.split(';')[0] || 'audio/webm';
    const sha256 = crypto.createHash('sha256').update(params.data).digest('hex');

    const file = this.storage.bucket(this.bucketName).file(objectKey);
    await file.save(params.data, {
      resumable: false,
      contentType: cleanMime,
      metadata: {
        metadata: {
          merchantId: params.merchantId,
          jobId: params.jobId,
          sha256,
        },
      },
    });

    return {
      provider: 'GCS',
      objectKey,
      storageUri: `gs://${this.bucketName}/${objectKey}`,
      mimeType: cleanMime,
      sizeBytes: params.data.byteLength,
      sha256,
      storedAt: new Date().toISOString(),
    };
  }

  async readVoiceRecording(objectKey: string): Promise<Buffer> {
    const clean = this.validateObjectKey(objectKey);
    const [contents] = await this.storage.bucket(this.bucketName).file(clean).download();
    return contents;
  }

  async deleteVoiceRecording(objectKey: string): Promise<void> {
    const clean = this.validateObjectKey(objectKey);
    await this.storage.bucket(this.bucketName).file(clean).delete({ ignoreNotFound: true });
  }
}
