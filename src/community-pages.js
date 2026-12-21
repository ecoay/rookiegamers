// The community parts of /play/<slug>: the Rookie Score block with reviews and comments under the
// game, the bug report and feedback dialog, and the Find players panel for multiplayer games.
// public/community.js runs them; public/site.css styles them (.cmty, .fp, dialog.fb).

import { REVIEW_PLAY_MS, GG_AT, AWARD_MIN } from './community.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const avatar = p => `<span class="av${p.frame ? ` fr-${esc(p.frame)}` : ''}"><img src="${esc(p.avatar)}" alt=""></span>`;
const when = t => new Date(t).toISOString().slice(0, 10);
const who = p => `<a class="cwho" href="/u/${esc(p.id)}">${avatar(p)}<b>${esc(p.name)}</b><small class="muted">Lv ${p.level}</small></a>`;

// The award statue for a tier; silver and gold reuse the bronze art with a tint until their art exists.
export const awardImg = (award, size = 88) => award ? `<img class="award aw-${esc(award.id)}" src="/img/awards/rookie-astronaut.webp" width="${size}" height="${size}" alt="${esc(award.name)} award" title="${esc(award.name)}: ${AWARD_MIN}+ ratings and a high Rookie Meter">` : '';

export function scoreBadge(summary) {
  if (!summary.count) return '<div class="rmeter none"><b>New</b><span>No ratings yet</span></div>';
  return `<div class="rmeter ${summary.verdict === 'GG' ? 'gg' : 'mid'}"><b>${summary.meter}%</b><span>Rookie Meter · ${summary.verdict}</span></div>
<div class="ravg"><b>${summary.average}</b><span>/10 average · ${summary.count.toLocaleString('en-US')} rating${summary.count === 1 ? '' : 's'}</span></div>`;
}

const reviewItem = (r, mod) => `<li class="rv" data-player="${esc(r.player.id)}">${who(r.player)}<span class="rsc ${r.gg ? 'gg' : 'mid'}">${r.score}/10 · ${r.gg ? 'GG' : 'Mid'}</span>
${r.text ? `<p>${esc(r.text)}</p>` : ''}<small class="muted">${when(r.at)}</small>${mod ? ` <button class="lnk" type="button" data-hide-review="${esc(r.player.id)}">Hide</button>` : ''}</li>`;

const commentItem = (c, meId, mod, reply = false) => `<li class="cm${c.developer ? ' dev' : ''}" data-c="${esc(c.id)}">${who(c.player)}${c.developer ? '<span class="pill">Developer</span>' : ''}<small class="muted">${when(c.at)}</small>
<p>${esc(c.text)}</p><div class="cacts">${!reply && meId ? `<button class="lnk" type="button" data-reply="${esc(c.id)}">Reply</button>` : ''}${meId && c.player.id === meId ? `<button class="lnk" type="button" data-del-c="${esc(c.id)}">Delete</button>` : mod ? `<button class="lnk" type="button" data-hide-c="${esc(c.id)}">Hide</button>` : ''}</div>
${reply ? '' : `<ul class="replies">${(c.replies || []).map(r => commentItem(r, meId, mod, true)).join('')}</ul>`}</li>`;

