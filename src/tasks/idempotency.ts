import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';

export const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

type KeyStore = Pick<Prisma.TransactionClient, 'idempotencyKey'>;

/** Refuses an empty or over-long Idempotency-Key (400). */
export function checkIdempotencyKey(key: string | undefined): void {
  if (
    key !== undefined &&
    (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH)
  ) {
    throw new BadRequestException(
      `Idempotency-Key must be 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    );
  }
}

/** The fingerprint of a request: the same key with other details is refused. */
export function requestHashOf(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * The stored response for this user, route and key, or null when the key is new.
 * The same key with a different request is 409.
 */
export async function replayStored<T>(
  store: KeyStore,
  userId: string,
  endpoint: string,
  key: string,
  requestHash: string,
): Promise<T | null> {
  const stored = await store.idempotencyKey.findUnique({
    where: { userId_endpoint_key: { userId, endpoint, key } },
  });
  if (!stored) return null;
  if (stored.requestHash !== requestHash) {
    throw new ConflictException(
      'This Idempotency-Key was already used with different details',
    );
  }
  return stored.responseBody as unknown as T;
}

/** Saves the response with the key, inside the transaction that made the change. */
export async function storeResponse(
  tx: KeyStore,
  userId: string,
  endpoint: string,
  key: string,
  requestHash: string,
  response: object,
): Promise<void> {
  await tx.idempotencyKey.create({
    data: {
      userId,
      endpoint,
      key,
      requestHash,
      responseBody: response as unknown as Prisma.InputJsonObject,
    },
  });
}

/**
 * True when a write failed because a copy of the same request won: the key was
 * saved first (P2002), or the record had already left its pending state
 * (a conflict with the given error code, when one is given).
 */
export function lostRace(err: unknown, conflictCode?: string): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
    return true;
  return (
    conflictCode !== undefined &&
    err instanceof ConflictException &&
    (err.getResponse() as { error?: string }).error === conflictCode
  );
}
