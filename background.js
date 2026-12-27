// The only place that writes saved data, so nothing overwrites anything else.
//   people:    id -> facts about an account        (chrome.storage.local)
//   decisions: id -> { s: keep|unfollow|later|unfollowed, at }
//   history:   recent decisions, for Undo
//   meta:      whose list this is, last scan
//   job:       what the side window is doing now   (chrome.storage.session)
import { needsCheck, checkOrder } from './signals.js';

const APP = chrome.runtime.getURL('app/app.html');
const SIDE_WIDTH = 600;
let S = null;

async function load() {
  if (S) return S;
  const l = await chrome.storage.local.get(['people', 'decisions', 'history', 'meta', 'legacy', 'accounts']);
  const { job } = await chrome.storage.session.get('job');
  S = { people: l.people || {}, decisions: l.decisions || {}, history: l.history || [], meta: l.meta || {}, legacy: l.legacy || {}, job: job || null };
  if (Array.isArray(l.accounts)) { // carry over choices made in version 0.1
    for (const a of l.accounts) {
      const s = { kept: 'keep', unfollow_requested: 'unfollow' }[a.status];
      if (s) S.legacy[a.handle.toLowerCase()] = { s, at: a.decidedAt || Date.now() };
    }
    await save('legacy');
    await chrome.storage.local.remove(['accounts', 'currentIndex', 'settings']);
  }
  return S;
}
const save = (...keys) => chrome.storage.local.set(Object.fromEntries(keys.map(k => [k, S[k]])));
async function setJob(job) { S.job = job; await chrome.storage.session.set({ job }); }

let chain = Promise.resolve();
const queue = fn => (chain = chain.then(load).then(fn).catch(e => { console.error('[FollowSweep]', e); return { error: String(e.message || e) }; }));

// ---- opening windows ----
async function openApp() {
  const [t] = await chrome.tabs.query({ url: APP });
  if (t) { await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); }
  else await chrome.tabs.create({ url: APP });
}
chrome.action.onClicked.addListener(openApp);

// X only loads its lists while visible, so it sits beside the app, not behind it.
async function openSide(url, job, appTab) {
  if (S.job?.tabId) {
    try {
      await setJob({ ...job, tabId: S.job.tabId, windowId: S.job.windowId, restore: S.job.restore });
      await chrome.tabs.update(S.job.tabId, { url });
      return;
    } catch { /* it was closed */ }
  }
  let place = {}, restore = null;
  if (appTab) {
    const w = await chrome.windows.get(appTab.windowId);
    if (w.width >= SIDE_WIDTH + 480) {
      restore = { id: w.id, state: w.state, left: w.left, top: w.top, width: w.width, height: w.height };
      if (w.state !== 'normal') await chrome.windows.update(w.id, { state: 'normal' });
      const { left, top, width, height } = w; // may be negative on a second monitor
      await chrome.windows.update(w.id, { left, top, width: width - SIDE_WIDTH, height }).catch(() => {});
      place = { left: left + width - SIDE_WIDTH, top, height };
    }
  }
  const box = { url: 'about:blank', type: 'popup', width: SIDE_WIDTH, height: 860 };
  // Chrome refuses positions it considers off-screen; then let it choose.
  const w = await chrome.windows.create({ ...box, ...place }).catch(() => chrome.windows.create(box));
  await setJob({ ...job, tabId: w.tabs[0].id, windowId: w.id, restore });
  await chrome.tabs.update(w.tabs[0].id, { url });
}

async function endJob(note, error = false) {
  const j = S.job;
  await setJob(null);
  if (note) { S.meta.note = { text: note, error, at: Date.now() }; await save('meta'); }
  if (!j) return;
  await chrome.windows.remove(j.windowId).catch(() => {});
  if (j.restore) {
    const { id, state, ...box } = j.restore;
    await chrome.windows.update(id, state === 'normal' ? box : { state }).catch(() => {});
  }
}
chrome.tabs.onRemoved.addListener(tabId => queue(async () => { if (S.job?.tabId === tabId) await endJob(null); }));

