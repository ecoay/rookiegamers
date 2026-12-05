// Writes the SQL that gives Buy Your Friends X players their Rookie Gamers accounts (src/x-backfill.js).
//   node scripts/x-backfill.mjs rows.json > x-backfill.sql
//   npx wrangler d1 execute rookiegamers --remote --file x-backfill.sql
// rows.json is [{ "xId": "123", "handle": "name" }, ...], from the Buy Your Friends plan
// (scripts/rg-backfill.ts there). Safe to run again: X ids that already have an account are left alone.
import { readFileSync } from 'node:fs';
import { newId, now } from '../src/db.js';
import { xBackfillSql } from '../src/x-backfill.js';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/x-backfill.mjs rows.json'); process.exit(2); }
process.stdout.write(xBackfillSql(JSON.parse(readFileSync(file, 'utf8')), { at: now(), newId }));
