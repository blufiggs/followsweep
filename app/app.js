import { assess, perDay, ago, needsCheck, KINDS } from '../signals.js';

const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);
const num = n => n == null ? '?' : Intl.NumberFormat('en', { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
};

let people = {}, decisions = {}, meta = {}, job = null, history = [];
let rated = new Map();   // id -> assess() result
let topId = null;        // the card on top stays put while data changes around it
let view = 'swipe', kind = '', shown = 60, busy = false;
const prefs = { filter: 'all', order: 'suspicious' };

const live = () => Object.values(people).filter(p => !p.gone);
const state = p => decisions[p.id]?.s;
const undecided = p => !state(p) || state(p) === 'later';
const profile = p => `https://x.com/${p.h}`;
const bigAvatar = p => (p.av || '').replace(/_normal(\.\w+)$/, '_400x400$1');

// ---- the deck ----
function deck() {
  const pass = {
    all: () => true, suggested: p => rated.get(p.id).suggested,
    notback: p => !p.fb, mutual: p => p.fb
  }[prefs.filter];
  const by = {
    suspicious: (a, b) => rated.get(b.id).score - rated.get(a.id).score || a.ord - b.ord,
    list: (a, b) => a.ord - b.ord, oldest: (a, b) => b.ord - a.ord,
    quiet: (a, b) => (perDay(a) ?? 1e9) - (perDay(b) ?? 1e9)
  }[prefs.order];
  const later = p => state(p) === 'later' ? decisions[p.id].at : 0;
  const d = live().filter(p => undecided(p) && pass(p)).sort((a, b) => later(a) - later(b) || by(a, b));
  const i = d.findIndex(p => p.id === topId);
  if (i > 0) d.unshift(...d.splice(i, 1));
  return d;
}

function tags(p, max = 4) {
  const r = rated.get(p.id);
  return el('div', { className: 'why' }, ...r.reasons.slice(0, max).map(x => el('span', { className: r.suggested ? 'tag' : 'tag plain', textContent: x.text })));
}

function card(p, top) {
  const lp = p.lp ? ago(p.lp) : p.ck ? 'None visible' : 'Not checked';
  const rate = perDay(p);
  const pace = rate == null ? '?' : rate >= 1 ? `${rate.toFixed(rate < 10 ? 1 : 0)} a day` : rate * 30 >= 1 ? `${Math.round(rate * 30)} a month` : 'Under 1 a month';
  const stat = (k, v) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }));
  const banner = el('div', { className: 'banner' });
  if (/^https:\/\/pbs\.twimg\.com\//.test(p.bn)) banner.style.backgroundImage = `url("${encodeURI(p.bn)}/600x200")`;
  const bits = [`@${p.h}`, p.v && 'verified', p.pr && 'private', p.fb && 'follows you'].filter(Boolean).join(' · ');
  const c = el('article', { className: `card ${top ? 'top' : 'under'}` },
    banner,
    el('div', { className: 'body' },
      el('img', { className: 'av', src: bigAvatar(p) || '../icons/icon128.png', alt: '', draggable: false }),
      el('div', { className: 'who' }, el('h2', { textContent: p.n }), el('p', { textContent: bits })),
      el('p', { className: 'bio', textContent: p.bio || 'No bio' }),
      tags(p),
      el('dl', { className: 'stats' },
        stat('Followers', num(p.fl)), stat('Following', num(p.fg)), stat('Posts', num(p.tw)),
        stat('Usual pace', pace), stat('Last post', lp), stat('Joined', p.cr ? new Date(p.cr).toLocaleDateString('en', { month: 'short', year: 'numeric' }) : '?'))),
    el('span', { className: 'stamp k', textContent: 'Keep' }), el('span', { className: 'stamp d', textContent: 'Unfollow' }));
  if (top) drag(c); else { c.inert = true; c.ariaHidden = 'true'; }
  return c;
}

