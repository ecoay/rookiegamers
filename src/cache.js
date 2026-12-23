// Shared Cloudflare Cache API (caches.default) + per-DB isolate memo for hot public reads.
// Safe in tests and local environments where globalThis.caches is undefined.
// Never pass user-specific or private data into edgeCache.

const CACHE_ORIGIN = 'https://rookiegamers.internal/cache/v1/';
const memos = new WeakMap();
const inflight = new WeakMap();

const mapFor = (wm, db) => {
  let m = wm.get(db);
  if (!m) { m = new Map(); wm.set(db, m); }
  return m;
};

const cacheUrl = key => CACHE_ORIGIN + encodeURIComponent(key);

/**
 * Read-through cache backed by an isolate memo (keyed by DB instance) and Cloudflare's
 * shared edge cache (caches.default). Concurrent misses on the same key share one fetch.
 * When caches.default is unavailable (e.g. unit tests), only entries with memoWithoutEdge: true
 * keep an isolate memo, so direct SQL fixtures in tests remain immediately visible.
 */
export async function edgeCache(DB, key, ttlSeconds, fn, ctx = null, { memoWithoutEdge = false } = {}) {
  const cache = globalThis.caches?.default;
  const useMemo = !!cache || memoWithoutEdge;
  const ttlMs = Math.max(1, ttlSeconds) * 1000;
  const memo = useMemo ? mapFor(memos, DB) : null;
  if (memo) {
    const hit = memo.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
  }

  const pending = mapFor(inflight, DB);
  if (pending.has(key)) return pending.get(key);

  const run = (async () => {
    const url = cacheUrl(key);
    if (cache) {
      try {
        const res = await cache.match(url);
        if (res) {
          const value = await res.json();
          // Short isolate memo on edge-cache hit so invalidations propagate quickly.
          if (memo) memo.set(key, { value, until: Date.now() + Math.min(ttlMs, 15000) });
          return value;
        }
      } catch { /* fall through to D1 */ }
    }
    const value = await fn();
    if (memo) memo.set(key, { value, until: Date.now() + (cache ? Math.min(ttlMs, 15000) : ttlMs) });
    if (cache) {
      const put = cache.put(url, new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=' + Math.max(1, Math.floor(ttlSeconds)) },
      })).catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(put);
      else await put;
    }
    return value;
  })();

  pending.set(key, run);
  try {
    return await run;
  } finally {
    if (pending.get(key) === run) pending.delete(key);
  }
}

/**
 * Remove one or more keys from the isolate memo and Cloudflare's shared edge cache.
 */
export async function invalidateCache(DB, keys, ctx = null) {
  const list = Array.isArray(keys) ? keys : [keys];
  const memo = DB && memos.get(DB);
  const pending = DB && inflight.get(DB);
  for (const k of list) {
    if (memo) memo.delete(k);
    if (pending) pending.delete(k);
  }
  const cache = globalThis.caches?.default;
  if (!cache || !list.length) return;
  const del = Promise.all(list.map(k => cache.delete(cacheUrl(k)).catch(() => {})));
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(del);
  else await del;
}

/** Clear isolate cache for a DB instance (mainly for tests). */
export function clearLocalCache(DB) {
  if (DB) { memos.delete(DB); inflight.delete(DB); }
}