// ---- saving what we learn ----
function upsert(p, canAdd) {
  const now = Date.now(), old = S.people[p.id];
  if (!old && !canAdd) return;
  const { following, ...f } = p;
  const twc = old?.twc && old.twc.c === p.tw ? old.twc : { c: p.tw, at: now };
  const ord = canAdd ? S.job.count++ : old.ord;
  S.people[p.id] = { ...old, ...f, twc, ord, seen: now, added: old?.added || now, gone: false };
  const back = S.legacy[p.h.toLowerCase()];
  if (back && !S.decisions[p.id]) S.decisions[p.id] = back;
  // Followed again after an unfollow? Then it needs a fresh decision.
  if (canAdd && S.decisions[p.id]?.s === 'unfollowed' && now - S.decisions[p.id].at > 6e5) delete S.decisions[p.id];
}

const queued = () => Object.values(S.people)
  .filter(p => S.decisions[p.id]?.s === 'unfollow' && !p.gone)
  .sort((a, b) => S.decisions[a.id].at - S.decisions[b.id].at);

async function nextUnfollow() {
  const j = S.job;
  if (j?.type !== 'unfollow') return;
  const p = queued().find(p => !j.skipped.includes(p.id));
  await setJob({ ...j, target: p ? { id: p.id, h: p.h } : null });
  if (p) await chrome.tabs.update(j.tabId, { url: `https://x.com/${p.h}` });
}

async function nextCheck() {
  const j = S.job;
  const id = j.ids[j.done];
  if (!id) return endJob(`Checked ${j.done} account${j.done === 1 ? '' : 's'}.`);
  const p = S.people[id];
  await setJob({ ...j, target: { id, h: p.h } });
  await chrome.tabs.update(j.tabId, { url: `https://x.com/${p.h}` });
}

function decide(id, s) {
  S.history.push({ id, prev: S.decisions[id] || null });
  S.history = S.history.slice(-100);
  if (s) S.decisions[id] = { s, at: Date.now() }; else delete S.decisions[id];
}

// ---- messages ----
const fromApp = {
  async DECIDE({ id, s }) {
    if (!S.people[id] || ![null, 'keep', 'unfollow', 'later'].includes(s)) return;
    decide(id, s);
    await save('decisions', 'history');
    if (S.job?.type === 'unfollow' && (!S.job.target || (S.job.target.id === id && s !== 'unfollow'))) await nextUnfollow();
  },
  async UNDO() {
    const h = S.history.pop();
    if (!h) return { id: null };
    if (h.prev) S.decisions[h.id] = h.prev; else delete S.decisions[h.id];
    await save('decisions', 'history');
    if (S.job?.type === 'unfollow' && S.job.target?.id === h.id) await nextUnfollow();
    return { id: h.id };
  },
  SCAN: (_, tab) => openSide('https://x.com/home', { type: 'scan', phase: 'find-me', count: 0, total: null, started: Date.now() }, tab),
  async CHECK({ n }, tab) {
    const now = Date.now();
    const ids = Object.values(S.people)
      .filter(p => needsCheck(p, now) && !['keep', 'unfollow', 'unfollowed'].includes(S.decisions[p.id]?.s))
      .sort(checkOrder(now)).slice(0, Math.min(100, n)).map(p => p.id);
    if (!ids.length) { S.meta.note = { text: 'Nothing left to check right now.', at: now }; return save('meta'); }
    const p = S.people[ids[0]];
    await openSide(`https://x.com/${p.h}`, { type: 'activity', ids, done: 0, target: { id: p.id, h: p.h } }, tab);
  },
  async UNFOLLOW_START(_, tab) {
    const p = queued()[0];
    if (p) await openSide(`https://x.com/${p.h}`, { type: 'unfollow', skipped: [], done: 0, target: { id: p.id, h: p.h } }, tab);
  },
  STOP: () => endJob(null),
  async RESET() {
    await endJob(null);
    await chrome.storage.local.clear();
    S = null;
  }
};

