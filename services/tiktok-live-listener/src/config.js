const int = (env, name, fallback, { min = 0, max = Infinity } = {}) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
};

/** Reads and checks the environment. Throws a message naming the variable (never its value). */
export function loadConfig(env = process.env) {
  const secret = env.TIKTOK_LIVE_SECRET;
  if (!secret) throw new Error('TIKTOK_LIVE_SECRET is required (the same value as the rookiegamers Worker secret)');
  const adminToken = env.LISTENER_ADMIN_TOKEN;
  if (!adminToken || adminToken.length < 16) throw new Error('LISTENER_ADMIN_TOKEN is required and must be at least 16 characters');

  const portal = (env.RG_PORTAL || 'https://rookiegamers.com').replace(/\/+$/, '');
  let url;
  try { url = new URL(portal); } catch { throw new Error('RG_PORTAL must be a URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('RG_PORTAL must be https (http is only allowed for localhost)');

  const forwardChat = env.FORWARD_CHAT || 'commands';
  if (!['commands', 'all', 'none'].includes(forwardChat)) throw new Error('FORWARD_CHAT must be commands, all or none');

  return {
    portal, secret, adminToken, forwardChat,
    port: int(env, 'PORT', 8080, { min: 1, max: 65535 }),
    host: env.HOST || '0.0.0.0',
    streamers: (env.STREAMERS || '').split(',').map(s => s.trim()).filter(Boolean),
    signApiKey: env.EULER_SIGN_API_KEY || undefined,
    maxStreamers: int(env, 'MAX_STREAMERS', 25, { min: 1, max: 1000 }),
    reconnectBaseMs: int(env, 'RECONNECT_BASE_MS', 2000, { min: 100 }),
    reconnectCapMs: int(env, 'RECONNECT_CAP_MS', 5 * 60000, { min: 1000 }),
    offlinePollMs: int(env, 'OFFLINE_POLL_MS', 60000, { min: 30000 }), // the connector itself advises 30 s or more
    stableMs: int(env, 'STABLE_MS', 60000, { min: 0 }),
    silenceMs: int(env, 'SILENCE_RECONNECT_MS', 5 * 60000, { min: 10000 }),
    giftIdleMs: int(env, 'GIFT_STREAK_IDLE_MS', 10000, { min: 1000 }),
    dedupMax: int(env, 'DEDUP_MAX', 20000, { min: 100 }),
    dedupTtlMs: int(env, 'DEDUP_TTL_MS', 10 * 60000, { min: 1000 }),
    maxQueue: int(env, 'POST_QUEUE_MAX', 1000, { min: 10 }),
    maxAttempts: int(env, 'POST_MAX_ATTEMPTS', 6, { min: 1, max: 20 }),
    concurrency: int(env, 'POST_CONCURRENCY', 4, { min: 1, max: 32 }),
    drainMs: int(env, 'SHUTDOWN_DRAIN_MS', 10000, { min: 0 }),
  };
}
