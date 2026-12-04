import { Backoff, sleep as realSleep } from './backoff.js';
import { contentKey } from './dedup.js';
import { EV, isFatalError, isOfflineError, isRateLimitError } from './connector.js';
import { chatEnvelope, giftEnvelope, isCommandChat, liveEnvelope, readChat, readGift } from './events.js';
import { GiftStreaks } from './gifts.js';

/**
 * One streamer's LIVE listener. States: idle, connecting, live, offline (not live, polling), ended (stream ended,
 * polling for the next one), backoff (a connection error), failed (unusable uniqueId), stopped.
 *
 * Connection errors back off exponentially with jitter. "Offline" and "ended" are normal: poll for the next stream at
 * a steady rate instead of backing off. A connection that stays up for `stableMs` resets the backoff.
 */
export class Streamer {
  constructor({ uniqueId, openId = null, createConnection, sender, seen, logger = null, sleep = realSleep, random = Math.random,
    now = Date.now, forwardChat = 'commands', giftIdleMs = 10000, stableMs = 60000, offlinePollMs = 60000, silenceMs = 5 * 60000,
    backoff = {} }) {
    Object.assign(this, { uniqueId, openId, createConnection, sender, seen, logger, sleep, random, now, forwardChat, stableMs, offlinePollMs, silenceMs });
    this.backoff = new Backoff({ baseMs: 2000, capMs: 5 * 60000, random, ...backoff });
    this.gifts = new GiftStreaks({ emit: g => this.emitGift(g), idleMs: giftIdleMs, now });
    this.state = 'idle';
    this.roomId = null;
    this.liveRoom = null; // set while we know the stream is on, so an end is reported even if we only learn of it later
    this.since = now();
    this.lastError = null;
    this.counts = { chat: 0, commands: 0, gifts: 0, duplicates: 0, connects: 0 };
    this.abort = new AbortController();
    this.conn = null;
    this.running = null;
  }

  start() {
    if (this.running) return;
    this.running = this.run().catch(err => { this.setState('failed'); this.lastError = err.message; this.logger?.error('listener crashed', { uniqueId: this.uniqueId, error: err.message }); });
  }

  async stop() {
    this.abort.abort();
    try { await this.conn?.disconnect(); } catch { /* already closed */ }
    await this.running;
    this.gifts.flushAll();
    this.setState('stopped');
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.since = this.now();
    this.logger?.info('state', { uniqueId: this.uniqueId, state, roomId: this.roomId });
  }

  async run() {
    while (!this.abort.signal.aborted) {
      const outcome = await this.session();
      if (this.abort.signal.aborted || outcome === 'fatal') break;
      if (outcome === 'offline' || outcome === 'ended') {
        this.setState(outcome);
        await this.sleep(Math.floor(this.offlinePollMs * (0.75 + this.random() * 0.5)), this.abort.signal);
      } else {
        this.setState('backoff');
        await this.sleep(this.backoff.next(outcome === 'ratelimit' ? { minMs: 60000 } : {}), this.abort.signal);
      }
    }
    if (this.state !== 'failed') this.setState('stopped');
  }

