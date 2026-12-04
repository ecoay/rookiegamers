/**
 * Counts gift streaks once. TikTok sends a streakable gift (type 1) again and again with a growing repeatCount and
 * then once more with repeatEnd. This holds the running total and emits ONE gift at repeatEnd, with the final count.
 * If the end message never comes, the streak is emitted after `idleMs` of quiet with the last count. Gifts that can't
 * streak are emitted at once. A late repeatEnd for a streak that was already emitted is ignored.
 */
export class GiftStreaks {
  constructor({ emit, idleMs = 10000, maxOpen = 2000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.emit = emit;
    this.idleMs = idleMs;
    this.maxOpen = maxOpen;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.open = new Map(); // key -> { gift, count, timer }
    this.closed = new Map(); // key -> closedAt, to ignore a late repeatEnd
  }

  push(g) {
    if (!g.streakable) return this.emit({ ...g, repeatCount: g.repeatCount, startedAt: g.at, streakEnd: true });
    const key = `${g.user.userId}|${g.giftId}|${g.groupId || '-'}`;
    const cur = this.open.get(key);
    if (g.repeatEnd) {
      if (!cur) {
        // Already emitted by the idle timer: this is just its end marker. Otherwise a single-tap streak that only
        // ever sent the end message.
        if (this.wasClosed(key)) return;
        return this.finish(key, { gift: g, count: g.repeatCount, startedAt: g.at });
      }
      cur.count = Math.max(cur.count, g.repeatCount);
      return this.finish(key, cur);
    }
    if (cur) {
      this.clearTimer(cur.timer);
      cur.count = Math.max(cur.count, g.repeatCount);
    } else {
      this.open.set(key, { gift: g, count: g.repeatCount, startedAt: g.at, timer: null });
      while (this.open.size > this.maxOpen) this.finish(this.open.keys().next().value, this.open.values().next().value);
    }
    const entry = this.open.get(key);
    entry.timer = this.setTimer(() => this.finish(key, entry), this.idleMs);
    entry.timer?.unref?.();
  }

  finish(key, entry) {
    this.clearTimer(entry.timer);
    this.open.delete(key);
    this.closed.delete(key);
    this.closed.set(key, this.now());
    while (this.closed.size > this.maxOpen * 2) this.closed.delete(this.closed.keys().next().value);
    this.emit({ ...entry.gift, repeatCount: entry.count, startedAt: entry.startedAt, streakEnd: true });
  }

  wasClosed(key) {
    const at = this.closed.get(key);
    return at !== undefined && this.now() - at < Math.max(60000, this.idleMs * 3);
  }

  /** Emit every open streak with its running total (the connection closed, so no end message is coming). */
  flushAll() {
    for (const [key, entry] of [...this.open]) this.finish(key, entry);
  }

  get size() { return this.open.size; }
}
