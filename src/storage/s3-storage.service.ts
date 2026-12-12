import { randomUUID } from 'crypto';
import * as path from 'path';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DownloadedFile,
  IStorageService,
  StorageHealth,
  StoredFileMetadata,
  UploadFileInput,
} from '../contracts/interfaces';
import { assertUploadAllowed, parseAllowedMimeTypes } from './storage-validation';

function sanitizeFilename(filename: string): string {
  const base = path.basename(filename);
  return base.replace(/\.\./g, '').replace(/[/\\]/g, '');
}

@Injectable()
export class S3StorageService implements IStorageService {
  private client: S3Client | undefined;

  constructor(private readonly config: ConfigService) {}

  private getClient(): S3Client {
    if (!this.client) {
      const endpoint = this.config.get<string>('S3_ENDPOINT', '');
      this.client = new S3Client({
        region: this.config.get<string>('S3_REGION', ''),
        endpoint: endpoint || undefined,
        credentials: {
          accessKeyId: this.config.get<string>('S3_ACCESS_KEY_ID', ''),
          secretAccessKey: this.config.get<string>('S3_SECRET_ACCESS_KEY', ''),
        },
      });
    }
    return this.client;
  }

  private getBucket(): string {
    return this.config.get<string>('S3_BUCKET', '');
  }

  private getValidationConfig() {
    return {
      allowedMimeTypes: parseAllowedMimeTypes(
        this.config.get<string>(
          'STORAGE_ALLOWED_MIME_TYPES',
          'application/pdf',
        ),
      ),
      maxSizeBytes:
        Number(this.config.get<string>('STORAGE_MAX_FILE_SIZE_MB', '25')) *
        1024 *
        1024,
    };
  }

  async upload(input: UploadFileInput): Promise<StoredFileMetadata> {
    assertUploadAllowed(
      { mimeType: input.mimeType, sizeBytes: input.buffer.length },
      this.getValidationConfig(),
    );

    const key = `${randomUUID()}-${sanitizeFilename(input.originalFilename)}`;

    await this.getClient().send(
      new PutObjectCommand({
        Bucket: this.getBucket(),
        Key: key,
        Body: input.buffer,
        ContentType: input.mimeType,
      }),
    );

    return {
      key,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
    };
  }

  async getDownloadStream(key: string): Promise<DownloadedFile> {
    let res;
    try {
      res = await this.getClient().send(
        new GetObjectCommand({ Bucket: this.getBucket(), Key: key }),
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'NoSuchKey') {
        throw new NotFoundException('File not found');
      }
      throw err;
    }

    return {
      stream: res.Body as NodeJS.ReadableStream,
      mimeType: res.ContentType ?? 'application/octet-stream',
      sizeBytes: res.ContentLength ?? 0,
    };
  }

  async delete(key: string): Promise<void> {
    await this.getClient().send(
      new DeleteObjectCommand({ Bucket: this.getBucket(), Key: key }),
    );
  }

  async healthCheck(): Promise<StorageHealth> {
    try {
      await this.getClient().send(
        new HeadBucketCommand({ Bucket: this.getBucket() }),
      );
      return { ok: true, detail: `s3:${this.getBucket()}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
