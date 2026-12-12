import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalFileStorageService } from './local-file-storage.service';

function makeConfig(dir: string): ConfigService {
  const values: Record<string, string> = {
    STORAGE_LOCAL_DIR: dir,
    STORAGE_MAX_FILE_SIZE_MB: '25',
    STORAGE_ALLOWED_MIME_TYPES: 'application/pdf,text/plain',
  };
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

describe('LocalFileStorageService', () => {
  let dir: string;
  let service: LocalFileStorageService;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'indus-storage-'));
    service = new LocalFileStorageService(makeConfig(dir));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('upload', () => {
    it('writes the buffer under the configured directory and returns key/originalFilename/mimeType/sizeBytes', async () => {
      const buffer = Buffer.from('%PDF-1.4 fake pdf content');
      const result = await service.upload({
        buffer,
        originalFilename: 'report.pdf',
        mimeType: 'application/pdf',
        uploaderId: 'user-1',
      });

      expect(fs.existsSync(path.join(dir, result.key))).toBe(true);
      expect(result.originalFilename).toBe('report.pdf');
      expect(result.mimeType).toBe('application/pdf');
      expect(result.sizeBytes).toBe(buffer.length);
    });

    it('rejects a disallowed mime type without writing a file', async () => {
      await expect(
        service.upload({
          buffer: Buffer.from('zip bytes'),
          originalFilename: 'evil.zip',
          mimeType: 'application/zip',
          uploaderId: 'user-1',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(fs.readdirSync(dir)).toHaveLength(0);
    });

    it('sanitizes the filename so a key cannot escape the storage directory', async () => {
      const result = await service.upload({
        buffer: Buffer.from('hello'),
        originalFilename: '../../evil.txt',
        mimeType: 'text/plain',
        uploaderId: 'user-1',
      });

      const resolved = path.resolve(dir, result.key);
      expect(resolved.startsWith(path.resolve(dir))).toBe(true);
    });
  });

  describe('getDownloadStream', () => {
    it('streams back bytes previously written by upload()', async () => {
      const buffer = Buffer.from('round trip bytes');
      const { key } = await service.upload({
        buffer,
        originalFilename: 'a.txt',
        mimeType: 'text/plain',
        uploaderId: 'user-1',
      });

      const { stream } = await service.getDownloadStream(key);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        stream.on('end', () => resolve());
        stream.on('error', reject);
      });

      expect(Buffer.concat(chunks).equals(buffer)).toBe(true);
    });

    it('rejects with NotFoundException for a key that was never uploaded', async () => {
      await expect(service.getDownloadStream('nonexistent-key')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rejects with NotFoundException for a key that tries to escape the storage directory', async () => {
      await expect(service.getDownloadStream('../outside.txt')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('delete', () => {
    it('removes a previously uploaded file', async () => {
      const { key } = await service.upload({
        buffer: Buffer.from('to be deleted'),
        originalFilename: 'b.txt',
        mimeType: 'text/plain',
        uploaderId: 'user-1',
      });

      await service.delete(key);

      expect(fs.existsSync(path.join(dir, key))).toBe(false);
    });

    it('rejects with NotFoundException for a key that tries to escape the storage directory', async () => {
      await expect(service.delete('../outside.txt')).rejects.toThrow(NotFoundException);
    });
  });

  describe('healthCheck', () => {
    it('reports ok when the storage directory is writable', async () => {
      const result = await service.healthCheck();
      expect(result.ok).toBe(true);
      expect(result.detail).toContain(path.resolve(dir));
    });

    it('reports not ok when the storage directory cannot be created', async () => {
      const brokenDir = path.join(dir, 'a.txt', 'nested');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'not a directory');
      const broken = new LocalFileStorageService(makeConfig(brokenDir));

      const result = await broken.healthCheck();

      expect(result.ok).toBe(false);
      expect(result.detail).toBeDefined();
    });
  });
});
