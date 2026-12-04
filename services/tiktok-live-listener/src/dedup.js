import { createHash } from 'node:crypto';

/** A bounded "have I seen this key" set: least recently seen goes first when full, entries expire after ttlMs. */
export class SeenCache {
  constructor({ max = 20000, ttlMs = 10 * 60000, now = Date.now } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.map = new Map(); // key -> expiry; insertion order = recency
  }

  /** True when the key was already seen (and still fresh). Otherwise records it and returns false. */
  seen(key) {
    const t = this.now();
    const expiry = this.map.get(key);
    this.map.delete(key);
    const fresh = expiry !== undefined && expiry > t;
    this.map.set(key, t + this.ttlMs);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return fresh;
  }

  /** Forget a key, so an event whose delivery failed can be accepted again. */
  forget(key) { this.map.delete(key); }

  get size() { return this.map.size; }
}

/** A stable key for a message with no platform id: type, user, content and timestamp. */
export const contentKey = (...parts) => createHash('sha256').update(parts.map(p => String(p ?? '')).join('\u0000')).digest('hex').slice(0, 40);
