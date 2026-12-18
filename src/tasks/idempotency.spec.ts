import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from './idempotency';
import { conflict } from './task-concurrency';

describe('idempotency helpers', () => {
  it('accepts no key or 1 to 100 characters, refuses others with 400', () => {
    expect(() => checkIdempotencyKey(undefined)).not.toThrow();
    expect(() => checkIdempotencyKey('k')).not.toThrow();
    expect(() => checkIdempotencyKey('k'.repeat(100))).not.toThrow();
    expect(() => checkIdempotencyKey('')).toThrow(BadRequestException);
    expect(() => checkIdempotencyKey('k'.repeat(101))).toThrow(BadRequestException);
  });

  it('hashes the same parts the same way, and other parts differently', () => {
    expect(requestHashOf(['a', 1, null])).toBe(requestHashOf(['a', 1, null]));
    expect(requestHashOf(['a', 1, null])).not.toBe(requestHashOf(['a', 1, 'x']));
  });

  describe('replayStored', () => {
    const store = (row: object | null) => ({
      idempotencyKey: { findUnique: jest.fn().mockResolvedValue(row) },
    });

    it('returns null for a new key, looked up by user, route and key', async () => {
      const s = store(null);
      await expect(
        replayStored(s as never, 'u', 'POST /x', 'k', 'h'),
      ).resolves.toBeNull();
      expect(s.idempotencyKey.findUnique).toHaveBeenCalledWith({
        where: { userId_endpoint_key: { userId: 'u', endpoint: 'POST /x', key: 'k' } },
      });
    });

    it('returns the stored response for the same request', async () => {
      const s = store({ requestHash: 'h', responseBody: { id: 1 } });
      await expect(replayStored(s as never, 'u', 'POST /x', 'k', 'h')).resolves.toEqual({
        id: 1,
      });
    });

    it('refuses the key with other details (409)', async () => {
      const s = store({ requestHash: 'other', responseBody: {} });
      await expect(replayStored(s as never, 'u', 'POST /x', 'k', 'h')).rejects.toThrow(
        ConflictException,
      );
    });
  });

  it('stores the response with the key', async () => {
    const tx = { idempotencyKey: { create: jest.fn() } };
    await storeResponse(tx as never, 'u', 'POST /x', 'k', 'h', { id: 1 });
    expect(tx.idempotencyKey.create).toHaveBeenCalledWith({
      data: {
        userId: 'u',
        endpoint: 'POST /x',
        key: 'k',
        requestHash: 'h',
        responseBody: { id: 1 },
      },
    });
  });

  it('treats a saved key (P2002) or the named conflict as a lost race, nothing else', () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'x',
    });
    const other = new Prisma.PrismaClientKnownRequestError('x', {
      code: 'P2025',
      clientVersion: 'x',
    });
    expect(lostRace(p2002, 'review_not_pending')).toBe(true);
    expect(lostRace(conflict('review_not_pending', 'm'), 'review_not_pending')).toBe(
      true,
    );
    expect(lostRace(conflict('version_conflict', 'm'), 'review_not_pending')).toBe(false);
    expect(lostRace(other, 'review_not_pending')).toBe(false);
    expect(lostRace(new Error('x'), 'review_not_pending')).toBe(false);
    expect(lostRace(p2002)).toBe(true);
    expect(lostRace(conflict('review_not_pending', 'm'))).toBe(false);
  });
});
