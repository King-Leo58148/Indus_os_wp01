import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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

  private resolveContainedPath(key: string): string {
    const dir = path.resolve(this.getStorageDir());
    const fullPath = path.resolve(dir, key);
    if (fullPath !== dir && !fullPath.startsWith(dir + path.sep)) {
      throw new NotFoundException('File not found');
    }
    return fullPath;
  }

  async getDownloadStream(key: string): Promise<DownloadedFile> {
    const fullPath = this.resolveContainedPath(key);
    let stats: fs.Stats;
    try {
      stats = fs.statSync(fullPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }
      throw err;
    }

    return {
      stream: fs.createReadStream(fullPath),
      mimeType: 'application/octet-stream',
      sizeBytes: stats.size,
    };
  }

  async delete(key: string): Promise<void> {
    const fullPath = this.resolveContainedPath(key);
    try {
      fs.unlinkSync(fullPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }
      throw err;
    }
  }

  async healthCheck(): Promise<StorageHealth> {
    const storageDir = this.getStorageDir();
    try {
      fs.mkdirSync(storageDir, { recursive: true });
      fs.accessSync(storageDir, fs.constants.W_OK);
      return { ok: true, detail: `local:${path.resolve(storageDir)}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
