// Big scores, short: 291K, 4.5M, 9.19T. Up to 9,999 a score is shown in full.
//
// Three significant digits, cut rather than rounded, so a board never shows more than a player
// has (999,999 is 999K, not 1M). Done on the digits of the number, not with division, so it is
// exact for every score up to Number.MAX_SAFE_INTEGER (9.00Qa).
//
// public/portal.js keeps a copy of this function for the live boards (it is a plain script, not a
// module); test/short.test.js checks the two agree.
const UNITS = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi'];

export function shortScore(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return '0';
  if (n < 0) return '-' + shortScore(-n);
  if (n < 10000) return n.toLocaleString('en-US');
  const s = String(n);
  const tier = Math.floor((s.length - 1) / 3);
  if (s.includes('e') || tier >= UNITS.length) return n.toExponential(2);
  const whole = s.length - tier * 3;
  const part = s.slice(whole, 3).replace(/0+$/, '');
  return s.slice(0, whole) + (part ? '.' + part : '') + UNITS[tier];
}

// The full number, for a title tooltip when the short one hides digits.
export const fullScore = value => Math.trunc(Number(value) || 0).toLocaleString('en-US');

// A score cell: the short number, with the full one on hover when they differ.
export function scoreHtml(value) {
  const short = shortScore(value), full = fullScore(value);
  return short === full ? short : `<span title="${full}">${short}</span>`;
}
