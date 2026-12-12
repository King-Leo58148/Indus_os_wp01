import { BadRequestException } from '@nestjs/common';
import { assertUploadAllowed, parseAllowedMimeTypes } from './storage-validation';

describe('parseAllowedMimeTypes', () => {
  it('splits a comma-separated list and trims whitespace', () => {
    expect(parseAllowedMimeTypes('application/pdf, image/png')).toEqual([
      'application/pdf',
      'image/png',
    ]);
  });
});

describe('assertUploadAllowed', () => {
  const config = { allowedMimeTypes: ['application/pdf'], maxSizeBytes: 1000 };

  it('does not throw when mimeType is allowed and sizeBytes is within the limit', () => {
    expect(() =>
      assertUploadAllowed({ mimeType: 'application/pdf', sizeBytes: 500 }, config),
    ).not.toThrow();
  });

  it('throws BadRequestException when mimeType is not in allowedMimeTypes', () => {
    expect(() =>
      assertUploadAllowed({ mimeType: 'application/zip', sizeBytes: 500 }, config),
    ).toThrow(BadRequestException);
  });

  it('throws BadRequestException when sizeBytes exceeds maxSizeBytes', () => {
    expect(() =>
      assertUploadAllowed({ mimeType: 'application/pdf', sizeBytes: 1001 }, config),
    ).toThrow(BadRequestException);
  });
});
