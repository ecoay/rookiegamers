// Email through Resend (RESEND_API_KEY, a Cloudflare secret). The same key sends sign-in links
// (src/auth.js). With no key, nothing is sent and the caller carries on.

export const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,}$/i;

export async function sendEmail(env, { to, subject, text, html, from }) {
  if (!env.RESEND_API_KEY) return { sent: false, reason: 'RESEND_API_KEY is not set' };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: from || env.DEV_EMAIL_FROM || env.EMAIL_FROM || 'RookieGamers <login@rookiegamers.com>', to: [to], subject, text, html, reply_to: env.SUPPORT_EMAIL || 'support@rookiegamers.com' }),
  });
  if (!r.ok) { console.error('resend', r.status, await r.text().catch(() => '')); return { sent: false, reason: `Resend said ${r.status}` }; }
  return { sent: true };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The welcome email a player gets when they become a developer: set up payouts with Stripe, and
// what plays in their game while it's paired with advertisers (the cross-promo ad loop).
// existing: the one-time version for developers who joined before the email worked (admin send).
export function developerWelcome({ name, site, approved = false, storeShare = 90, adShare = 70, minimum = '$10', existing = false }) {
  const payouts = `${site}/dev/welcome#payouts`;
  const subject = existing ? 'Get paid on RookieGamers: set up payouts with Stripe' : 'Welcome to RookieGamers, developer';
  const intro = existing
    ? 'Payouts are open on RookieGamers. Set up your Stripe payout account so your store sales and ad revenue reach you.'
    : 'You\'re a developer now, so you can add games, make API keys and publish from your AI or the CLI.';
  const heading = existing ? `Set up your RookieGamers payouts, ${name}` : `Welcome to RookieGamers, ${name}`;
  const review = approved
    ? 'Your invite code means your games go live as soon as they pass the automatic checks.'
    : 'Your first game gets a quick review by the RookieGamers team. Once it\'s approved, your later games and updates go live straight away.';
  const publish = existing ? `Your developer page: ${site}/dev` : `4. Publish
${review}
Your developer page: ${site}/dev`;
  const text = `Hi ${name},

${existing ? intro : `Welcome to RookieGamers. ${intro}`}

1. Set up payouts with Stripe
RookieGamers pays you through Stripe. Set up your payout account here (Stripe asks for your ID and tax details; RookieGamers never sees your bank details):
${payouts}
You keep ${storeShare}% of store sales after Stripe's fee and tax, and ${adShare}% of ad revenue. Payouts go out on the 1st of each month once you have ${minimum} cleared.

2. Video ads take a moment to pair
If you allow video ads in your game, it takes a little while to pair your game with the right advertisers. Until then, the default ads are clips of other games on RookieGamers (cross-promotion), and your game's clips play in theirs, so you pick up players while paid ads are lined up. Add a gameplay clip to your game to get it into the rotation.

3. Tag your games
Give each game at least one tag. Tags help match the right advertisers to your game and tie its ad revenue to your account.

${publish}
SDK docs: ${site}/docs

Questions? Reply to this email.

The RookieGamers team`;
  const btn = (href, label) => `<a href="${esc(href)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#c8f53a;color:#101010;text-decoration:none;font-weight:700">${esc(label)}</a>`;
  const h = t => `<h2 style="margin:26px 0 8px;font-size:18px;color:#c8f53a">${t}</h2>`;
  const p = t => `<p style="margin:0 0 12px;line-height:1.55">${t}</p>`;
  const html = `<div style="background:#0b0b0b;padding:28px 16px;font-family:Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#f4f1ea">
<div style="max-width:560px;margin:0 auto;background:#141414;border:1px solid #2c2c2c;border-radius:12px;padding:28px">
<h1 style="margin:0 0 14px;font-size:26px;color:#f4f1ea">${esc(heading)}</h1>
${p(esc(intro))}
${h('1. Set up payouts with Stripe')}
${p('RookieGamers pays you through Stripe. Stripe asks for your ID and tax details; RookieGamers never sees your bank details.')}
<p style="margin:0 0 14px">${btn(payouts, 'Set up payouts')}</p>
<p style="margin:0 0 12px;line-height:1.55;color:#a9a6a0;font-size:14px">You keep ${storeShare}% of store sales after Stripe's fee and tax, and ${adShare}% of ad revenue. Payouts go out on the 1st of each month once you have ${esc(minimum)} cleared.</p>
${h('2. Video ads take a moment to pair')}
${p('If you allow video ads in your game, it takes a little while to pair your game with the right advertisers. Until then, the default ads are clips of other games on RookieGamers (cross-promotion), and your game\'s clips play in theirs, so you pick up players while paid ads are lined up. Add a gameplay clip to your game to get it into the rotation.')}
${h('3. Tag your games')}
${p('Give each game at least one tag. Tags help match the right advertisers to your game and tie its ad revenue to your account.')}
${existing ? '' : `${h('4. Publish')}
${p(esc(review))}`}
<p style="margin:0 0 12px">${btn(`${site}/dev`, 'Open your developer page')}</p>
<p style="margin:18px 0 0;color:#a9a6a0;font-size:14px">SDK docs: <a href="${esc(site)}/docs" style="color:#c8f53a">${esc(site.replace(/^https?:\/\//, ''))}/docs</a>. Questions? Reply to this email.</p>
</div></div>`;
  return { subject, text, html };
}
