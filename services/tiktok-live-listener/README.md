# TikTok LIVE listener

A small standalone Node service that listens to a streamer's TikTok LIVE chat and gifts and forwards them, signed, to Rookie Gamers at `POST ${RG_PORTAL}/api/tiktok-bot/events`. It needs a long-lived connection, so it cannot run in the Worker.

> **Unofficial.** It uses [`tiktok-live-connector`](https://github.com/zerodytrash/TikTok-Live-Connector) 2.5.0, which reverse engineers TikTok's webcast service. That is against TikTok's Terms of Service, it can break at any time, its own README says it is not production ready, and it is AGPL-3.0-only. Bruce accepted the breakage risk. TikTok has no official LIVE chat or gift API.

## How it works
- `POST /streamers/:uniqueId/start` connects to that streamer's LIVE (or set `STREAMERS` to autostart). Offline or ended streams are polled every `OFFLINE_POLL_MS`; connection errors back off exponentially with jitter.
- Forwards: live start/end, gifts (a streak is sent once, at `repeatEnd` or after `GIFT_STREAK_IDLE_MS` of quiet, with the final count) and command chat (`!addme`, `!snipeme`, `!pumpme`, `!link CODE`; `FORWARD_CHAT=all` sends all chat).
- Signature: `TikTok-Signature: t=<unix seconds>,s=<hex HMAC-SHA256 of "<t>.<raw body>">` keyed with `TIKTOK_LIVE_SECRET`, signed fresh on every attempt. Failed POSTs retry (bounded) on network errors, 408, 429 and 5xx; other 4xx are dropped.
- Dedup: TikTok msgId (or a hash of type, user, content, time) in a bounded LRU with a TTL, plus a stable `content.event_id` the receiver dedups on.
- Identity: each event carries the streamer's `user_unique_id` and, per user, `tiktok_user_id`, `unique_id` and `display_name`. Viewers link their handle by typing `!link CODE` in LIVE chat, with the code from "Get my link code" on their Rookie Gamers profile. A streamer does the same in their own chat (or pass `{"openId": "..."}` when starting). Unlinked viewers are told how to link and nothing is relayed.
- Replies from the receiver are only logged: TikTok has no documented way to post in LIVE chat.

## Environment variables (names only)
| Name | Required | Notes |
| --- | --- | --- |
| `TIKTOK_LIVE_SECRET` | yes | Same value as the `rookiegamers` Worker secret |
| `LISTENER_ADMIN_TOKEN` | yes | 16+ characters; bearer token for the control API |
| `RG_PORTAL` | no | Default `https://rookiegamers.com` (https only; http allowed for localhost) |
| `STREAMERS` | no | Comma-separated uniqueIds to autostart (state is in memory, so this restores them after a restart) |
| `EULER_SIGN_API_KEY` | no | Euler Stream sign key used by the connector |
| `PORT`, `HOST` | no | Default 8080, 0.0.0.0 |
| `FORWARD_CHAT` | no | `commands` (default), `all`, `none` |
| Tuning | no | `MAX_STREAMERS`, `RECONNECT_BASE_MS`, `RECONNECT_CAP_MS`, `OFFLINE_POLL_MS`, `STABLE_MS`, `SILENCE_RECONNECT_MS`, `GIFT_STREAK_IDLE_MS`, `DEDUP_MAX`, `DEDUP_TTL_MS`, `POST_QUEUE_MAX`, `POST_MAX_ATTEMPTS`, `POST_CONCURRENCY`, `SHUTDOWN_DRAIN_MS` |

## Control API
`GET /healthz` is open. Everything else needs `Authorization: Bearer $LISTENER_ADMIN_TOKEN`: `GET /status`, `GET /streamers`, `POST /streamers/:uniqueId/start`, `POST /streamers/:uniqueId/stop`.

## Run
```sh
cd services/tiktok-live-listener
npm ci
TIKTOK_LIVE_SECRET=... LISTENER_ADMIN_TOKEN=... npm start   # or: docker build -t tiktok-live-listener . && docker run --env-file .env -p 8080:8080 tiktok-live-listener
npm test
```

## Hosting (not deployed by this PR)
Run one instance only (state is in memory), always on, with outbound internet.
- **Fly.io:** `fly launch --no-deploy` in this folder, `fly secrets set TIKTOK_LIVE_SECRET=... LISTENER_ADMIN_TOKEN=...`, one machine, `auto_stop_machines = false`, internal port 8080, health check `/healthz`.
- **Railway:** deploy this folder from its Dockerfile, add the variables above, one replica.
- **VPS or the box:** `docker run -d --restart unless-stopped --env-file .env -p 127.0.0.1:8080:8080 ...` behind HTTPS if the control API is exposed, or `node src/index.js` under systemd/pm2.
