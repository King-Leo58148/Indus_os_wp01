import { createHmac } from 'node:crypto';
import { verifyGithubSignature } from './github-webhook-signature.util';

const SECRET = 'test-secret';
const BODY = Buffer.from(JSON.stringify({ action: 'opened' }));

function sign(body: Buffer, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('verifyGithubSignature', () => {
  it('accepts a signature computed from the same secret and exact bytes', () => {
    expect(verifyGithubSignature(BODY, SECRET, sign(BODY, SECRET))).toBe(true);
  });

  it('rejects a signature computed with the wrong secret', () => {
    expect(verifyGithubSignature(BODY, SECRET, sign(BODY, 'wrong-secret'))).toBe(false);
  });

  it('rejects a signature for different bytes (e.g. a re-serialized body)', () => {
    const resigned = sign(Buffer.from(JSON.stringify({ action: 'closed' })), SECRET);
    expect(verifyGithubSignature(BODY, SECRET, resigned)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifyGithubSignature(BODY, SECRET, undefined)).toBe(false);
  });

  it('rejects a header without the sha256= prefix', () => {
    expect(verifyGithubSignature(BODY, SECRET, 'deadbeef')).toBe(false);
  });

  it('rejects malformed hex without throwing', () => {
    expect(verifyGithubSignature(BODY, SECRET, 'sha256=not-hex-zz')).toBe(false);
  });
});