  /** One connection from connect() to close. Returns why it ended: offline, ended, dropped, error, ratelimit or fatal. */
  async session() {
    this.setState('connecting');
    let conn, ended = false;
    try {
      conn = await this.createConnection(this.uniqueId);
      this.conn = conn;
      this.lastActivity = this.now();
      let closed;
      const closedPromise = new Promise(resolve => { closed = resolve; });
      conn.on(EV.CHAT, m => this.onChat(m));
      conn.on(EV.GIFT, m => this.onGift(m));
      conn.on(EV.STREAM_END, () => { ended = true; });
      conn.on(EV.DISCONNECTED, () => closed());
      conn.on(EV.DECODED, () => { this.lastActivity = this.now(); });
      // A listener is required: the connector only emits "error" when someone listens, and an unhandled one would throw.
      conn.on(EV.ERROR, ({ info, exception } = {}) => this.logger?.warn('connector error', { uniqueId: this.uniqueId, info, error: exception?.message }));

      // Stopping must not wait on a connect() that hangs.
      const stopped = new Promise((_, reject) => {
        if (this.abort.signal.aborted) return reject(Object.assign(new Error('stopped'), { stopped: true }));
        this.abort.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { stopped: true })), { once: true });
      });
      stopped.catch(() => {});
      const state = await Promise.race([conn.connect(), stopped]);
      this.roomId = state?.roomId ? String(state.roomId) : null;
      this.counts.connects++;
      const connectedAt = this.now();
      this.setState('live');
      this.liveRoom = { roomId: this.roomId };
      this.sendLive(true);

      if (this.abort.signal.aborted) { await conn.disconnect().catch(() => {}); this.gifts.flushAll(); return 'dropped'; }
      const watchdog = setInterval(() => {
        if (this.now() - this.lastActivity > this.silenceMs) {
          this.logger?.warn('no data, reconnecting', { uniqueId: this.uniqueId });
          conn.disconnect().catch(() => {});
        }
      }, Math.max(1000, Math.min(30000, this.silenceMs / 4)));
      watchdog.unref?.();
      const onAbort = () => conn.disconnect().catch(() => {});
      this.abort.signal.addEventListener('abort', onAbort, { once: true });
      await closedPromise;
      clearInterval(watchdog);
      this.abort.signal.removeEventListener('abort', onAbort);

      this.gifts.flushAll();
      if (this.now() - connectedAt >= this.stableMs) this.backoff.reset();
      if (ended) {
        this.sendLive(false);
        this.liveRoom = null;
        this.backoff.reset();
        return 'ended';
      }
      return 'dropped';
    } catch (err) {
      this.gifts.flushAll();
      if (err?.stopped) { conn?.disconnect?.().catch?.(() => {}); return 'dropped'; }
      this.lastError = err?.message ?? String(err);
      if (isOfflineError(err)) {
        // Not live. If we had seen it live, it ended while we were disconnected.
        if (this.liveRoom) { this.sendLive(false); this.liveRoom = null; }
        this.backoff.reset();
        return 'offline';
      }
      if (isFatalError(err)) { this.setState('failed'); this.logger?.error('invalid uniqueId', { uniqueId: this.uniqueId }); return 'fatal'; }
      // The connector can fail to find a room for a streamer who is simply not live. Ask it directly before backing off.
      if (!isRateLimitError(err) && await conn?.fetchIsLive?.().catch(() => undefined) === false) {
        if (this.liveRoom) { this.sendLive(false); this.liveRoom = null; }
        this.backoff.reset();
        return 'offline';
      }
      this.logger?.warn('connect failed', { uniqueId: this.uniqueId, error: this.lastError, attempt: this.backoff.attempt });
      return isRateLimitError(err) ? 'ratelimit' : 'error';
    } finally {
      this.conn = null;
    }
  }

  onChat(message) {
    this.lastActivity = this.now();
    const c = readChat(message, this.now());
    if (!c) return;
    this.counts.chat++;
    const command = isCommandChat(c.text);
    if (this.forwardChat === 'none' || (this.forwardChat === 'commands' && !command)) return;
    // Dedup by TikTok's message id, or a hash of type, user, content and timestamp.
    if (this.seen.seen(`${this.uniqueId}|chat|${c.msgId || contentKey('chat', c.user.userId, c.text, c.at)}`)) { this.counts.duplicates++; return; }
    if (command) this.counts.commands++;
    this.sender.enqueue(chatEnvelope(this.uniqueId, this.openId, c));
  }

  onGift(message) {
    this.lastActivity = this.now();
    const g = readGift(message, this.now());
    if (!g) return;
    const id = g.msgId || contentKey('gift', g.user.userId, g.giftId, g.groupId, g.at);
    if (this.seen.seen(`${this.uniqueId}|gift|${id}|${g.repeatCount}|${g.repeatEnd}`)) { this.counts.duplicates++; return; }
    this.gifts.push(g);
  }

  /** A finished gift or streak, ready to send. */
  emitGift(g) {
    const body = giftEnvelope(this.uniqueId, this.openId, g);
    // Second line of defence: the same streak or gift is never sent twice (e.g. a late end marker after an idle flush).
    if (this.seen.seen(`${this.uniqueId}|out|${body.content.event_id}`)) { this.counts.duplicates++; return; }
    this.counts.gifts++;
    this.sender.enqueue(body);
  }

  sendLive(isLive) {
    const body = liveEnvelope(this.uniqueId, this.openId, { isLive, roomId: this.liveRoom?.roomId ?? this.roomId, at: this.now() });
    if (this.seen.seen(`${this.uniqueId}|out|${body.content.event_id}`)) return;
    this.sender.enqueue(body);
  }

  status() {
    return {
      uniqueId: this.uniqueId, state: this.state, sinceMs: this.now() - this.since, roomId: this.roomId, hasOpenId: Boolean(this.openId),
      attempts: this.backoff.attempt, lastError: this.lastError, openStreaks: this.gifts.size, counts: { ...this.counts },
    };
  }
}
