import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

/** A 409 whose `error` is a code clients can act on. */
export const conflict = (error: string, message: string) =>
  new ConflictException({ error, message });

/** The version in an If-Match header: 3, "3" or W/"3". */
export function parseIfMatch(header: string | undefined): number {
  if (header === undefined || header.trim() === '') {
    throw new HttpException(
      {
        error: 'precondition_required',
        message: 'If-Match is required: send the task version you last read',
      },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  const match = /^(?:W\/)?(?:"(\d{1,9})"|(\d{1,9}))$/.exec(header.trim());
  if (!match) {
    throw new BadRequestException('If-Match must be the task version, for example 3');
  }
  return Number(match[1] ?? match[2]);
}

/** The 409 for a write made from a version that is no longer current. */
export function staleVersion(current?: number): ConflictException {
  return conflict(
    'version_conflict',
    current === undefined
      ? 'The task changed since you read it. Read it again and retry'
      : `The task is at version ${current}. Read it again and retry`,
  );
}
