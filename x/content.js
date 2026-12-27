// Runs on X pages. Forwards what inject.js reads, and carries out the one task
// FollowSweep's own side window was opened for. In any other tab it only
// listens. It NEVER clicks X's final "Unfollow" confirmation: that is yours.
(() => {
  'use strict';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const tell = msg => chrome.runtime.sendMessage(msg).catch(() => null);
  const $ = s => document.querySelector(s);

  const got = { batches: 0, empty: 0, people: new Set(), limited: false, total: null, me: null, posts: {} };

  window.addEventListener('message', e => {
    if (e.source !== window || e.data?.source !== 'followsweep') return;
    const { kind, data } = e.data;
    if (kind === 'ratelimit') { got.limited = true; }
    if (kind === 'profile') {
      if (got.me && data.h.toLowerCase() === got.me.toLowerCase()) got.total = data.following;
      got.lastProfile = data;
    }
    if (kind === 'following') {
      got.batches++;
      got.empty = data.people.length ? 0 : got.empty + 1;
      data.people.forEach(p => got.people.add(p.id));
      if (data.people.length) tell({ type: 'PEOPLE', people: data.people });
    }
    if (kind === 'posts') {
      Object.assign(got.posts, data.last);
      tell({ type: 'POSTS', last: data.last });
    }
  });

  async function waitFor(fn, ms, step = 200) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  // ---- tasks ----
  async function findMe() {
    const link = await waitFor(() => $('[data-testid="AppTabBar_Profile_Link"]'), 20000);
    const h = link?.getAttribute('href')?.match(/^\/(\w+)$/)?.[1];
    tell(h ? { type: 'ME', handle: h } : { type: 'JOB_ERROR', error: "Couldn't find your X account. Sign in to X in Chrome, then scan again." });
  }

  async function scan(task) {
    got.me = task.me;
    if (got.lastProfile?.h.toLowerCase() === task.me.toLowerCase()) got.total = got.lastProfile.following;
    if (!await waitFor(() => got.batches || got.limited, 25000)) {
      return tell({ type: 'JOB_ERROR', error: "X didn't send your Following list. Reload and try again. If it keeps happening, X may have changed its site." });
    }
    let idle = 0, size = -1;
    while (true) {
      if (got.limited) return tell({ type: 'SCAN_DONE', complete: false, reason: 'limit' });
      if (got.empty) return tell({ type: 'SCAN_DONE', complete: true });
      idle = got.people.size === size ? idle + 1 : 0;
      size = got.people.size;
      const all = got.total != null && size >= got.total;
      if (all && idle >= 3) return tell({ type: 'SCAN_DONE', complete: true });
      if (idle >= 15) return tell({ type: 'SCAN_DONE', complete: false, reason: 'stuck' });
      const r = await tell({ type: 'SCAN_PROGRESS', count: size, total: got.total });
      if (r?.stop) return;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1500);
    }
  }

  const gone = () => $('[data-testid="emptyState"]') && !$('[data-testid="UserName"]');

  async function activity(task) {
    const id = task.target.id;
    const domTime = () => Math.max(0, ...[...document.querySelectorAll('article time[datetime]')]
      .map(t => Date.parse(t.dateTime)).filter(Boolean));
    const start = Date.now();
    await waitFor(() => got.posts[id] || got.limited || gone() || $('[data-testid="emptyState"]') || domTime(), 15000);
    await sleep(600);
    if (got.limited) return tell({ type: 'JOB_ERROR', error: 'X asked us to slow down. Results so far are saved. Try again in about 15 minutes.' });
    const loaded = got.posts[id] || domTime() || $('[data-testid="emptyState"]');
    await sleep(Math.max(0, 6000 - (Date.now() - start))); // steady, gentle pace
    tell({ type: 'CHECKED', id, last: got.posts[id] || domTime() || null, unavailable: !!gone(), loaded: !!loaded });
  }

  async function unfollow(task) {
    const { id, h } = task.target;
    const btn = k => $(`[data-testid="${CSS.escape(id)}-${k}"]`);
    const bar = banner(h, {
      reopen: () => btn('unfollow')?.click(),
      keep: () => tell({ type: 'UNFOLLOW_RESULT', id, result: 'keep' }),
      skip: () => tell({ type: 'UNFOLLOW_RESULT', id, result: 'skip' })
    });
    const first = await waitFor(() => btn('unfollow') || btn('follow') || gone(), 20000);
    if (gone()) return tell({ type: 'UNFOLLOW_RESULT', id, result: 'unavailable' });
    if (!first) return bar.say(`Couldn't find the Following button. Unfollow @${h} by hand, or skip.`);
    if (!btn('follow')) {
      btn('unfollow').click(); // opens X's own "Unfollow?" box, nothing more
      bar.say(`Click Unfollow in X's box to unfollow @${h}`);
    }
    await waitFor(() => btn('follow'), 24 * 3600e3, 250);
    bar.say(`Unfollowed @${h}`);
    await sleep(900);
    tell({ type: 'UNFOLLOW_RESULT', id, result: 'unfollowed' });
  }

  function banner(h, on) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      div{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 16px;background:#17211c;color:#f3f6f1;font:15px/1.35 "Segoe UI",system-ui,sans-serif}
      p{margin:0;flex:1 1 220px;font-weight:600}
      button{font:inherit;font-size:14px;padding:7px 13px;border-radius:8px;border:1px solid #5d6b63;background:none;color:inherit;cursor:pointer}
      button:hover{background:#2b3831} button:focus-visible{outline:2px solid #fff;outline-offset:2px}
    </style><div><p role="status"></p><button data-a="reopen">Show box again</button><button data-a="keep">Keep them</button><button data-a="skip">Skip</button></div>`;
    const p = root.querySelector('p');
    p.textContent = `Loading @${h}…`;
    root.querySelectorAll('button').forEach(b => b.addEventListener('click', () => on[b.dataset.a]()));
    const mount = () => document.body ? document.body.append(host) : setTimeout(mount, 50);
    mount();
    return { say: t => { p.textContent = t; } };
  }

  (async () => {
    const task = await tell({ type: 'HELLO' });
    if (!task?.task) return;
    if (task.task === 'find-me') findMe();
    if (task.task === 'scan') scan(task);
    if (task.task === 'activity') activity(task);
    if (task.task === 'unfollow') unfollow(task);
  })();
})();
