/** Exponential backoff with full jitter: attempt n waits a random time in [0, min(cap, base * 2^n)], never under minMs. */
export function backoffDelay(attempt, { baseMs = 1000, capMs = 5 * 60000, minMs = 0, random = Math.random } = {}) {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.min(attempt, 30));
  return Math.max(minMs, Math.floor(random() * ceiling));
}

export class Backoff {
  constructor(options = {}) {
    this.options = options;
    this.attempt = 0;
  }
  /** The next wait; every call counts as one more failure. */
  next(overrides = {}) { return backoffDelay(this.attempt++, { ...this.options, ...overrides }); }
  reset() { this.attempt = 0; }
}

export const sleep = (ms, signal) => new Promise(resolve => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(done, ms);
  function done() { signal?.removeEventListener('abort', done); clearTimeout(timer); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});
