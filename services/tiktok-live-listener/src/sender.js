import { SIGNATURE_HEADER, signBody } from './sign.js';
import { backoffDelay, sleep as realSleep } from './backoff.js';

export const EVENTS_PATH = '/api/tiktok-bot/events';

/**
 * POSTs signed events to the receiver through a bounded queue.
 *  - 2xx: done (the reply, if any, is only logged: TikTok has no documented way to post in LIVE chat).
 *  - network errors, timeouts, 408, 429 and 5xx: retried with exponential backoff and jitter, at most maxAttempts
 *    times. The receiver forgets an event whose relay failed, so a retry with the same event_id is accepted.
 *  - any other 4xx (bad signature, channel not connected, too large): dropped, retrying cannot fix it.
 *  - queue full: the oldest waiting event is dropped.
 * Every attempt is signed fresh, so a long retry never ages out of the receiver's 5-minute window.
 */
export class Sender {
  constructor({ portal, secret, fetchImpl = fetch, sleep = realSleep, random = Math.random, now = Date.now,
    maxQueue = 1000, maxAttempts = 6, concurrency = 4, baseMs = 500, capMs = 30000, timeoutMs = 8000, logger = null, onFinal = null }) {
    this.url = portal.replace(/\/+$/, '') + EVENTS_PATH;
    Object.assign(this, { secret, fetchImpl, sleep, random, now, maxQueue, maxAttempts, concurrency, baseMs, capMs, timeoutMs, logger, onFinal });
    this.queue = [];
    this.active = 0;
    this.idle = [];
    this.stats = { queued: 0, sent: 0, retried: 0, failed: 0, rejected: 0, dropped: 0, replies: 0, unlinked: 0, lastError: null, lastOkAt: null };
    this.closed = false;
  }

  enqueue(body) {
    if (this.closed) return false;
    if (this.queue.length >= this.maxQueue) {
      const old = this.queue.shift();
      this.stats.dropped++;
      this.final(old, 'dropped');
      this.logger?.warn('queue full, dropped oldest event', { event_id: old.body.content?.event_id });
    }
    this.queue.push({ body, raw: JSON.stringify(body) });
    this.stats.queued++;
    this.pump();
    return true;
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const item = this.queue.shift();
      this.active++;
      this.deliver(item).catch(err => this.logger?.error('deliver crashed', { error: err.message })).finally(() => {
        this.active--;
        this.pump();
        if (!this.active && !this.queue.length) this.idle.splice(0).forEach(resolve => resolve());
      });
    }
  }

  final(item, outcome) { try { this.onFinal?.(item.body, outcome); } catch { /* a callback must not break delivery */ } }

  async deliver(item) {
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      let retryAfterMs = 0;
      try {
        const response = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: signBody(this.secret, item.raw, this.now()) },
          body: item.raw,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.ok) return this.ok(item, response);
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        this.stats.lastError = { status: response.status, at: this.now() };
        if (!retryable) {
          this.stats.rejected++;
          this.logger?.warn('receiver rejected event', { status: response.status, hint: HINTS[response.status] ?? null, event_id: item.body.content?.event_id });
          return this.final(item, 'rejected');
        }
        const retryAfter = Number(response.headers?.get?.('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) retryAfterMs = Math.min(retryAfter * 1000, this.capMs);
      } catch (err) {
        this.stats.lastError = { error: err.name === 'TimeoutError' ? 'timeout' : err.message, at: this.now() };
      }
      if (attempt + 1 >= this.maxAttempts) break;
      this.stats.retried++;
      await this.sleep(backoffDelay(attempt, { baseMs: this.baseMs, capMs: this.capMs, minMs: retryAfterMs, random: this.random }));
    }
    this.stats.failed++;
    this.logger?.error('gave up on event', { event_id: item.body.content?.event_id, attempts: this.maxAttempts });
    this.final(item, 'failed');
  }

  async ok(item, response) {
    this.stats.sent++;
    this.stats.lastOkAt = this.now();
    let reply = null;
    try { reply = await response.json(); } catch { /* a body is optional */ }
    if (reply?.reply) { this.stats.replies++; this.logger?.info('receiver reply', { event_id: item.body.content?.event_id, reply: reply.reply }); }
    if (reply?.unlinked) this.stats.unlinked++;
    this.final(item, 'sent');
  }

  /** Resolves once the queue is empty and nothing is in flight, or after timeoutMs. */
  drain(timeoutMs = 10000) {
    if (!this.active && !this.queue.length) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      this.idle.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  close() { this.closed = true; }
  get depth() { return this.queue.length + this.active; }
}

const HINTS = {
  403: 'signature rejected: TIKTOK_LIVE_SECRET differs from the Worker secret, or the clocks differ by over 5 minutes',
  404: 'streamer is not linked or connected on Rookie Gamers (connect the channel, then !link in their chat)',
  413: 'event body over 32 KB',
};