const fromSide = {
  async ME({ handle }) {
    const { me } = S.meta;
    if (me && me.toLowerCase() !== handle.toLowerCase() && Object.keys(S.people).length) {
      return endJob(`This list belongs to @${me}, but X is signed in as @${handle}. Switch accounts on X, or reset FollowSweep.`, true);
    }
    S.meta.me = handle;
    await save('meta');
    await setJob({ ...S.job, phase: 'scan', me: handle });
    await chrome.tabs.update(S.job.tabId, { url: `https://x.com/${handle}/following` });
  },
  async SCAN_PROGRESS({ total }) {
    if (total != null && total !== S.job.total) await setJob({ ...S.job, total });
  },
  async SCAN_DONE({ complete, reason }) {
    const { count, started, total } = S.job;
    // Only trust "missing" when we clearly saw the whole list.
    if (complete && count && (total == null || count >= total * 0.9)) for (const p of Object.values(S.people)) if (p.seen < started) p.gone = true;
    S.meta.scan = { at: Date.now(), count, complete };
    await save('people', 'meta');
    const why = { limit: ' X asked us to slow down, so the scan stopped early. Scan again in about 15 minutes to get the rest.', stuck: ' X stopped loading more, so some accounts may be missing. You can scan again later.' }[reason] || '';
    await endJob(`Found ${count.toLocaleString()} accounts.${why}`);
  },
  async CHECKED({ id, last, unavailable, loaded }) {
    if (S.job.type !== 'activity' || S.job.target?.id !== id) return;
    const p = S.people[id];
    if (p && (loaded || unavailable)) {
      p.ck = Date.now();
      p.un = unavailable;
      if (last && !(p.lp > last)) p.lp = last;
      await save('people');
    }
    await setJob({ ...S.job, done: S.job.done + 1 });
    await nextCheck();
  },
  async UNFOLLOW_RESULT({ id, result }) {
    if (S.job.type !== 'unfollow' || S.job.target?.id !== id) return;
    const j = { ...S.job };
    if (result === 'unfollowed') {
      S.decisions[id] = { s: 'unfollowed', at: Date.now() };
      S.history = S.history.filter(h => h.id !== id); // Undo can't re-follow someone
      j.done++;
    } else if (result === 'keep') decide(id, 'keep');
    else {
      j.skipped = [...j.skipped, id];
      if (result === 'unavailable') S.people[id].un = true;
    }
    await save('decisions', 'history', 'people');
    await setJob(j);
    await nextUnfollow();
  },
  JOB_ERROR: ({ error }) => endJob(error, true)
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const isApp = sender.url?.startsWith(APP);
  queue(async () => {
    if (isApp) {
      try { return await fromApp[msg.type]?.(msg, sender.tab); } catch (e) {
        S.meta.note = { text: `That didn't work: ${e.message}`, error: true, at: Date.now() };
        await save('meta');
        throw e;
      }
    }
    const side = S.job && sender.tab?.id === S.job.tabId;
    if (msg.type === 'HELLO') {
      if (!side) return null;
      const j = S.job;
      if (j.type === 'scan') return { task: j.phase, me: j.me };
      return j.target ? { task: j.type, target: j.target } : null;
    }
    if (msg.type === 'PEOPLE') {
      const add = side && S.job.type === 'scan' && S.job.phase === 'scan';
      msg.people.forEach(p => {
        if (add && S.people[p.id]?.seen >= S.job.started) return; // already counted
        upsert(p, add);
      });
      await save('people', 'decisions');
      if (add) await setJob(S.job);
      return;
    }
    if (msg.type === 'POSTS') { // picked up for free while you browse X
      let hit = false;
      for (const [id, t] of Object.entries(msg.last)) {
        const p = S.people[id];
        if (p && !(p.lp >= t)) { p.lp = t; hit = true; }
      }
      if (hit) await save('people');
      return;
    }
    if (side) return fromSide[msg.type]?.(msg);
    return { stop: true };
  }).then(r => reply(r ?? {}));
  return true;
});
