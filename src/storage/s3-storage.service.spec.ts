import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { S3StorageService } from './s3-storage.service';

jest.mock('@aws-sdk/client-s3', () => {
  class FakeCommand {
    input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  }
  return {
    S3Client: jest.fn(),
    PutObjectCommand: class extends FakeCommand {},
    GetObjectCommand: class extends FakeCommand {},
    DeleteObjectCommand: class extends FakeCommand {},
    HeadBucketCommand: class extends FakeCommand {},
  };
});

function makeConfig(): ConfigService {
  const values: Record<string, string> = {
    STORAGE_MAX_FILE_SIZE_MB: '25',
    STORAGE_ALLOWED_MIME_TYPES: 'application/pdf,text/plain',
    S3_BUCKET: 'indus-os-bucket',
    S3_REGION: 'us-east-1',
    S3_ENDPOINT: '',
    S3_ACCESS_KEY_ID: 'test-key',
    S3_SECRET_ACCESS_KEY: 'test-secret',
  };
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

describe('S3StorageService', () => {
  let service: S3StorageService;
  let mockSend: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSend = jest.fn();
    (S3Client as unknown as jest.Mock).mockImplementation(() => ({
      send: mockSend,
    }));
    service = new S3StorageService(makeConfig());
  });

  describe('upload', () => {
    it('sends a PutObjectCommand with the validated buffer and returns key/originalFilename/mimeType/sizeBytes', async () => {
      mockSend.mockResolvedValue({});
      const buffer = Buffer.from('%PDF-1.4 fake pdf content');

      const result = await service.upload({
        buffer,
        originalFilename: 'report.pdf',
        mimeType: 'application/pdf',
        uploaderId: 'user-1',
      });

      expect(mockSend).toHaveBeenCalledTimes(1);
      const sentCommand = mockSend.mock.calls[0][0];
      expect(sentCommand).toBeInstanceOf(PutObjectCommand);
      expect(sentCommand.input.Bucket).toBe('indus-os-bucket');
      expect(sentCommand.input.Body).toBe(buffer);
      expect(sentCommand.input.ContentType).toBe('application/pdf');
      expect(sentCommand.input.Key).toBe(result.key);
      expect(result.originalFilename).toBe('report.pdf');
      expect(result.sizeBytes).toBe(buffer.length);
    });

    it('rejects a disallowed mime type without calling send()', async () => {
      await expect(
        service.upload({
          buffer: Buffer.from('zip bytes'),
          originalFilename: 'evil.zip',
          mimeType: 'application/zip',
          uploaderId: 'user-1',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('getDownloadStream', () => {
    it('sends a GetObjectCommand and returns its Body as the stream plus ContentType/ContentLength', async () => {
      const body = Readable.from(['hello']);
      mockSend.mockResolvedValue({
        Body: body,
        ContentType: 'application/pdf',
        ContentLength: 42,
      });

      const result = await service.getDownloadStream('some-key');

      const sentCommand = mockSend.mock.calls[0][0];
      expect(sentCommand).toBeInstanceOf(GetObjectCommand);
      expect(sentCommand.input.Key).toBe('some-key');
      expect(result.stream).toBe(body);
      expect(result.mimeType).toBe('application/pdf');
      expect(result.sizeBytes).toBe(42);
    });

    it('maps a NoSuchKey error to NotFoundException', async () => {
      const noSuchKey = new Error('The specified key does not exist.');
      noSuchKey.name = 'NoSuchKey';
      mockSend.mockRejectedValue(noSuchKey);

      await expect(service.getDownloadStream('missing-key')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rethrows a non-NoSuchKey error unchanged', async () => {
      mockSend.mockRejectedValue(new Error('connection reset'));

      await expect(service.getDownloadStream('some-key')).rejects.toThrow(
        'connection reset',
      );
    });
  });

  describe('delete', () => {
    it('sends a DeleteObjectCommand for the given key', async () => {
      mockSend.mockResolvedValue({});

      await service.delete('some-key');

      const sentCommand = mockSend.mock.calls[0][0];
      expect(sentCommand).toBeInstanceOf(DeleteObjectCommand);
      expect(sentCommand.input.Key).toBe('some-key');
    });
  });

  describe('healthCheck', () => {
    it('reports ok when HeadBucketCommand succeeds', async () => {
      mockSend.mockResolvedValue({});

      const result = await service.healthCheck();

      const sentCommand = mockSend.mock.calls[0][0];
      expect(sentCommand).toBeInstanceOf(HeadBucketCommand);
      expect(sentCommand.input.Bucket).toBe('indus-os-bucket');
      expect(result.ok).toBe(true);
    });

    it('reports not ok when HeadBucketCommand fails', async () => {
      mockSend.mockRejectedValue(new Error('bucket unreachable'));

      const result = await service.healthCheck();

      expect(result.ok).toBe(false);
      expect(result.detail).toBe('bucket unreachable');
    });
  });
});
