// Turns what we know about an account into plain-language reasons to unfollow.
// These are hints, not verdicts. Every number here is safe to tweak.
export const DAY = 864e5;
export const SUGGEST_AT = 40;
export const KINDS = { inactive: 'Inactive', bot: 'Bot-like', noisy: 'Very noisy', gone: 'Unavailable' };

export function perDay(p, now = Date.now()) {
  if (p.tw == null || !p.cr) return null;
  return p.tw / Math.max(1, (now - p.cr) / DAY);
}

export function ago(ts, now = Date.now()) {
  const d = Math.max(0, Math.floor((now - ts) / DAY));
  if (d < 1) return 'today';
  if (d < 45) return d === 1 ? '1 day ago' : `${d} days ago`;
  if (d < 700) return `${Math.round(d / 30.4)} months ago`;
  return `${(d / 365.25).toFixed(1).replace('.0', '')} years ago`;
}

export function assess(p, now = Date.now()) {
  const s = { inactive: 0, bot: 0, noisy: 0, gone: 0 };
  const reasons = [];
  const add = (kind, pts, text) => { s[kind] += pts; reasons.push({ kind, pts, text }); };
  const age = p.cr ? (now - p.cr) / DAY : null;
  const rate = perDay(p, now);

  if (p.un) add('gone', 90, 'Account is suspended or deleted');

  // --- Inactive ---
  if (p.lp) {
    const d = (now - p.lp) / DAY;
    const pts = d > 730 ? 85 : d > 365 ? 70 : d > 180 ? 50 : d > 90 ? 25 : 0;
    // A sighting may be old news: only trust it as "last" if we looked at the profile.
    if (pts && p.ck) add('inactive', pts, `Last posted ${ago(p.lp, now)}`);
  } else if (p.tw === 0) {
    add('inactive', 60, 'Has never posted');
  } else if (p.ck && !p.un && !p.pr) {
    add('inactive', 45, 'No posts visible on their profile');
  }
  if (!s.inactive && p.twc && p.seen - p.twc.at > 60 * DAY && !(p.lp > now - 60 * DAY)) {
    add('inactive', 50, `Post count hasn't changed in ${Math.floor((p.seen - p.twc.at) / DAY)} days`);
  }
  if (!s.inactive && !p.lp && rate != null && age > 730 && rate < 1 / 30) {
    add('inactive', 25, 'Averages under one post a month');
  }

  // --- Bot-like: one clue means little, several together mean more ---
  if (/default_profile/.test(p.av) || !p.av) add('bot', 25, 'No profile picture');
  if (/\d{8,}$/.test(p.h)) add('bot', 22, 'Auto-generated style handle');
  else if (/\d{5,}$/.test(p.h)) add('bot', 12, 'Handle ends in a long number');
  if (!p.bio?.trim()) add('bot', 8, 'Empty bio');
  if (p.fg > 1500 && p.fl != null && p.fl < p.fg * 0.1) add('bot', 28, 'Follows thousands, few follow back');
  if (p.fl != null && p.fl < 10) add('bot', 10, 'Almost no followers');
  if (age != null && age < 60) add('bot', 10, 'Created in the last two months');
  if (rate > 100) add('bot', 25, 'Posts at a machine-like pace');
  if (p.fl > 50000) s.bot = Math.round(s.bot / 2);

  // --- Noisy ---
  if (rate > 40) add('noisy', rate > 80 ? 60 : 42, `About ${Math.round(rate)} posts a day`);

  const mutual = p.fb ? 15 : 0; // someone who follows you gets the benefit of the doubt
  const score = Math.max(0, Math.min(100, Math.max(s.inactive, s.bot, s.noisy, s.gone) - (p.un ? 0 : mutual)));
  const kinds = Object.keys(s).filter(k => s[k] - (k === 'gone' ? 0 : mutual) >= SUGGEST_AT);
  reasons.sort((a, b) => b.pts - a.pts);
  return { score, kinds, reasons, suggested: kinds.length > 0 };
}

// Which accounts are most worth opening to find their last post date?
export function needsCheck(p, now = Date.now()) {
  if (p.gone || p.un || p.tw === 0) return false;
  if (p.lp > now - 90 * DAY) return false;
  return !p.ck || now - p.ck > 60 * DAY;
}
export const checkOrder = now => (a, b) => (perDay(a, now) ?? 1) - (perDay(b, now) ?? 1);
