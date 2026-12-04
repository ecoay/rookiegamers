import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { signBody, SIGNATURE_HEADER } from '../src/sign.js';

// The receiver's check, written out independently of signBody: TikTok-Signature: t=<sec>,s=<hex HMAC-SHA256("t.body")>, 5 minutes.
function receiverVerify(header, raw, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header).split(',').map(p => p.split('=').map(s => s.trim())));
  const t = Number(parts.t);
  if (!Number.isSafeInteger(t) || Math.abs(now / 1000 - t) > 300 || !/^[0-9a-f]{64}$/.test(parts.s || '')) return false;
  return createHmac('sha256', secret).update(parts.t + '.' + raw).digest('hex') === parts.s;
}

test('header name and shape', () => {
  assert.equal(SIGNATURE_HEADER, 'TikTok-Signature');
  assert.match(signBody('s3cret', '{}'), /^t=\d{10},s=[0-9a-f]{64}$/);
});

test('a signed body verifies, a changed body, wrong secret or old timestamp does not', () => {
  const raw = JSON.stringify({ event: 'live.comment', n: 'ünïcode ✓' });
  const now = Date.now();
  const header = signBody('s3cret', raw, now);
  assert.equal(receiverVerify(header, raw, 's3cret', now), true);
  assert.equal(receiverVerify(header, raw + ' ', 's3cret', now), false);
  assert.equal(receiverVerify(header, raw, 'other', now), false);
  assert.equal(receiverVerify(header, raw, 's3cret', now + 301_000), false);
  assert.equal(receiverVerify(header, raw, 's3cret', now + 299_000), true);
});

test('the timestamp is in seconds and signing needs a secret', () => {
  assert.match(signBody('k', 'x', 1_700_000_123_456), /^t=1700000123,/);
  assert.throws(() => signBody('', 'x'), /TIKTOK_LIVE_SECRET/);
});