function drag(c) {
  let x0 = null, y0, dx = 0;
  c.addEventListener('pointerdown', e => { if (e.button || busy) return; x0 = e.clientX; y0 = e.clientY; dx = 0; c.setPointerCapture(e.pointerId); c.style.transition = 'none'; });
  c.addEventListener('pointermove', e => {
    if (x0 === null) return;
    dx = e.clientX - x0;
    c.style.transform = `translate(${dx}px,${(e.clientY - y0) * .3}px) rotate(${dx / 22}deg)`;
    c.querySelector('.k').style.opacity = Math.min(1, Math.max(0, dx / 110));
    c.querySelector('.d').style.opacity = Math.min(1, Math.max(0, -dx / 110));
  });
  const end = cancel => () => {
    if (x0 === null) return;
    x0 = null;
    c.style.transition = 'transform .22s ease-out';
    if (!cancel && Math.abs(dx) > 120) return choose(dx > 0 ? 'keep' : 'unfollow');
    c.style.transform = '';
    c.querySelectorAll('.stamp').forEach(s => { s.style.opacity = 0; });
  };
  c.addEventListener('pointerup', end(false));
  c.addEventListener('pointercancel', end(true));
}

async function choose(s) {
  const c = document.querySelector('.card.top');
  if (!c || busy) return;
  busy = true;
  const id = topId;
  c.style.transition = 'transform .22s ease-in, opacity .22s';
  c.style.transform = s === 'later' ? 'translateY(60%) scale(.9)' : `translate(${s === 'keep' ? 130 : -130}%,0) rotate(${s === 'keep' ? 16 : -16}deg)`;
  c.style.opacity = s === 'later' ? 0 : .6;
  if (s !== 'later') c.querySelector(s === 'keep' ? '.k' : '.d').style.opacity = 1;
  await Promise.all([send({ type: 'DECIDE', id, s }), new Promise(r => setTimeout(r, 190))]);
  topId = null;
  busy = false;
  await refresh();
}

async function undo() {
  if (busy) return;
  const r = await send({ type: 'UNDO' });
  if (r?.id) { topId = r.id; await refresh(); }
}

function drawSwipe() {
  const all = live();
  const done = all.filter(p => ['keep', 'unfollow', 'unfollowed'].includes(state(p)));
  const kept = done.filter(p => state(p) === 'keep').length;
  const pct = n => all.length ? `${n / all.length * 100}%` : '0';
  $('pKeep').style.width = pct(kept);
  $('pDrop').style.width = pct(done.length - kept);
  $('pText').textContent = all.length ? `${done.length.toLocaleString()} of ${all.length.toLocaleString()} sorted: ${kept.toLocaleString()} kept, ${(done.length - kept).toLocaleString()} to unfollow or already unfollowed` : '';
  const d = deck();
  const has = d.length > 0;
  document.querySelector('.controls').hidden = document.querySelector('.progress').hidden = !all.length;
  $('actions').hidden = !all.length; $('keys').hidden = !has;
  ['drop', 'keep', 'later', 'peek'].forEach(i => { $(i).disabled = !has; });
  $('undo').disabled = !history.length;
  topId = has ? d[0].id : null;
  if (has) return $('deck').replaceChildren(...[d[1] && card(d[1], false), card(d[0], true)].filter(Boolean));
  const e = el('div', { className: 'empty' });
  if (!all.length) {
    const b = el('button', { className: 'btn keep big', textContent: 'Scan following', disabled: !!job });
    b.onclick = () => send({ type: 'SCAN' });
    e.append(el('h2', { textContent: job ? 'Your cards will appear here' : 'Load everyone you follow' }), el('p', { textContent: 'A side window opens X and scrolls through your Following list. Keep it visible until it closes. Your list and progress stay on this computer.' }), b);
  } else if (prefs.filter !== 'all') e.append(el('h2', { textContent: 'No cards left in this filter' }), el('p', { textContent: 'Choose "Everyone" above to carry on.' }));
  else e.append(el('h2', { textContent: "You've sorted everyone" }), el('p', { textContent: 'Finish off the "To unfollow" tab, or scan again to pick up new follows.' }));
  $('deck').replaceChildren(e);
}

