import { BadRequestException } from '@nestjs/common';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The cursor is the ID of the last row on the page, wrapped so clients treat it
// as opaque. The next page starts after that row in (created_at, id) order.
export const encodeCursor = (id: string) =>
  Buffer.from(JSON.stringify({ v: 1, id })).toString('base64url');

export function decodeCursor(cursor: string): string {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (parsed?.v === 1 && typeof parsed.id === 'string' && UUID.test(parsed.id)) {
      return parsed.id;
    }
  } catch {
    // Falls through to the error below.
  }
  throw new BadRequestException('Invalid cursor');
}
