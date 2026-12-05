// Rookie Gamers accounts for Buy Your Friends X players who never signed in here.
//
// It makes what an X sign-in makes (auth.js attachIdentity): a player named with the X @, an
// 'x' identity with their real X user id and @, and the 50 gems for linking X. Their first real
// sign-in with X then finds that identity and lands in this same account, and the sign-in
// refreshes the profile from X.
//
// The work is written as SQL with literal values, so the same text runs in the tests and through
// `wrangler d1 execute --remote --file`. Every statement checks first, so running it again
// changes nothing: an X id that already has an identity keeps its player, and no player is made
// for it. Read the mapping back afterwards with X_MAPPING_SQL.

import { GEMS } from './growth.js';

const X_ID = /^\d{1,25}$/;
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const PID = /^p[a-f0-9]{20}$/;

const q = v => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** Check one row: { xId, handle }. Throws on anything that isn't a real X id and @. */
export function checkRow(row) {
  const xId = String(row?.xId ?? '');
  const handle = String(row?.handle ?? '').replace(/^@/, '');
  if (!X_ID.test(xId)) throw new Error(`not an X user id: ${xId}`);
  if (!HANDLE.test(handle)) throw new Error(`not an X @: ${handle}`);
  return { xId, handle };
}

/**
 * SQL for each row. `newId` and `hue` are passed in so tests are repeatable; the CLI uses
 * newId from db.js and a random hue, like createPlayer.
 */
export function xBackfillSql(rows, { at, newId, hue = () => Math.floor(Math.random() * 360) }) {
  const seen = new Set();
  const out = [];
  for (const raw of rows) {
    const { xId, handle } = checkRow(raw);
    if (seen.has(xId)) throw new Error(`X id ${xId} is listed twice`);
    seen.add(xId);
    const pid = newId('p');
    if (!PID.test(pid)) throw new Error(`bad player id ${pid}`);
    const noIdentity = `NOT EXISTS (SELECT 1 FROM identities WHERE provider = 'x' AND subject = ${q(xId)})`;
    const madeHere = `EXISTS (SELECT 1 FROM players WHERE id = ${q(pid)})`;
    const profile = JSON.stringify({ name: null, handle, picture: null });
    out.push(
      `-- @${handle} (X ${xId})`,
      `INSERT INTO players (id, name, hue, email, gems, created_at, seen_at) SELECT ${q(pid)}, ${q(handle)}, ${hue()}, NULL, 0, ${at}, ${at} WHERE ${noIdentity};`,
      `INSERT INTO identities (provider, subject, player_id, profile, created_at) SELECT 'x', ${q(xId)}, ${q(pid)}, ${q(profile)}, ${at} WHERE ${madeHere} AND ${noIdentity};`,
      `INSERT OR IGNORE INTO gems (player_id, reason, ref, amount, at) SELECT ${q(pid)}, 'link', 'x', ${GEMS.link}, ${at} WHERE ${madeHere};`,
      `UPDATE players SET gems = (SELECT COALESCE(SUM(amount), 0) FROM gems WHERE player_id = ${q(pid)}) WHERE id = ${q(pid)};`,
    );
  }
  return out.join('\n') + '\n';
}

/** Which Rookie Gamers player each X id belongs to, for linking Buy Your Friends afterwards. */
export const X_MAPPING_SQL = `SELECT i.subject AS xId, i.player_id AS playerId, p.name AS name FROM identities i JOIN players p ON p.id = i.player_id WHERE i.provider = 'x' ORDER BY i.created_at`;
