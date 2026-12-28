// D1 holds players, sign-in identities, sessions, games, plays, scores and the Hall of Fame.
// The schema is applied on first use, so a fresh database needs no migration step.

import { SEED_GAMES } from './catalog.js';
import { migrateMoney } from './money.js';
import { ICON, iconURI, refundRetired, keepWornRookie } from './icons.js';
import { FRAME } from './frames.js';
import { edgeCache, invalidateCache } from './cache.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS twitch_bot_authorizations (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS twitch_bot_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), user_id TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS twitch_bot_channels (id TEXT PRIMARY KEY, login TEXT, display_name TEXT,
    stream_title TEXT, game_slug TEXT, live INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0, last_live_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS twitch_bot_receipts (channel TEXT NOT NULL, message TEXT NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (channel, message))`,
  `CREATE INDEX IF NOT EXISTS twitch_bot_receipts_at ON twitch_bot_receipts(at)`,
  // Rookie Gamers Bot on Kick and TikTok (stream-bots.js): connect flows, sealed tokens, channels, receipts.
  `CREATE TABLE IF NOT EXISTS stream_bot_auth (hash TEXT PRIMARY KEY, platform TEXT NOT NULL, role TEXT NOT NULL,
    verifier TEXT, player TEXT, expected TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS stream_bot_tokens (platform TEXT NOT NULL, role TEXT NOT NULL, user_id TEXT NOT NULL,
    access TEXT NOT NULL, refresh TEXT, expires_at INTEGER NOT NULL, refresh_expires_at INTEGER, scope TEXT,
    updated_at INTEGER NOT NULL, PRIMARY KEY (platform, role, user_id))`,
  `CREATE TABLE IF NOT EXISTS stream_bot_channels (platform TEXT NOT NULL, id TEXT NOT NULL, player_id TEXT,
    live INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, id))`,
  `CREATE TABLE IF NOT EXISTS stream_bot_receipts (platform TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (platform, id))`,
  `CREATE INDEX IF NOT EXISTS stream_bot_receipts_at ON stream_bot_receipts(at)`,
  // TikTok LIVE feeds name people by handle and numeric id, not by Login Kit open_id. A viewer proves a handle is
  // theirs by typing a one-time code (made on their signed-in profile) in LIVE chat; the link maps it to their open_id.
  `CREATE TABLE IF NOT EXISTS stream_bot_tiktok_links (tiktok_user_id TEXT PRIMARY KEY, unique_id TEXT NOT NULL,
    open_id TEXT NOT NULL, player_id TEXT, created_at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS stream_bot_tiktok_links_handle ON stream_bot_tiktok_links(unique_id)`,
  `CREATE INDEX IF NOT EXISTS stream_bot_tiktok_links_open ON stream_bot_tiktok_links(open_id)`,
  `CREATE TABLE IF NOT EXISTS stream_bot_link_codes (hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, open_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS stream_bot_link_codes_player ON stream_bot_link_codes(player_id)`,
  `CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, hue INTEGER NOT NULL DEFAULT 0, email TEXT UNIQUE,
    xp INTEGER NOT NULL DEFAULT 0, title TEXT, adult_at INTEGER, gems INTEGER NOT NULL DEFAULT 0, referred_by TEXT, ref_paid INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL)`,
  // Gems: the portal's reward currency, for linking social accounts and bringing friends. One row per
  // reward; (player, reason, ref) is unique so each reward pays once. Gems are not money and never
  // turn into coin or cash.
  `CREATE TABLE IF NOT EXISTS gems (player_id TEXT NOT NULL, reason TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (player_id, reason, ref))`,
  `CREATE INDEX IF NOT EXISTS gems_reason ON gems(reason, at)`,
  // Share links (/s/<id>). Each one credits the player who shared it for visits and sign-ups.
  `CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, game TEXT NOT NULL, score INTEGER, room TEXT, text TEXT,
    clicks INTEGER NOT NULL DEFAULT 0, signups INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS shares_game ON shares(game, created_at)`,
  `CREATE INDEX IF NOT EXISTS shares_player ON shares(player_id, created_at)`,
  // The crypto layer is opt-in and 18+ only (players.adult_at set). Nothing here is needed to play.
  `CREATE TABLE IF NOT EXISTS wallets (player_id TEXT NOT NULL, chain TEXT NOT NULL, address TEXT NOT NULL, verified_at INTEGER NOT NULL,
    PRIMARY KEY (chain, address))`,
  `CREATE INDEX IF NOT EXISTS wallets_player ON wallets(player_id)`,
  // One row per way to sign in. provider is 'email' (subject = the address), 'scenespot', or a social
  // network such as 'google' or 'discord' (subject = that network's user id). Linking one is a new row.
  `CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL, player_id TEXT NOT NULL, profile TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL, PRIMARY KEY (provider, subject))`,
  `CREATE INDEX IF NOT EXISTS identities_player ON identities(player_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, player_id TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_player ON sessions(player_id)`,
  `CREATE TABLE IF NOT EXISTS login_tokens (token TEXT PRIMARY KEY, email TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL)`,
  // Signing keys for player tokens. Games verify tokens against /.well-known/jwks.json.
  `CREATE TABLE IF NOT EXISTS keys (kid TEXT PRIMARY KEY, private_jwk TEXT NOT NULL, public_jwk TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  // coin: the developer opted this game into the RookieGamers coin (Solana). Off by default, and
  // payout_wallet is where their coin share goes. Games with coin off sell for cash and ads only.
  // kind: 'hosted' (files in R2 under <slug>/) or 'linked' (url points at the game's own site).
  // origins: JSON list of origins the game runs on, for postMessage, CORS and the sign-in popup.
  // score_mode: 'best' keeps each player's best score; 'sum' adds up points (server reports only).
  `CREATE TABLE IF NOT EXISTS games (slug TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, url TEXT, origins TEXT NOT NULL DEFAULT '[]',
    developer TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', cover TEXT, color TEXT,
    devices TEXT NOT NULL DEFAULT 'both', multiplayer INTEGER NOT NULL DEFAULT 0, score_label TEXT NOT NULL DEFAULT 'Score',
    score_mode TEXT NOT NULL DEFAULT 'best', score_order TEXT NOT NULL DEFAULT 'desc', max_score INTEGER, key_hash TEXT,
    live INTEGER NOT NULL DEFAULT 1, owner_id TEXT, version TEXT, coin INTEGER NOT NULL DEFAULT 0, payout_wallet TEXT, released_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS games_owner ON games(owner_id)`,
  `CREATE INDEX IF NOT EXISTS games_live ON games(live)`,
  // Developers publish games. Anyone can become one; an invite code skips the first-game review.
  // Game studios: a name, logo, website and about text, shown on /studio/<slug> and on each of
  // their games' pages. A developer owns the studios they make; admins can edit any of them.
  // Slugs of deleted games stay with their developer (src/dev.js deleteGame).
  `CREATE TABLE IF NOT EXISTS deleted_games (slug TEXT PRIMARY KEY, owner_id TEXT, title TEXT, deleted_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS studios (slug TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT, logo TEXT, url TEXT, bio TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS studios_owner ON studios(owner_id)`,
  // A studio's team: RookieGamers players the studio picked, each with a role ("Lead artist").
  `CREATE TABLE IF NOT EXISTS studio_team (studio TEXT NOT NULL, player_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL, PRIMARY KEY (studio, player_id))`,
  `CREATE INDEX IF NOT EXISTS studio_team_player ON studio_team(player_id)`,
  `CREATE TABLE IF NOT EXISTS developers (player_id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS dev_invites (code TEXT PRIMARY KEY, note TEXT, used_by TEXT, created_at INTEGER NOT NULL)`,
  // API keys for the developer API, the CLI and the MCP server. Only the hash is stored.
  `CREATE TABLE IF NOT EXISTS dev_keys (hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, label TEXT NOT NULL, prefix TEXT NOT NULL,
    created_at INTEGER NOT NULL, used_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS dev_keys_player ON dev_keys(player_id)`,
  // Uploaded builds. Files live in R2 at <slug>/<version>/<path>; games.version is the live one.
  `CREATE TABLE IF NOT EXISTS builds (game TEXT NOT NULL, version TEXT NOT NULL, files INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
    entry TEXT NOT NULL DEFAULT 'index.html', created_at INTEGER NOT NULL, PRIMARY KEY (game, version))`,
  // One row per page load of a game. ref is the game that sent the player here (cross-promo).
  `CREATE TABLE IF NOT EXISTS plays (id TEXT PRIMARY KEY, game TEXT NOT NULL, player_id TEXT, ref TEXT, started_at INTEGER NOT NULL,
    ms INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL)`,
  // Covering indexes for plays: keep write amplification minimal while covering all hot reads.
  `CREATE INDEX IF NOT EXISTS plays_game_v2 ON plays(game, started_at, player_id, ms, last_at)`,
  `CREATE INDEX IF NOT EXISTS plays_player_game ON plays(player_id, game, last_at, ms, started_at)`,
  `CREATE INDEX IF NOT EXISTS plays_player_last ON plays(player_id, last_at, ms, game)`,
  // Covering index for recent-activity queries ordered by last_at DESC, and the daily XP cap index.
  `CREATE INDEX IF NOT EXISTS plays_last_at ON plays(last_at, game, player_id, started_at, ms)`,
  `CREATE INDEX IF NOT EXISTS plays_player_time_v2 ON plays(player_id, started_at, ms)`,
  // Pre-aggregated daily play rollups so engagement() reads tens of rows instead of scanning plays.
  `CREATE TABLE IF NOT EXISTS play_daily (day TEXT NOT NULL, game TEXT NOT NULL, plays INTEGER NOT NULL DEFAULT 0,
    players INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, game)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS play_daily_players (day TEXT NOT NULL, game TEXT NOT NULL, actor TEXT NOT NULL,
    PRIMARY KEY (day, game, actor)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS scores (game TEXT NOT NULL, month TEXT NOT NULL, player_id TEXT NOT NULL, score INTEGER NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (game, month, player_id))`,
  `CREATE INDEX IF NOT EXISTS scores_rank ON scores(game, month, score)`,
  // month = 'all' holds the all-time board.
  `CREATE TABLE IF NOT EXISTS hall (game TEXT NOT NULL, month TEXT NOT NULL, rank INTEGER NOT NULL, player_id TEXT NOT NULL, name TEXT NOT NULL,
    score INTEGER NOT NULL, PRIMARY KEY (game, month, rank))`,
  `CREATE INDEX IF NOT EXISTS hall_player ON hall(player_id)`,
  `CREATE TABLE IF NOT EXISTS titles (player_id TEXT NOT NULL, title TEXT NOT NULL, game TEXT, month TEXT, at INTEGER NOT NULL, PRIMARY KEY (player_id, title))`,
  // Profile icons a player owns. source: 'shop' (bought with gems), 'earned' (a milestone) or 'minted'.
  `CREATE TABLE IF NOT EXISTS icons_owned (player_id TEXT NOT NULL, icon TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (player_id, icon))`,
  // Icon frames a player owns (src/frames.js), same sources as icons.
  `CREATE TABLE IF NOT EXISTS frames_owned (player_id TEXT NOT NULL, frame TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (player_id, frame))`,
  // Cloud saves (src/saves.js): one JSON value per player, game and key, versioned.
  `CREATE TABLE IF NOT EXISTS saves (game TEXT NOT NULL, player_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (game, player_id, key))`,
  // Friends (src/friends.js). One row per pair, a < b. status 'pending' (requested_by asked) or 'accepted'.
  `CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, status TEXT NOT NULL, requested_by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (a, b))`,
  `CREATE INDEX IF NOT EXISTS friends_b ON friends(b)`,
  // A game's own XP for a player (rg.level), with today's totals for the daily caps.
  `CREATE TABLE IF NOT EXISTS game_xp (game TEXT NOT NULL, player_id TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, day TEXT, day_xp INTEGER NOT NULL DEFAULT 0, day_rg INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (game, player_id))`,
  // Hackathons (src/hackathons.js): entries are games; judges are players the admin picked; one vote
  // per player per entry (1-5 stars), track 'judge' or 'audience'. Times are ms; null = no limit.
  `CREATE TABLE IF NOT EXISTS hackathons (slug TEXT PRIMARY KEY, title TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '', prize TEXT NOT NULL DEFAULT '',
    vote_open INTEGER, vote_close INTEGER, published INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hackathon_entries (hackathon TEXT NOT NULL, game TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (hackathon, game))`,
  `CREATE TABLE IF NOT EXISTS hackathon_judges (hackathon TEXT NOT NULL, player_id TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (hackathon, player_id))`,
  `CREATE TABLE IF NOT EXISTS hackathon_votes (hackathon TEXT NOT NULL, game TEXT NOT NULL, player_id TEXT NOT NULL, track TEXT NOT NULL,
    stars INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (hackathon, game, player_id))`,
  // Community (src/community.js). Reviews: one 1-10 rating per player per game, with optional text.
  `CREATE TABLE IF NOT EXISTS reviews (game TEXT NOT NULL, player_id TEXT NOT NULL, score INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', reply TEXT,
    hidden_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (game, player_id))`,
  `CREATE INDEX IF NOT EXISTS reviews_player ON reviews(player_id)`,
  // Comments on a game page, one level of replies (parent). hidden_at: the developer or an admin hid it.
  `CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, game TEXT NOT NULL, player_id TEXT NOT NULL, parent TEXT, text TEXT NOT NULL,
    by_dev INTEGER NOT NULL DEFAULT 0, hidden_at INTEGER, hidden_by TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS comments_game ON comments(game, parent, created_at)`,
  `CREATE INDEX IF NOT EXISTS comments_player ON comments(player_id, created_at)`,
  // Bug reports and feedback from players, the developer's inbox. kind bug|feedback|idea, status new|seen|fixed|closed.
  `CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, game TEXT NOT NULL, player_id TEXT, kind TEXT NOT NULL, text TEXT NOT NULL,
    context TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'new', reply TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS feedback_game ON feedback(game, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS feedback_player ON feedback(player_id, game, created_at)`,
  // Find players: "looking for players" posts on multiplayer games, until a time.
  `CREATE TABLE IF NOT EXISTS lfg (game TEXT NOT NULL, player_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', room TEXT, until INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (game, player_id))`,
  `CREATE INDEX IF NOT EXISTS lfg_game ON lfg(game, until)`,
  // Match invites between friends (rg.match). status open|accepted|declined.
  `CREATE TABLE IF NOT EXISTS match_invites (id TEXT PRIMARY KEY, game TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, room TEXT, text TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS match_invites_to ON match_invites(to_id, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS match_invites_from ON match_invites(from_id, game, created_at)`,
  // Who is in a game right now (Find players, friends online).
  `CREATE INDEX IF NOT EXISTS plays_live ON plays(game, last_at)`,
  // Players who played a match together (rg.friends.met; src/social.js). One row per pair (a < b) and game.
  `CREATE TABLE IF NOT EXISTS encounters (a TEXT NOT NULL, b TEXT NOT NULL, game TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL, PRIMARY KEY (a, b, game))`,
  `CREATE INDEX IF NOT EXISTS encounters_b ON encounters(b, at)`,
  `CREATE INDEX IF NOT EXISTS encounters_a ON encounters(a, at)`,
  // Friend suggestions the player dismissed.
  `CREATE TABLE IF NOT EXISTS friend_hides (player_id TEXT NOT NULL, hidden_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (player_id, hidden_id))`,
  `CREATE TABLE IF NOT EXISTS submits (game TEXT NOT NULL, player_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (game, player_id))`,
];

// Columns added after a table first shipped. Each runs once; "duplicate column" means it's there.
const COLUMNS = [
  'ALTER TABLE players ADD COLUMN gems INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE players ADD COLUMN referred_by TEXT',
  'ALTER TABLE players ADD COLUMN ref_paid INTEGER NOT NULL DEFAULT 0',
  // wallet: 'none', 'optional' or 'required' (an onchain game). Unset means optional for coin games.
  'ALTER TABLE games ADD COLUMN wallet TEXT',
  // featured_at: set by the portal (admin) to feature a game at the top of the home page. Null is not featured.
  'ALTER TABLE games ADD COLUMN featured_at INTEGER',
  // icon: the profile icon the player picked (src/icons.js). Null shows their letter avatar.
  'ALTER TABLE players ADD COLUMN icon TEXT',
  // frame: the icon frame the player wears (src/frames.js). Null is no frame.
  'ALTER TABLE players ADD COLUMN frame TEXT',
  // The first-game review (src/dev.js). approved_at: when the portal approved a developer's first
  // game; from then on their games and updates go live after the automatic checks.
  'ALTER TABLE developers ADD COLUMN approved_at INTEGER',
  // review: null, 'pending', 'approved' or 'rejected'. review_version is the build waiting (hosted),
  // review_note the reason a game was turned down, review_at when it was sent in or decided.
  'ALTER TABLE games ADD COLUMN review TEXT',
  'ALTER TABLE games ADD COLUMN review_version TEXT',
  'ALTER TABLE games ADD COLUMN review_note TEXT',
  'ALTER TABLE games ADD COLUMN review_at INTEGER',
  // The game studio a game is credited to (studios.slug). Null shows only the developer name.
  'ALTER TABLE games ADD COLUMN studio TEXT',
  // links: JSON list of the studio's games off RookieGamers ({ title, url, blurb }), shown on its page.
  // domain: the studio's own domain (like fishtart.com), set by an admin once it is attached to this
  // Worker in Cloudflare; visiting it shows the studio page.
  "ALTER TABLE studios ADD COLUMN links TEXT NOT NULL DEFAULT '[]'",
  'ALTER TABLE studios ADD COLUMN domain TEXT',
  // social_accounts: the game is built on players' social accounts (like Buy Your Friends), so its
  // player tokens list the networks they linked (ids and handles only). Off by default.
  'ALTER TABLE games ADD COLUMN social_accounts INTEGER NOT NULL DEFAULT 0',
  // keep_open: unpublished hackathon entries stay playable after voting closes. Off: they close with
  // the voting, and only the entries the admin publishes (like the winners) stay on the site.
  'ALTER TABLE hackathons ADD COLUMN keep_open INTEGER NOT NULL DEFAULT 0',
  // Hackathons players propose (src/hackathons.js): submitted_by is the player, review is 'pending',
  // 'approved' or 'rejected' (null: made by an admin), review_note the reason it was turned down.
  'ALTER TABLE hackathons ADD COLUMN submitted_by TEXT',
  'ALTER TABLE hackathons ADD COLUMN review TEXT',
  'ALTER TABLE hackathons ADD COLUMN review_note TEXT',
  // Entries a developer sent in themselves wait as 'pending' until an admin approves them.
  "ALTER TABLE hackathon_entries ADD COLUMN status TEXT NOT NULL DEFAULT 'approved'",
  // submit_close: when developers stop entering games (voting can run on after it, until vote_close).
  'ALTER TABLE hackathons ADD COLUMN submit_close INTEGER',
  'ALTER TABLE hackathon_entries ADD COLUMN submitted_by TEXT',
  // The admin's call once voting closes: 1 = winner, 2 and 3 = runners-up, 4 = honorable mention.
  'ALTER TABLE hackathon_entries ADD COLUMN place INTEGER',
  // Studio outside links (src/dev.js linkAllowed). site_ok: an admin approved the studio's website as
  // its own (null: from before approvals; 0: waiting or refused). hidden_at: an admin took the studio
  // page down (data kept).
  'ALTER TABLE studios ADD COLUMN site_ok INTEGER',
  'ALTER TABLE studios ADD COLUMN hidden_at INTEGER',
  // Developer onboarding (src/dev.js becomeDeveloper). email: a contact address for developers whose
  // sign-in gave none (welcome and payout emails). welcomed_at: when the welcome email went out.
  'ALTER TABLE developers ADD COLUMN email TEXT',
  'ALTER TABLE developers ADD COLUMN welcomed_at INTEGER',
  // discoverable: the player shows in Find players on multiplayer games (strangers can see them there). On by default.
  'ALTER TABLE players ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 1',
];

export async function migrate(DB) {
  await DB.batch(SCHEMA.map(s => DB.prepare(s)));
  for (const c of COLUMNS) { try { await DB.prepare(c).run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } }
  await DB.prepare('CREATE INDEX IF NOT EXISTS players_referred ON players(referred_by)').run();
  await DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS studios_domain ON studios(domain)').run();
  // Drop superseded plays indexes so D1 doesn't maintain redundant copies on writes.
  for (const old of ['plays_game', 'plays_player', 'plays_recent', 'plays_player_time', 'plays_recent_v2']) {
    await DB.prepare(`DROP INDEX IF EXISTS ${old}`).run();
  }
  // One-time atomic backfill of play_daily rollups from historical plays rows.
  const backfilled = await DB.prepare("SELECT value FROM meta WHERE key = 'play_daily_backfill'").first();
  if (!backfilled) {
    await DB.batch([
      DB.prepare('DELETE FROM play_daily'),
      DB.prepare('DELETE FROM play_daily_players'),
      DB.prepare(`INSERT INTO play_daily (day, game, plays, players, ms)
        SELECT strftime('%Y-%m-%d', started_at / 1000, 'unixepoch') AS day, game, COUNT(*),
          COUNT(DISTINCT COALESCE(player_id, id)), COALESCE(SUM(ms), 0)
        FROM plays GROUP BY day, game`),
      DB.prepare(`INSERT OR IGNORE INTO play_daily_players (day, game, actor)
        SELECT DISTINCT strftime('%Y-%m-%d', started_at / 1000, 'unixepoch') AS day, game, player_id
        FROM plays WHERE player_id IS NOT NULL`),
      DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('play_daily_backfill', '1')"),
    ]);
  }
  await migrateMoney(DB);
  // Developers who already have a live game were approved before the review queue existed.
  await DB.prepare('UPDATE developers SET approved_at = created_at WHERE approved_at IS NULL AND player_id IN (SELECT owner_id FROM games WHERE live = 1 AND owner_id IS NOT NULL)').run();
  // Studios from before website approvals: a website is approved if the studio has a live game.
  await DB.prepare('UPDATE studios SET site_ok = CASE WHEN EXISTS (SELECT 1 FROM games g WHERE g.studio = studios.slug AND g.live = 1) THEN 1 ELSE 0 END WHERE site_ok IS NULL').run();
  await refundRetired(DB);
  await keepWornRookie(DB);
  // Everyone who joined through an invite is friends with the player who invited them.
  await DB.prepare(`INSERT OR IGNORE INTO friends (a, b, status, requested_by, at)
    SELECT MIN(id, referred_by), MAX(id, referred_by), 'accepted', referred_by, created_at FROM players WHERE referred_by IS NOT NULL AND referred_by != id`).run();
  // Hand of Nine moved from an uploaded build to a standalone site the portal links and frames.
  await DB.prepare("UPDATE games SET kind = 'linked', url = 'https://handofnine.com/', origins = '[\"https://handofnine.com\"]' WHERE slug = 'handofnine' AND kind = 'hosted'").run();
  const t = now();
  await DB.batch(SEED_GAMES.map(g => DB.prepare(
    `INSERT OR IGNORE INTO games (slug, title, kind, url, origins, developer, blurb, tags, color, devices, multiplayer, score_label, score_mode, score_order, max_score, live, social_accounts, released_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    g.slug, g.title, g.kind, g.url || null, JSON.stringify(g.origins || []), g.developer, g.blurb || '', JSON.stringify(g.tags || []), g.color || null,
    g.devices || 'both', g.multiplayer ? 1 : 0, g.score_label || 'Score', g.score_mode || 'best', g.score_order || 'desc', g.max_score ?? null, g.live === false || !g.url ? 0 : 1, g.social_accounts ? 1 : 0, t, t)));
}

// The schema is applied once per deploy, not on every new Worker instance. Each deploy has its own
// version id (CF_VERSION_METADATA); the first instance of a deploy migrates and records the id in
// the meta table, and later instances only read it back (one query instead of ~50).
// If migrating fails (a D1 hiccup), the site still serves as long as the database answers, and the
// next request tries again. Only a database that doesn't answer at all reads as offline.
export async function ensureSchema(DB, version) {
  if (version) {
    let row = null;
    try {
      row = await DB.prepare("SELECT value FROM meta WHERE key = 'schema'").first();
    } catch (e) {
      // Only treat a missing meta table (fresh database) as unmigrated; rethrow transient D1 errors
      // so throttling or network hiccups never trigger a full migration run.
      if (!/no such table/i.test(String(e && e.message))) throw e;
    }
    if (row && row.value === version) return;
  }
  await migrate(DB);
  if (version) {
    await DB.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
    await DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").bind(version).run();
  }
}

let ready = null;
export function db(env) {
  if (!env.DB) return null;
  if (!ready) ready = ensureSchema(env.DB, env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.id).catch(async e => {
    ready = null;
    console.error('migrate', e);
    await env.DB.prepare('SELECT 1').first();
  });
  return ready.then(() => env.DB);
}

export const now = () => Date.now();
export const DAY = 24 * 3600 * 1000;
export const dayKey = (t = now()) => new Date(t).toISOString().slice(0, 10);
export const monthKey = (t = now()) => new Date(t).toISOString().slice(0, 7);
export function prevMonth(m) { const [y, mo] = m.split('-').map(Number); return monthKey(Date.UTC(y, mo - 2, 15)); }
export function monthLabel(m) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, 15)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }); }
export const newId = (prefix, n = 20) => prefix + [...crypto.getRandomValues(new Uint8Array(n / 2))].map(b => b.toString(16).padStart(2, '0')).join('');
export async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export function safeJSON(s, fallback = {}) { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } }
export const cleanText = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

/* ---------- players ---------- */

export async function createPlayer(DB, { name, hue, email = null } = {}) {
  const id = newId('p');
  await DB.prepare('INSERT INTO players (id, name, hue, email, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, cleanText(name, 18) || 'rookie' + Math.floor(1000 + Math.random() * 9000), Number.isFinite(hue) ? hue : Math.floor(Math.random() * 360), email, now(), now()).run();
  return id;
}

export const getPlayer = (DB, id) => DB.prepare('SELECT * FROM players WHERE id = ?').bind(id).first();

// Portal level grows from playtime and scores in any game. Level n needs 50 * n * (n - 1) XP.
export const levelFor = xp => Math.floor((1 + Math.sqrt(1 + (8 * Math.max(0, xp)) / 100)) / 2);

export function publicPlayer(p) {
  if (!p) return null;
  return { id: p.id, name: p.name, hue: p.hue, avatar: avatarFor(p), frame: FRAME[p.frame] ? p.frame : null, level: levelFor(p.xp), xp: p.xp, title: p.title || null, guild: null, adult: !!p.adult_at };
}

// The player's chosen platform icon, or a generated letter avatar. Never a social media picture.
export function avatarFor(p) {
  if (p.icon && ICON[p.icon]) return iconURI(p.icon);
  const letter = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="hsl(${p.hue} 70% 55%)"/><text x="32" y="42" font-family="system-ui,sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="#fff">${letter.replace(/[<>&"]/g, '')}</text></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

/* ---------- games ---------- */

export function gameView(g) {
  if (!g) return null;
  return {
    slug: g.slug, title: g.title, kind: g.kind, url: g.url, origins: safeJSON(g.origins, []), developer: g.developer, blurb: g.blurb,
    tags: safeJSON(g.tags, []), cover: g.cover, color: g.color, devices: g.devices, multiplayer: !!g.multiplayer,
    studio: g.studio || null, scoreLabel: g.score_label, scoreMode: g.score_mode, scoreOrder: g.score_order, coin: !!g.coin, socialAccounts: !!g.social_accounts, wallet: g.wallet || (g.coin ? 'optional' : 'none'), featured: !!g.featured_at, releasedAt: g.released_at,
  };
}

// Where a game's cover image loads from: an https URL as given, or a file inside a hosted game's
// live build ("cover.png" → /hosted/<slug>/cover.png). Null shows the title card instead.
export function coverSrc(g) {
  const c = g && g.cover;
  if (!c) return null;
  if (/^https:\/\//.test(c)) return c;
  if (g.kind === 'hosted' && /^[A-Za-z0-9._\-/]{1,200}$/.test(c) && !c.includes('..')) return `/hosted/${g.slug}/${c.replace(/^\/+/, '')}`;
  return null;
}
// Covers and studio logos uploaded to the portal (/covers/<slug>/<id>.<ext>, /logos/...) can be
// fetched at a smaller width with ?w=<width>: the Worker resizes them once to WebP and keeps the
// copy (src/worker.js). Anything else (a developer's own URL, a GIF) is used as it is.
export const THUMB_WIDTHS = [64, 320, 640, 960];
const SIZED = /^(?:https:\/\/[^/]+)?\/(?:covers|logos)\/[a-z0-9-]{1,32}\/[a-z0-9]{12}\.(?:png|jpg|webp|avif)$/;
export const sizedSrc = (src, w) => (src && SIZED.test(src) ? `${src}?w=${w}` : src);
// src and srcset for an <img> of a cover: a 320 and a 640 copy, and the browser picks by layout.
export function coverImg(src) {
  if (!src || !SIZED.test(src)) return { src, srcset: '' };
  return { src: `${src}?w=640`, srcset: `${src}?w=320 320w, ${src}?w=640 640w` };
}
// The same as a full URL, for link previews and ads shown off the portal.
export const coverAbs = (site, g) => { const c = coverSrc(g); return c && c.startsWith('/') ? site + c : c; };

export const getGame = (DB, slug) => DB.prepare('SELECT * FROM games WHERE slug = ?').bind(slug).first();
// A game entered in a published hackathon can be played (from /play/<slug>) before it is published,
// until voting closes (or for good, if the hackathon keeps entries open).
// It stays off the catalog, search and sitemap. Hosted entries play their live build or, if they
// have none yet, their newest upload.
export async function inHackathon(DB, slug) {
  return !!await DB.prepare("SELECT 1 FROM hackathon_entries e JOIN hackathons h ON h.slug = e.hackathon WHERE e.game = ? AND e.status = 'approved' AND h.published = 1 AND (h.keep_open = 1 OR e.place IS NOT NULL OR h.vote_close IS NULL OR h.vote_close > ?) LIMIT 1").bind(slug, now()).first();
}
export async function playableGame(DB, slug) {
  const g = await getGame(DB, slug);
  if (!g) return null;
  if (g.live) return g;
  if (!await inHackathon(DB, slug)) return null;
  if (g.kind === 'hosted' && !g.version) g.version = (await DB.prepare('SELECT version FROM builds WHERE game = ? ORDER BY created_at DESC LIMIT 1').bind(slug).first())?.version || null;
  return { ...g, hackathonOnly: true };
}
const LIVE_GAMES_TTL = 300;
export async function liveGames(DB, ctx = null) {
  return edgeCache(DB, 'live-games', LIVE_GAMES_TTL, async () => (await DB.prepare('SELECT * FROM games WHERE live = 1').all()).results, ctx);
}
export function invalidateGamesCache(DB, ctx = null) {
  return invalidateCache(DB, ['live-games'], ctx);
}