// ---- lists ----
function item(p, buttons, extra) {
  return el('div', { className: 'item' },
    el('img', { src: p.av || '../icons/icon48.png', alt: '', loading: 'lazy' }),
    el('div', {}, el('div', { className: 'name' }, el('a', { href: profile(p), target: '_blank', rel: 'noreferrer', textContent: p.n }), el('span', { className: 'h', textContent: ` @${p.h}` })), extra ?? tags(p)),
    el('div', { className: 'row' }, ...buttons.map(([label, s, cls]) => {
      const b = el('button', { className: `btn small ${cls || ''}`, textContent: label });
      b.setAttribute('aria-label', `${label} @${p.h}`);
      b.onclick = async () => { await send({ type: 'DECIDE', id: p.id, s }); await refresh(); };
      return b;
    })));
}
function fill(box, list, row, empty) {
  box.replaceChildren(...list.slice(0, shown).map(row));
  if (!list.length) box.append(el('p', { className: 'h', textContent: empty }));
  if (list.length > shown) {
    const b = el('button', { className: 'btn more', textContent: `Show more (${(list.length - shown).toLocaleString()} left)` });
    b.onclick = () => { shown += 100; draw(); };
    box.append(b);
  }
}
const suggestions = () => live().filter(p => undecided(p) && rated.get(p.id).suggested).sort((a, b) => rated.get(b.id).score - rated.get(a.id).score);
const queue = () => live().filter(p => state(p) === 'unfollow').sort((a, b) => decisions[a.id].at - decisions[b.id].at);

function drawSuggest() {
  const s = suggestions();
  const left = live().filter(p => undecided(p) && needsCheck(p)).length;
  $('checkText').textContent = left ? `${left.toLocaleString()} accounts have no recent post date yet. Checking opens each profile for about 6 seconds, starting with the quietest.` : 'Last post dates are up to date.';
  $('check').disabled = !left || !!job;
  $('kinds').replaceChildren(...[['', 'All'], ...Object.entries(KINDS)].map(([k, label]) => {
    const n = k ? s.filter(p => rated.get(p.id).kinds.includes(k)).length : s.length;
    const b = el('button', { textContent: `${label} ${n}` });
    b.setAttribute('aria-pressed', k === kind);
    b.onclick = () => { kind = k; shown = 60; draw(); };
    return b;
  }));
  fill($('suggestList'), s.filter(p => !kind || rated.get(p.id).kinds.includes(kind)), p => item(p, [['Keep', 'keep'], ['Unfollow', 'unfollow', 'drop']]), 'No suggestions here yet.');
}
function drawQueue() {
  const q = queue();
  $('startUnfollow').disabled = !q.length || !!job;
  fill($('queueList'), q, p => item(p, [['Keep instead', 'keep']]), 'Nobody to unfollow yet. Swipe left on someone first.');
}
function drawAll() {
  const q = $('q').value.trim().toLowerCase(), st = $('state').value;
  const label = { keep: 'Kept', later: 'Later', unfollow: 'To unfollow', unfollowed: 'Unfollowed' };
  const list = Object.values(people).filter(p => (!p.gone || state(p) === 'unfollowed') && (!q || `${p.n} ${p.h} ${p.bio}`.toLowerCase().includes(q)) &&
    (!st || (st === 'none' ? !state(p) : state(p) === st))).sort((a, b) => a.ord - b.ord);
  fill($('allList'), list, p => item(p, state(p) === 'unfollowed' ? [] : state(p) ? [['Decide again', null]] : [['Keep', 'keep'], ['Unfollow', 'unfollow', 'drop']],
    el('p', { className: 'h', textContent: label[state(p)] || 'Undecided' })), 'No accounts match.');
}

function drawJob() {
  $('job').hidden = !job;
  $('scan').disabled = !!job;
  if (job) {
    const bar = $('jobBar');
    let text, frac = null;
    if (job.type === 'scan') {
      text = job.phase === 'find-me' ? 'Opening X…' : `Scanning: ${job.count.toLocaleString()}${job.total ? ` of about ${job.total.toLocaleString()}` : ''} found. Keep the side window visible.`;
      if (job.total) frac = job.count / job.total;
    } else if (job.type === 'activity') {
      text = `Checking last posts: ${job.done} of ${job.ids.length} done. Keep the side window visible.`;
      frac = job.done / job.ids.length;
    } else text = job.target ? `Unfollowing @${job.target.h}: confirm in the side window. ${job.done} done.` : `${job.done} unfollowed. Swipe left on more people, or stop.`;
    $('jobText').textContent = text;
    bar.hidden = job.type === 'unfollow';
    if (frac == null) bar.removeAttribute('value'); else bar.value = Math.min(1, frac);
  }
  $('note').hidden = !meta.note || !!job || prefs.noteSeen === meta.note.at;
  $('noteText').textContent = meta.note?.text || '';
  $('note').classList.toggle('error', !!meta.note?.error);
}

