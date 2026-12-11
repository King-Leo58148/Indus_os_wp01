import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DownloadedFile,
  IStorageService,
  StoredFileMetadata,
  UploadFileInput,
} from '../contracts/interfaces';
import { assertUploadAllowed, parseAllowedMimeTypes } from './storage-validation';

function sanitizeFilename(filename: string): string {
  const base = path.basename(filename);
  return base.replace(/\.\./g, '').replace(/[/\\]/g, '');
}

@Injectable()
export class LocalFileStorageService implements IStorageService {
  constructor(private readonly config: ConfigService) {}

  private getStorageDir(): string {
    return this.config.get<string>('STORAGE_LOCAL_DIR', './storage-local');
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

    const storageDir = this.getStorageDir();
    const key = `${randomUUID()}-${sanitizeFilename(input.originalFilename)}`;

    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(path.join(storageDir, key), input.buffer);

    return {
      key,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
    };
  }

  async getDownloadStream(key: string): Promise<DownloadedFile> {
    const fullPath = path.join(this.getStorageDir(), key);
    const stats = fs.statSync(fullPath);

    return {
      stream: fs.createReadStream(fullPath),
      mimeType: 'application/octet-stream',
      sizeBytes: stats.size,
    };
  }

  async delete(key: string): Promise<void> {
    fs.unlinkSync(path.join(this.getStorageDir(), key));
  }
}
