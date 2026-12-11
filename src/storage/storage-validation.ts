import { BadRequestException } from '@nestjs/common';

export function parseAllowedMimeTypes(csv: string): string[] {
  return csv.split(',').map((entry) => entry.trim());
}

export function assertUploadAllowed(
  input: { mimeType: string; sizeBytes: number },
  config: { allowedMimeTypes: string[]; maxSizeBytes: number },
): void {
  if (!config.allowedMimeTypes.includes(input.mimeType)) {
    throw new BadRequestException(
      `File type ${input.mimeType} is not allowed`,
    );
  }
  if (input.sizeBytes > config.maxSizeBytes) {
    throw new BadRequestException(
      `File size ${input.sizeBytes} bytes exceeds the maximum of ${config.maxSizeBytes} bytes`,
    );
  }
}
