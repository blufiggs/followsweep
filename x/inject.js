// Runs inside the X page. Reads the responses X's own page already receives
// (it never sends a request itself) and passes a small summary to content.js.
(() => {
  'use strict';
  const ORIGIN = location.origin;
  const EPOCH = 1288834974657n; // X post IDs contain their creation time
  const send = (kind, data) => window.postMessage({ source: 'followsweep', kind, data }, ORIGIN);
  const walk = (o, f) => {
    if (!o || typeof o !== 'object') return;
    f(o);
    for (const k in o) walk(o[k], f);
  };

  function person(u) {
    const l = u.legacy || {}, c = u.core || {}, rel = u.relationship_perspectives || {};
    const h = c.screen_name || l.screen_name;
    if (!h || !u.rest_id) return null;
    return {
      id: String(u.rest_id), h,
      n: c.name || l.name || h,
      av: u.avatar?.image_url || l.profile_image_url_https || '',
      bn: u.banner?.image_url || l.profile_banner_url || '',
      bio: u.profile_bio?.description ?? l.description ?? '',
      fl: u.relationship_counts?.followers ?? l.followers_count ?? null,
      fg: u.relationship_counts?.following ?? l.friends_count ?? null,
      tw: u.tweet_counts?.tweets ?? l.statuses_count ?? null,
      cr: Date.parse(c.created_at || l.created_at) || null,
      v: !!(u.is_blue_verified || u.verification?.verified),
      pr: !!(u.privacy?.protected ?? l.protected),
      fb: !!(rel.followed_by ?? l.followed_by),
      following: rel.following ?? l.following ?? null
    };
  }

  function handle(url, status, getJson) {
    const m = /\/graphql\/[^/]+\/(\w+)/.exec(url);
    if (!m) return;
    const op = m[1];
    if (status === 429) return send('ratelimit', { op });
    if (status !== 200) return;
    let json;
    try { json = getJson(); } catch { return; }
    if (!json) return;

    if (op === 'Following') {
      const people = [];
      walk(json, o => {
        if (o.__typename === 'User' && o.rest_id) {
          const p = person(o);
          if (p && p.following !== false) people.push(p);
        }
      });
      send('following', { people });
      return;
    }
    if (op === 'UserByScreenName') {
      walk(json, o => {
        if (o.__typename === 'User' && o.rest_id) {
          const p = person(o);
          if (p) send('profile', { id: p.id, h: p.h, following: p.fg });
        }
      });
      return;
    }
    // Any other response with posts in it tells us when their authors last posted.
    const last = {};
    walk(json, o => {
      if (o.__typename !== 'Tweet' || !o.rest_id) return;
      const a = o.core?.user_results?.result?.rest_id;
      if (!a) return;
      try {
        const t = Number((BigInt(o.rest_id) >> 22n) + EPOCH);
        if (!last[a] || t > last[a]) last[a] = t;
      } catch { /* not a post ID */ }
    });
    if (Object.keys(last).length) send('posts', { last });
  }

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    const u = String(url);
    if (u.includes('/graphql/')) {
      this.addEventListener('load', () => {
        try {
          handle(u, this.status, () => this.responseType === 'json' ? this.response
            : (this.responseType === '' || this.responseType === 'text') ? JSON.parse(this.responseText) : null);
        } catch { /* never disturb the page */ }
      });
    }
    return open.apply(this, arguments);
  };

  const realFetch = window.fetch;
  window.fetch = function (input) {
    const p = realFetch.apply(this, arguments);
    const u = String(input?.url || input);
    if (u.includes('/graphql/')) {
      p.then(r => r.clone().text().then(t => handle(u, r.status, () => JSON.parse(t)))).catch(() => {});
    }
    return p;
  };
})();
