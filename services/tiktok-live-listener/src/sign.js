import { createHmac } from 'node:crypto';

/**
 * The receiver's scheme (src/stream-bots.js verifyTikTok in ecoay/rookiegamers):
 *   TikTok-Signature: t=<unix seconds>,s=<hex HMAC-SHA256 of "<t>.<raw body>" keyed with TIKTOK_LIVE_SECRET>
 * and it accepts a timestamp within 5 minutes of its own clock. Sign the exact bytes that are sent, and sign again
 * on every retry so a retried request never ages out of that window.
 */
export const SIGNATURE_HEADER = 'TikTok-Signature';

export function signBody(secret, rawBody, nowMs = Date.now()) {
  if (!secret) throw new Error('TIKTOK_LIVE_SECRET is not set');
  const t = Math.floor(nowMs / 1000);
  const s = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},s=${s}`;
}
