import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = s => createHash('sha256').update(String(s)).digest();
/** Compare in constant time, whatever the lengths. */
export const tokenMatches = (given, expected) => timingSafeEqual(digest(given), digest(expected));

const send = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
};

async function readJson(req, max = 4096) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

/**
 * The control API. /healthz is open (for the host's health check); everything else needs
 * "Authorization: Bearer <LISTENER_ADMIN_TOKEN>".
 *   GET  /healthz                      -> { ok: true }
 *   GET  /status                       -> streamers, sender and dedup counters
 *   GET  /streamers                    -> the streamers being listened to
 *   POST /streamers/:uniqueId/start    -> optional JSON { "openId": "..." }; starts (or keeps) the listener
 *   POST /streamers/:uniqueId/stop     -> stops it
 */
export function createControlServer({ manager, adminToken }) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://listener');
      if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) return send(res, 200, { ok: true });
      const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
      if (!m || !tokenMatches(m[1], adminToken)) return send(res, 401, { error: 'Unauthorized' });
      if (url.pathname === '/status' && req.method === 'GET') return send(res, 200, manager.status());
      if (url.pathname === '/streamers' && req.method === 'GET') return send(res, 200, { streamers: manager.list() });
      const s = /^\/streamers\/([^/]+)\/(start|stop)$/.exec(url.pathname);
      if (s && req.method === 'POST') {
        const id = decodeURIComponent(s[1]);
        if (s[2] === 'start') {
          const body = await readJson(req);
          const openId = typeof body.openId === 'string' && body.openId.length <= 128 && !/[\u0000-\u001f\u007f]/.test(body.openId) ? body.openId : null;
          const { created, status } = manager.start(id, { openId });
          return send(res, created ? 202 : 200, status);
        }
        const status = await manager.stop(id);
        return status ? send(res, 200, status) : send(res, 404, { error: 'Not listening to that streamer' });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, err.status || 500, { error: err.status ? err.message : 'Internal error' });
    }
  });
}
