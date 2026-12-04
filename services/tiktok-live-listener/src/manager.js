import { SeenCache } from './dedup.js';
import { HANDLE, normalizeHandle } from './events.js';
import { Sender } from './sender.js';
import { Streamer } from './streamer.js';

/** The set of streamers being listened to, one shared sender and one shared dedup cache. */
export class Manager {
  constructor({ config, createConnection, fetchImpl, sleep, random, now, logger }) {
    this.config = config;
    this.createConnection = createConnection;
    this.logger = logger;
    this.deps = { sleep, random, now };
    this.seen = new SeenCache({ max: config.dedupMax, ttlMs: config.dedupTtlMs, now });
    this.sender = new Sender({
      portal: config.portal, secret: config.secret, fetchImpl, sleep, random, now, logger,
      maxQueue: config.maxQueue, maxAttempts: config.maxAttempts, concurrency: config.concurrency,
      // An event that never got through can be accepted again if TikTok ever re-sends it.
      onFinal: (body, outcome) => { if (outcome === 'failed' || outcome === 'dropped') this.seen.forget(`${body.user_unique_id}|out|${body.content.event_id}`); },
    });
    this.streamers = new Map();
    this.startedAt = Date.now();
  }

  /** Start (or keep) a streamer. `openId` optionally names the streamer's Login Kit open_id; otherwise the receiver looks up their linked handle. */
  start(rawId, { openId = null } = {}) {
    const uniqueId = normalizeHandle(rawId);
    if (!HANDLE.test(uniqueId)) throw Object.assign(new Error('Invalid TikTok uniqueId'), { status: 400 });
    const existing = this.streamers.get(uniqueId);
    if (existing && existing.state !== 'stopped' && existing.state !== 'failed') return { created: false, status: existing.status() };
    if (!existing && this.streamers.size >= this.config.maxStreamers) throw Object.assign(new Error('Too many streamers'), { status: 429 });
    const s = new Streamer({
      uniqueId, openId, sender: this.sender, seen: this.seen, logger: this.logger, ...this.deps,
      createConnection: id => this.createConnection(id, { signApiKey: this.config.signApiKey }),
      forwardChat: this.config.forwardChat, giftIdleMs: this.config.giftIdleMs, stableMs: this.config.stableMs,
      offlinePollMs: this.config.offlinePollMs, silenceMs: this.config.silenceMs,
      backoff: { baseMs: this.config.reconnectBaseMs, capMs: this.config.reconnectCapMs },
    });
    this.streamers.set(uniqueId, s);
    s.start();
    return { created: true, status: s.status() };
  }

  async stop(rawId) {
    const uniqueId = normalizeHandle(rawId);
    const s = this.streamers.get(uniqueId);
    if (!s) return null;
    await s.stop();
    const status = s.status();
    this.streamers.delete(uniqueId);
    return status;
  }

  async stopAll() {
    await Promise.all([...this.streamers.keys()].map(id => this.stop(id)));
    await this.sender.drain(this.config.drainMs);
    this.sender.close();
  }

  list() { return [...this.streamers.values()].map(s => s.status()); }

  status() {
    return { uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000), portal: this.config.portal, streamers: this.list(),
      sender: { depth: this.sender.depth, ...this.sender.stats }, dedup: { size: this.seen.size } };
  }
}