function draw() {
  drawJob();
  $('nSuggest').textContent = suggestions().length || '';
  $('nQueue').textContent = queue().length || '';
  ({ swipe: drawSwipe, suggest: drawSuggest, queue: drawQueue, all: drawAll })[view]();
}

async function refresh() {
  const l = await chrome.storage.local.get(['people', 'decisions', 'meta', 'history', 'prefs']);
  people = l.people || {}; decisions = l.decisions || {}; meta = l.meta || {}; history = l.history || [];
  Object.assign(prefs, l.prefs);
  job = (await chrome.storage.session.get('job')).job || null;
  const now = Date.now();
  rated = new Map(Object.values(people).map(p => [p.id, assess(p, now)]));
  if (!busy) draw();
}

// ---- wiring ----
function show(v) {
  view = v; shown = 60;
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.view === v));
  ['swipe', 'suggest', 'queue', 'all'].forEach(x => { $(`v-${x}`).hidden = x !== v; });
  draw();
}
document.querySelectorAll('nav button').forEach(b => { b.onclick = () => show(b.dataset.view); });
$('scan').onclick = () => send({ type: 'SCAN' });
$('stop').onclick = () => send({ type: 'STOP' });
$('check').onclick = () => send({ type: 'CHECK', n: +$('checkN').value });
$('startUnfollow').onclick = () => send({ type: 'UNFOLLOW_START' });
$('noteX').onclick = () => { prefs.noteSeen = meta.note?.at; chrome.storage.local.set({ prefs }); drawJob(); };
$('keep').onclick = () => choose('keep');
$('drop').onclick = () => choose('unfollow');
$('later').onclick = () => choose('later');
$('undo').onclick = undo;
const peek = () => { if (topId) chrome.tabs.create({ url: profile(people[topId]) }); };
$('peek').onclick = peek;
for (const k of ['filter', 'order']) $(k).onchange = e => { prefs[k] = e.target.value; topId = null; chrome.storage.local.set({ prefs }); draw(); };
$('q').oninput = $('state').onchange = () => { shown = 60; draw(); };

document.addEventListener('keydown', e => {
  if (view !== 'swipe' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || /^(INPUT|SELECT)$/.test(e.target.tagName) || $('resetDlg').open) return;
  const f = { ArrowLeft: () => choose('unfollow'), ArrowRight: () => choose('keep'), ArrowDown: () => choose('later'), z: undo, p: peek }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (f) { e.preventDefault(); f(); }
});

$('csv').onclick = () => {
  // A leading = + - @ would run as a formula in Excel, so defuse it.
  const q = v => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const day = t => t ? new Date(t).toISOString().slice(0, 10) : '';
  const rows = [['Handle', 'Name', 'Follows you', 'Decision', 'Decided', 'Suggestion score', 'Reasons', 'Last post', 'Posts', 'Followers', 'Following', 'Joined', 'Profile'],
    ...Object.values(people).map(p => { const r = rated.get(p.id); return [p.h, p.n, p.fb ? 'Yes' : 'No', state(p) || '', day(decisions[p.id]?.at), r.score, r.reasons.map(x => x.text).join('; '), day(p.lp), p.tw, p.fl, p.fg, day(p.cr), profile(p)]; })];
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }));
  el('a', { href: url, download: 'followsweep.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('reset').onclick = () => $('resetDlg').showModal();
$('resetDlg').onclose = async () => { if ($('resetDlg').returnValue === 'yes') { await send({ type: 'RESET' }); topId = null; await refresh(); show('swipe'); } $('resetDlg').returnValue = ''; };

let timer;
chrome.storage.onChanged.addListener(() => { clearTimeout(timer); timer = setTimeout(() => { if (!document.querySelector('.card.top:active')) refresh(); }, 120); });
refresh();