// Under the game: score, the rate form, then Reviews and Comments tabs.
export function communityBlock({ g, summary, reviews, comments, me, mine, playedMs, mod }) {
  const canRate = me && g.owner_id !== me.id;
  const enough = playedMs >= REVIEW_PLAY_MS;
  const rate = !me ? `<p class="muted small"><a href="/signin?next=${encodeURIComponent('/play/' + g.slug + '#community')}">Sign in</a> and play ${REVIEW_PLAY_MS / 60000} minutes to rate it.</p>`
    : !canRate ? '<p class="muted small">This is your game: players rate it here.</p>'
      : `<form class="rate" id="rateForm"><div class="r10" role="radiogroup" aria-label="Your rating, 1 to 10">${Array.from({ length: 10 }, (_, i) => i + 1).map(n => `<button type="button" role="radio" aria-checked="${mine && mine.score === n}" data-s="${n}" class="${n >= GG_AT ? 'hi' : ''}">${n}</button>`).join('')}</div>
<textarea name="text" rows="2" maxlength="1000" placeholder="Say why (optional)">${esc(mine ? mine.text : '')}</textarea>
<div class="acts"><button class="btn small" type="submit">${mine ? 'Update rating' : 'Rate it'}</button>${mine ? '<button class="btn ghost small" type="button" id="rateDel">Remove</button>' : ''}<span class="muted small">${enough ? `${GG_AT} or more counts as GG.` : `You can rate it after ${REVIEW_PLAY_MS / 60000} minutes of play.`}</span></div><div class="msg" role="status"></div></form>`;
  const meId = me ? me.id : null;
  return `<section class="cmty" id="community" aria-label="Rookie Score, reviews and comments">
<div class="rhead">${awardImg(summary.award)}<div class="rnums">${scoreBadge(summary)}</div></div>
${rate}
<div class="tabs ctabs" role="tablist"><button type="button" role="tab" aria-selected="true" data-tab="reviews">Reviews<span>${summary.count}</span></button><button type="button" role="tab" aria-selected="false" data-tab="comments">Comments<span>${comments.length}${comments.length >= 30 ? '+' : ''}</span></button></div>
<div data-pane="reviews">${reviews.length ? `<ul class="rvs" id="rvList">${reviews.map(r => reviewItem(r, mod)).join('')}</ul>${reviews.length >= 20 ? '<button class="btn ghost small" type="button" id="rvMore">More reviews</button>' : ''}` : '<p class="muted">No reviews yet. Be the first.</p>'}</div>
<div data-pane="comments" hidden>${me ? `<form class="cform" id="cForm"><textarea name="text" rows="2" maxlength="500" required placeholder="Say something about ${esc(g.title)}"></textarea><input type="hidden" name="parent"><div class="acts"><button class="btn small" type="submit">Post</button><span class="replying muted small" hidden></span><span class="msg" role="status"></span></div></form>` : `<p class="muted small"><a href="/signin?next=${encodeURIComponent('/play/' + g.slug + '#community')}">Sign in</a> to comment.</p>`}
<ul class="cms" id="cList">${comments.map(c => commentItem(c, meId, mod)).join('')}</ul>${comments.length ? '' : '<p class="muted" id="cNone">No comments yet.</p>'}${comments.length >= 30 ? '<button class="btn ghost small" type="button" id="cMore">Older comments</button>' : ''}</div>
</section>`;
}

export const feedbackButton = '<button class="btn ghost small" id="fbBtn" type="button" title="Report a bug or send the developer feedback">Report a bug</button>';

export const feedbackDialog = (g, me) => `<dialog class="signin fb" id="fbDlg"><h3 style="margin-top:0">Report a bug or send feedback</h3>
${me ? `<form id="fbForm" class="form"><div class="kinds" role="radiogroup" aria-label="What is it"><label><input type="radio" name="kind" value="bug" checked> Bug</label><label><input type="radio" name="kind" value="feedback"> Feedback</label><label><input type="radio" name="kind" value="idea"> Idea</label></div>
<textarea name="text" rows="5" maxlength="2000" required placeholder="What happened? What did you expect? Steps help the developer fix it."></textarea>
<p class="muted small">It goes straight to the developer of ${esc(g.title)}. Your browser and screen size are added so they can fix it.</p>
<div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost small" type="button" id="fbClose">Cancel</button><button class="btn small" type="submit">Send</button></div><div class="msg" role="status"></div></form>
<div id="fbMine"></div>` : `<p class="muted">Sign in so the developer can follow up with you.</p><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost small" type="button" id="fbClose">Cancel</button><a class="btn small" href="/signin?next=${encodeURIComponent('/play/' + g.slug + '#feedback')}">Sign in</a></div>`}</dialog>`;

// Filled in by public/community.js from /api/games/<slug>/players.
export const findPlayersPanel = g => g.multiplayer ? `<div class="panel fp" id="findPlayers"><h3>Find players <button class="lnk" type="button" id="fpRefresh" aria-label="Refresh">Refresh</button></h3><div id="fpBody"><p class="muted small">Loading...</p></div></div>` : '';
