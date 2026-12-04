import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shortScore, fullScore, scoreHtml } from '../src/short.js';

const CASES = [
  [0, '0'], [7, '7'], [9999, '9,999'], [10000, '10K'], [12345, '12.3K'], [291439, '291K'],
  [999500, '999K'], [999999, '999K'], [1000000, '1M'], [4500000, '4.5M'], [1234567890, '1.23B'],
  [1e12, '1T'], [9190000000000, '9.19T'], [9199999999999, '9.19T'],
  [Number.MAX_SAFE_INTEGER, '9Qa'], [-1500, '-1,500'], [-25000, '-25K'], [12.9, '12'], [10000.7, '10K'],
  ['12345', '12.3K'], [NaN, '0'], [Infinity, '0'], [null, '0'],
];

test('shortScore: full below 10,000, then three digits cut (never rounded up) with a letter', () => {
  for (const [n, want] of CASES) assert.equal(shortScore(n), want, String(n));
});

test('scoreHtml: the full number on hover only when the short one hides digits', () => {
  assert.equal(scoreHtml(950), '950');
  assert.equal(scoreHtml(9999), '9,999');
  assert.equal(scoreHtml(9190000000000), '<span title="9,190,000,000,000">9.19T</span>');
  assert.equal(fullScore(Number.MAX_SAFE_INTEGER), '9,007,199,254,740,991');
});

test("the live boards' copy in public/portal.js matches src/short.js", () => {
  const src = readFileSync(new URL('../public/portal.js', import.meta.url), 'utf8');
  const units = src.match(/const UNITS = \[[^\]]*\];/);
  const fn = src.match(/function shortScore\(value\) \{[\s\S]*?\n  \}\n/);
  const html = src.match(/function scoreHtml\(value\) \{[\s\S]*?\n  \}\n/);
  assert.ok(units && fn && html, 'portal.js still has UNITS, shortScore and scoreHtml');
  const portal = new Function(`${units[0]}\n${fn[0]}\n${html[0]}\nreturn { shortScore, scoreHtml };`)();
  for (const [n] of CASES) {
    assert.equal(portal.shortScore(n), shortScore(n), String(n));
    assert.equal(portal.scoreHtml(n), scoreHtml(n), String(n));
  }
});
