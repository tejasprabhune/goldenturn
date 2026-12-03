// golden turn cards: search as you type, a card pane, the opt-in Data panel, a card inside its
// document, and a cart that downloads as one .docx. No framework: every keystroke is one
// fetch on a warm connection and one innerHTML.

import { cardsDocx, save } from './docx.js';
import { installControls } from './ui/controls.js';

// Where the app is served from (its API, icons and fonts) and where the page lives. They differ
// on goldenturn.org/cards, which loads this script from the server's own address.
const ORIGIN = new URL('.', import.meta.url).href;
const BASE = location.pathname.endsWith('/') ? location.pathname : location.pathname.replace(/[^/]*$/, '');
const api = path => ORIGIN + 'api/' + path;

document.body.insertAdjacentHTML('afterbegin', `<div class="top">
  <a class="mark" href="./" id="home" aria-label="golden turn cards"><span class="wordmark">golden turn</span><span class="product">cards</span></a>
  <label class="q"><svg class="ui-icon" aria-hidden="true"><use href="#ui-search-16"/></svg><input id="q" autocomplete="off" spellcheck="false" placeholder="Search cards, or a team like emory gy" autofocus><span class="hint">NDT-CEDA</span></label>
  <button class="ui-button" id="cartbtn">Cart <span class="count" id="cartn">0</span></button>
</div>
<div class="bar" id="filters">
  <span class="reading" id="reading" hidden><span id="readinglabel"></span><button class="icon-btn" id="readingx" aria-label="Search the words instead" title="Search the words instead"><svg class="ui-icon" aria-hidden="true"><use href="#ui-close-16"/></svg></button></span>
  <button class="ui-button" data-f="top" aria-pressed="false">Top teams</button>
  <button class="ui-button" data-f="elim" aria-pressed="false">Elims</button>
  <select data-f="season" aria-label="Season"><option value="">All seasons</option><option value="2026">2026-27</option><option value="2025">2025-26</option></select>
  <select data-f="since" aria-label="Since" id="since"><option value="">Any year</option></select>
  <select data-f="side" aria-label="Side"><option value="">Either side</option><option value="Aff">Aff</option><option value="Neg">Neg</option></select>
  <select data-f="school" aria-label="School" id="school"><option value="">Any school</option></select>
  <select data-f="author" aria-label="Author" id="author"><option value="">Any author</option></select>
</div>
<div class="main" id="main">
  <div class="results" id="results"><div class="empty">Type to search 85,842 cards from 10,598 NDT-CEDA round docs.</div></div>
  <div class="pane" id="pane"></div>
</div>
<div class="docmain" id="docview" hidden></div>
<div id="cart" hidden></div>`);
// The icon sprite is inlined: a <use> can only point into a same-origin file.
fetch(ORIGIN + 'icons.svg').then(r => r.text()).then(svg => {
  const holder = document.createElement('div');
  holder.hidden = true;
  holder.innerHTML = svg;
  document.body.prepend(holder);
});

const $ = id => document.getElementById(id);
const qEl = $('q'), resultsEl = $('results'), paneEl = $('pane'), docEl = $('docview');
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const icon = name => `<svg class="ui-icon" aria-hidden="true"><use href="#ui-${name}-16"/></svg>`;

const HL = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff',
  red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080',
  darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000' };
const DARK = new Set(['blue', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkGray', 'black']);
const hlStyle = hl => !hl ? '' : `background:${HL[hl] || hl};${DARK.has(hl) ? 'color:#fff;' : ''}`;

// Latency marks: keystroke to results painted, click to card painted. Read by bench/browser.js.
window.__lat = { keystroke: [], card: [] };
const afterPaint = fn => requestAnimationFrame(() => setTimeout(fn, 0));

const state = {
  hits: [], focus: 0, filters: {}, raw: false, reading: null, read: false, data: false,
  cache: new Map(), cards: new Map(), docs: new Map(), seq: 0, lastText: '',
  view: 'search', docCard: null, pushNext: false,
  zoom: Number(localStorage.getItem('zoom')) || 1,
  cart: JSON.parse(localStorage.getItem('cart') || '[]'),
};

// Runs as CardMirror draws them: [text, flags (1 underline, 2 emphasis, 4 cite, 8 bold), size, highlight].
function runHtml([text, flags, size, hl]) {
  const cls = [];
  if (flags & 4) cls.push('cr');
  else if (flags & 2) cls.push('e');
  else if (flags & 1) cls.push('u');
  if (flags & 8 && !(flags & 6)) cls.push('b');
  let style = hlStyle(hl);
  if (size && size !== 11 && !(flags & 4)) style += `font-size:${size}pt;`;
  return cls.length || style ? `<span${cls.length ? ` class="${cls.join(' ')}"` : ''}${style ? ` style="${style}"` : ''}>${esc(text)}</span>` : esc(text);
}
const paraHtml = runs => `<p>${runs.map(runHtml).join('')}</p>`;

// Read mode: only highlighted words, as they are read aloud. A skipped stretch that held a space
// leaves one, so "accuse" and "them" do not run together; a highlight inside a word stays joined.
function readParas(body) {
  return body.map(p => {
    const out = [];
    let gap = false;
    for (const r of p) {
      if (r[3]) {
        if (gap && out.length && !/^\s/.test(r[0]) && !/\s$/.test(out.at(-1)[0])) out.push([' ', 0, 11, '']);
        out.push(r);
        gap = false;
      } else if (/\s/.test(r[0])) gap = true;
    }
    return out;
  }).filter(p => p.length).map(p => `<p>${p.map(runHtml).join('')} </p>`).join('');
}

function snipHtml(snip) {
  return snip.map(([t, f, hl]) => t === ' ' && !f ? ' ' : `<span class="s"${hl ? ` style="${hlStyle(hl)}"` : ''}>${esc(t)}</span>`).join('');
}

// URL state: the query, its filters, whether a school or team reading was dismissed, and the
// card whose document is open. Back and forward restore exactly these.
function params(extra = {}) {
  const p = new URLSearchParams();
  if (qEl.value) p.set('q', qEl.value);
  for (const [k, v] of Object.entries(state.filters)) if (v) p.set(k, v);
  if (state.raw) p.set('raw', '1');
  for (const [k, v] of Object.entries(extra)) if (v != null) p.set(k, v);
  return p;
}
function setUrl(push, extra) {
  const url = BASE + '?' + params(extra).toString();
  if (url === location.pathname + location.search) return;
  const st = { view: extra?.doc ? 'doc' : extra?.card ? 'card' : 'search', fromSearch: !!(push && (extra?.doc || extra?.card)) };
  if (push) history.pushState(st, '', url);
  else history.replaceState(st, '', url);
}

// While the server answers a keystroke that extends the last query, the cards already on screen
// that still match are shown at once, so typing never waits on the network to narrow results.
const words = s => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
function refine(prev, text) {
  const ws = words(text);
  if (!ws.length) return [];
  const partial = !/\s$/.test(text);
  return prev.filter(h => {
    const hay = ' ' + words([h.tag, h.cite, h.rest, h.path, h.team, h.snip.map(x => x[0]).join(' ')].join(' ')).join(' ') + ' ';
    return ws.every((w, i) => (partial && i === ws.length - 1) ? hay.includes(' ' + w) : hay.includes(' ' + w + ' ') || hay.includes(' ' + w));
  });
}

async function search(full = false) {
  const t0 = performance.now();
  const qs = params().toString();
  const key = (full ? 'F' : 'S') + qs;
  const seq = ++state.seq;
  if (state.view === 'doc') closeDoc();
  if (state.view === 'card') closeCardScreen();
  // The first keystroke after moving somewhere (a document, the home page, back) starts a new
  // history entry; the rest of the typing edits it, so Back skips whole queries, not letters.
  setUrl(state.pushNext);
  state.pushNext = false;
  if (!qEl.value.trim()) { renderEmpty(); return; }
  let data = state.cache.get(key);
  if (!data && !full && state.lastText && qEl.value.startsWith(state.lastText) && state.hits.length) {
    const kept = refine(state.hits, qEl.value);
    if (kept.length) {
      state.hits = kept; state.focus = 0; renderResults(false);
      afterPaint(() => window.__lat.instant = (window.__lat.instant || []).concat(performance.now() - t0));
    }
  }
  state.lastText = qEl.value;
  if (!data) {
    // Earlier requests are left to finish rather than aborted: an abort on HTTP/1.1 closes the
    // connection and the next keystroke pays to reopen it. Their answers still fill the cache;
    // the sequence check below keeps a stale one off the screen.
    const r = await fetch(api(`${full ? 'search' : 'suggest'}?${qs}`));
    data = await r.json();
    if (state.cache.size > 500) state.cache.clear();
    state.cache.set(key, data);
  }
  if (seq !== state.seq) return;
  state.hits = data.hits;
  state.reading = data.reading || null;
  state.focus = 0;
  renderReading();
  renderResults(full);
  afterPaint(() => window.__lat.keystroke.push({ q: qEl.value, ms: performance.now() - t0 }));
  if (state.hits.length) showCard(state.hits[0].id, false);
}

function renderReading() {
  const r = state.reading;
  $('reading').hidden = !r;
  if (r) $('readinglabel').textContent = r.label;
}
$('readingx').addEventListener('click', () => { state.raw = true; search(); });

function renderEmpty() {
  state.hits = []; state.reading = null; renderReading();
  resultsEl.innerHTML = '<div class="empty">Type to search 85,842 cards from 10,598 NDT-CEDA round docs.</div>';
  paneEl.innerHTML = '';
}

// The team shown for a card is the one whose reading is displayed; when a team filter is on and
// the displayed reading is another team's, the filtered team is named instead.
function teamOf(h) {
  const r = state.reading;
  if (r && r.teams?.length && !r.teams.includes(h.team)) return r.label;
  return h.team;
}

function renderResults(full) {
  if (!state.hits.length) {
    resultsEl.innerHTML = '<div class="empty">No cards match. Try fewer words or clear a filter.</div>';
    paneEl.innerHTML = '';
    return;
  }
  resultsEl.innerHTML = `<div class="rhead"><span>${full ? 'Full search' : 'Top'} ${state.hits.length}</span><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> move <kbd>&crarr;</kbd> full search</span></div>` +
    state.hits.map((h, i) => `<div class="row${i === state.focus ? ' focus' : ''}" data-i="${i}">
<div class="where"><span class="path">${esc(h.path)}</span><span class="team">${esc(teamOf(h))}</span></div><div class="tag">${esc(h.tag)}</div>
<div class="cite"><b>${esc(h.cite)}</b> ${esc(h.rest)}</div><div class="snip">${snipHtml(h.snip)}</div></div>`).join('');
}

function setFocus(i) {
  if (!state.hits.length) return;
  state.focus = Math.max(0, Math.min(state.hits.length - 1, i));
  resultsEl.querySelector('.row.focus')?.classList.remove('focus');
  const row = resultsEl.querySelector(`.row[data-i="${state.focus}"]`);
  row?.classList.add('focus');
  row?.scrollIntoView({ block: 'nearest' });
  showCard(state.hits[state.focus].id, true);
}

function card(id) {
  if (!state.cards.has(id)) state.cards.set(id, fetch(api(`card/${id}`)).then(r => r.json()));
  return state.cards.get(id);
}

async function showCard(id, measure) {
  const t0 = performance.now();
  paneEl.dataset.id = id;
  const c = await card(id);
  if (paneEl.dataset.id !== String(id)) return;
  renderCard(c);
  if (measure) afterPaint(() => window.__lat.card.push(performance.now() - t0));
  // the next results are likely next: fetch them while idle
  for (const h of state.hits.slice(state.focus + 1, state.focus + 3)) card(h.id);
}

const roundOf = d => [d.tournament, d.round].filter(Boolean).join(' ');
const seasonOf = s => s ? `${s}-${String((s + 1) % 100).padStart(2, '0')}` : '';
const zoomControl = () => `<span class="zoom"><button class="icon-btn" data-zoom="-1" aria-label="Smaller" title="Smaller">${icon('minus')}</button><output data-zoom="0" title="Actual size">${Math.round(state.zoom * 100)}%</output><button class="icon-btn" data-zoom="1" aria-label="Larger" title="Larger">${icon('plus')}</button></span>`;

function renderCard(c) {
  const runs = c.runs || { cite: [], body: [] };
  const inCart = state.cart.some(x => x.id === c.id);
  const cite = state.read ? (runs.cite || []).filter(r => r[1] & 4) : (runs.cite || []);
  const body = state.read ? readParas(runs.body || []) : (runs.body || []).map(paraHtml).join('');
  const d = c.doc;
  paneEl.innerHTML = `<div class="acts">
<button class="ui-button phone" data-act="results">${icon('arrow-left')}Results</button>
<button class="ui-button primary" data-act="cart">${inCart ? 'In cart' : 'Add to cart'} <kbd>a</kbd></button>
<button class="ui-button" data-act="download" title="Download card">${icon('arrow-down')}<span class="lbl">Download card</span> <kbd>d</kbd></button>
<button class="ui-button" data-act="doc" title="Open in document">${icon('file')}<span class="lbl">Open in document</span> <kbd>&#8679;&crarr;</kbd></button>
<button class="ui-button" data-act="data" aria-pressed="${state.data}">Data</button></div>
<div class="cardbar"><div class="meta"><div class="who">${esc([[d.school, d.team].filter(Boolean).join(' '), d.side, roundOf(d), seasonOf(d.season)].filter(Boolean).join(', '))}</div>
<div class="where"><span class="path">${esc(c.path.filter(Boolean).join(' > '))}</span></div></div>${zoomControl()}
<span class="ui-segments"><button data-act="full" aria-pressed="${!state.read}">Full</button><button data-act="read" aria-pressed="${state.read}">Read</button></span></div>
<div class="card${state.read ? ' read' : ''}"><div class="ptag">${esc(c.tag)}</div>${state.read ? `<p>${cite.map(runHtml).join('')} </p>` : paraHtml(cite)}${body}</div>
${state.data ? dataHtml(c) : ''}`;
}

// The Data panel: a figure strip, one chart (readings per tournament, prelims and elims) and
// the table behind it. Colours are --ui-chart-1 and -2, in that order.
const DEPTH = ['Prelims', 'Doubles', 'Octas', 'Quarters', 'Semis', 'Finals'];
function dataHtml(c) {
  const d = c.data;
  const per = [...d.tournaments].sort((a, b) => (a[0] === 'Other') - (b[0] === 'Other') || (b[1] + b[2]) - (a[1] + a[2])).slice(0, 14);
  const prelims = d.tournaments.reduce((n, t) => n + t[1], 0), elims = d.tournaments.reduce((n, t) => n + t[2], 0);
  const W = 820, H = 210, top = 16, bottom = 40, gap = 10, left = 34, n = per.length;
  const peak = Math.max(1, ...per.map(t => t[1] + t[2])), mx = peak * 1.08;
  const y = v => top + (H - bottom - top) * (1 - v / mx);
  const bw = (W - left - gap * (n - 1)) / Math.max(n, 1);
  const parts = [];
  for (const f of [0.5, 1]) {
    const v = Math.max(1, Math.round(peak * f));
    parts.push(`<line x1="${left}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)" stroke-dasharray="2 3"/><text x="0" y="${y(v) + 4}" font-size="11" fill="#5f6368">${v}</text>`);
  }
  per.forEach(([t, p, e], i) => {
    const x = left + i * (bw + gap);
    const bar = (v0, v1, color, label, rounded) => {
      const yt = y(v1), h = y(v0) - yt - (v0 ? 2 : 0);
      return `<rect data-t="${esc(t)}" data-s="${label}" data-v="${v1 - v0}" x="${x}" y="${yt}" width="${bw}" height="${h}" rx="${rounded ? 2 : 0}" fill="${color}"/>` +
        (rounded ? `<rect x="${x}" y="${yt + 2}" width="${bw}" height="${Math.max(0, h - 2)}" fill="${color}" pointer-events="none"/>` : '');
    };
    if (p) parts.push(bar(0, p, 'var(--c1)', 'Prelims', !e));
    if (e) parts.push(bar(p, p + e, 'var(--c2)', 'Elims', true));
    parts.push(`<text x="${x + bw / 2}" y="${H - bottom + 16}" font-size="11" fill="#5f6368" text-anchor="middle">${esc(t)}</text>`);
  });
  parts.push(`<line x1="${left}" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--grid)"/>`);
  const rows = d.team_rows.map(([team, n, depth, top]) =>
    `<tr><td>${esc(team)}${top ? '<span class="pill">Top team</span>' : ''}</td><td class="n">${n}</td><td>${DEPTH[depth]}</td></tr>`).join('');
  return `<div class="data">
<dl class="stats"><div><dt>Readings</dt><dd>${d.readings}</dd></div><div><dt>Teams</dt><dd>${d.teams}</dd></div>
<div><dt>Elim readings</dt><dd>${d.elims}</dd></div><div><dt>Deepest round</dt><dd>${DEPTH[d.deepest]}</dd></div></dl>
<h3>Readings per tournament</h3>
<ul class="legend"><li><i style="background:var(--c1)"></i>Prelims ${prelims}</li><li><i style="background:var(--c2)"></i>Elims ${elims}</li></ul>
<div class="chart"><svg viewBox="0 0 ${W} ${H - 12}" role="img" aria-label="Readings per tournament">${parts.join('')}</svg><div class="tip" hidden></div></div>
<table><thead><tr><th>Team</th><th class="n">Readings</th><th>Deepest round</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

paneEl.addEventListener('pointermove', ev => {
  const chart = ev.target.closest('.chart');
  if (!chart) return;
  const tip = chart.querySelector('.tip'), r = ev.target.closest('rect[data-v]');
  if (!r) { tip.hidden = true; return; }
  const b = chart.getBoundingClientRect();
  tip.innerHTML = `${esc(r.dataset.t)}<br><i style="background:${r.getAttribute('fill')}"></i>${r.dataset.s} ${r.dataset.v}`;
  tip.hidden = false;
  tip.style.left = (ev.clientX - b.left + 12) + 'px';
  tip.style.top = (ev.clientY - b.top - 44) + 'px';
});

async function currentCard() {
  if (state.view === 'doc' && state.docCard) return state.docCard;
  const id = Number(paneEl.dataset.id);
  return id ? card(id) : null;
}

async function act(name) {
  const c = await currentCard();
  if (!c) return;
  if (name === 'results') { if (history.state?.view === 'card') history.back(); else { closeCardScreen(); setUrl(false); } return; }
  if (name === 'cart') toggleCart(c);
  else if (name === 'download') save(cardsDocx([c]), `${(c.cite || 'card').replace(/[^\w ]+/g, '').trim() || 'card'}.docx`);
  else if (name === 'doc') { setUrl(true, { doc: c.id }); openDoc(c); }
  else if (name === 'data') { state.data = !state.data; renderCard(c); }
  else if (name === 'read' || name === 'full') { state.read = name === 'read'; renderCard(c); }
}

for (const el of [paneEl, docEl]) {
  el.addEventListener('click', ev => {
    const b = ev.target.closest('[data-act]');
    if (b) act(b.dataset.act);
    const z = ev.target.closest('[data-zoom]');
    if (z) setZoom(z.dataset.zoom === '0' ? 1 : state.zoom * (z.dataset.zoom === '1' ? 1.1 : 1 / 1.1));
    if (ev.target.closest('[data-doc="back"]')) back();
    if (ev.target.closest('[data-doc="outline"]')) docEl.classList.toggle('show-outline');
    if (ev.target.classList.contains('outline-scrim')) docEl.classList.remove('show-outline');
  });
}
paneEl.addEventListener('pointerover', async ev => {
  if (ev.target.closest('[data-act="doc"]')) { const c = await currentCard(); if (c) docBlocks(c.doc.id); }
});
// On a phone the results and the card are separate screens: a tap opens the card as its own
// history entry, so the Results button and the phone's Back both return to the list.
const phone = matchMedia('(max-width: 760px)');
function openCardScreen(id) {
  state.view = 'card';
  document.body.classList.add('show-card');
  setUrl(true, { card: id });
  paneEl.scrollTop = 0;
}
function closeCardScreen() {
  document.body.classList.remove('show-card');
  if (state.view === 'card') state.view = 'search';
}
resultsEl.addEventListener('click', ev => {
  const row = ev.target.closest('.row');
  if (!row) return;
  setFocus(Number(row.dataset.i));
  if (phone.matches) openCardScreen(state.hits[state.focus].id);
});

// Zoom for card and document text: a pinch on a trackpad (a wheel event with ctrlKey), a pinch in
// Safari (gesture events), two fingers on a touch screen, or the minus and plus buttons.
function setZoom(z) {
  state.zoom = Math.min(3, Math.max(0.5, z));
  document.documentElement.style.setProperty('--z', state.zoom);
  localStorage.setItem('zoom', state.zoom);
  for (const o of document.querySelectorAll('.zoom output')) o.textContent = Math.round(state.zoom * 100) + '%';
}
setZoom(state.zoom);
for (const el of [paneEl, docEl]) {
  el.addEventListener('wheel', ev => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    // a trackpad pinch sends small deltas, a mouse wheel large ones: at most 10% a step
    setZoom(state.zoom * Math.exp(-Math.max(-10, Math.min(10, ev.deltaY)) * 0.01));
  }, { passive: false });
  let start = 1;
  el.addEventListener('gesturestart', ev => { ev.preventDefault(); start = state.zoom; });
  el.addEventListener('gesturechange', ev => { ev.preventDefault(); setZoom(start * ev.scale); });
  const touches = new Map();
  let pinch = null;
  el.addEventListener('pointerdown', ev => { if (ev.pointerType === 'touch') touches.set(ev.pointerId, ev); });
  el.addEventListener('pointermove', ev => {
    if (!touches.has(ev.pointerId)) return;
    touches.set(ev.pointerId, ev);
    if (touches.size !== 2) return;
    const [a, b] = [...touches.values()];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!pinch) pinch = { dist, zoom: state.zoom };
    else setZoom(pinch.zoom * dist / pinch.dist);
  });
  const end = ev => { touches.delete(ev.pointerId); if (touches.size < 2) pinch = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.style.touchAction = 'pan-x pan-y';
}

// Cart: kept in localStorage, downloaded as one docx in the order added.
function saveCart() {
  localStorage.setItem('cart', JSON.stringify(state.cart));
  $('cartn').textContent = state.cart.length;
}
function toggleCart(c) {
  const i = state.cart.findIndex(x => x.id === c.id);
  if (i >= 0) state.cart.splice(i, 1);
  else state.cart.push({ id: c.id, tag: c.tag, cite: c.cite || '' });
  saveCart();
  if (state.view === 'search') renderCard(c);
  if (!$('cart').hidden) renderCart();
}
function renderCart() {
  const el = $('cart');
  el.hidden = false;
  el.innerHTML = `<div class="scrim" data-cart="close"></div><aside class="drawer"><header><p class="ptitle">Cart</p>
<button class="ui-button" data-cart="close">Close <kbd>esc</kbd></button></header>
<div class="list">${state.cart.map((x, i) => `<div class="item"><div><div class="tag">${esc(x.tag)}</div><div class="cite"><b>${esc(x.cite)}</b></div></div><button class="icon-btn" data-rm="${i}" aria-label="Remove" title="Remove">${icon('close')}</button></div>`).join('') || '<div class="empty">No cards yet. Press <kbd>a</kbd> on a card to add it.</div>'}</div>
<footer><button class="ui-button primary full" data-cart="download"${state.cart.length ? '' : ' disabled'}>Download ${state.cart.length} card${state.cart.length === 1 ? '' : 's'}</button>
<button class="ui-button full" data-cart="clear">Clear cart</button></footer></aside>`;
}
$('cart').addEventListener('click', async ev => {
  const rm = ev.target.closest('[data-rm]');
  if (rm) { state.cart.splice(Number(rm.dataset.rm), 1); saveCart(); renderCart(); return; }
  const a = ev.target.closest('[data-cart]')?.dataset.cart;
  if (a === 'close') $('cart').hidden = true;
  if (a === 'clear') { state.cart = []; saveCart(); renderCart(); }
  if (a === 'download') save(cardsDocx(await Promise.all(state.cart.map(x => card(x.id)))), `cards-${state.cart.length}.docx`);
});
$('cartbtn').addEventListener('click', renderCart);

// A card inside its document: the outline on the left, the document opened at the card. The
// document is cut into whole pieces (a heading, or a card with all its paragraphs) so no piece
// is ever split; the pieces around the card are drawn first and the rest follow in idle time,
// the browser's scroll anchoring keeping the card in place as they arrive.
function docBlocks(id) {
  if (!state.docs.has(id)) state.docs.set(id, fetch(api(`doc/${id}`)).then(r => r.json()));
  return state.docs.get(id);
}

// The document cut into whole pieces (a heading, or a card with all its paragraphs), with the
// piece each heading or tag starts, so the outline can draw up to any of them before jumping.
function pieces(blocks, c) {
  const out = [], at = new Map();
  let tags = -1, target = -1;
  blocks.forEach(([role, runs], i) => {
    const text = runs.map(r => r[0]).join('');
    if (role >= 1 && role <= 3) { at.set(i, out.length); out.push({ html: `<h${role} id="b${i}">${esc(text)}</h${role}>`, head: true }); }
    else if (role === 4) {
      tags++;
      const here = tags === c.idx;
      if (here) target = out.length;
      at.set(i, out.length);
      out.push({ html: `<div class="dc${here ? ' target' : ''}" id="b${i}"><h4>${esc(text)}</h4>`, open: true });
    } else {
      const last = out.at(-1);
      if (last?.open) last.html += paraHtml(runs);
      else out.push({ html: paraHtml(runs) });
    }
  });
  for (const p of out) if (p.open) p.html += '</div>';
  return { out, at, target };
}

// The outline as CardMirror's navigation draws it: pockets, hats and blocks, with each card's
// tag under its block. Pockets and hats start open; of the blocks, only the one holding the
// opened card does.
function outlineTree(blocks) {
  const root = { level: 0, kids: [] }, stack = [root];
  blocks.forEach(([role, runs], i) => {
    if (role < 1 || role > 4) return;
    const node = { i, level: role, text: runs.map(r => r[0]).join('').trim(), kids: [], parent: null };
    while (stack.length > 1 && stack.at(-1).level >= role) stack.pop();
    node.parent = stack.at(-1);
    node.parent.kids.push(node);
    stack.push(node);
  });
  return root;
}
function outlineHtml(nodes, open) {
  return '<ul>' + nodes.map(n => `<li class="o${n.level}${open.has(n) ? ' open' : ''}" data-b="${n.i}"><div class="orow">` +
    (n.kids.length ? `<button class="tw" tabindex="-1" aria-label="Show or hide">${icon('chevron-down')}</button>` : '<span class="tw"></span>') +
    `<span class="otext">${esc(n.text) || '&nbsp;'}</span></div>${n.kids.length ? outlineHtml(n.kids, open) : ''}</li>`).join('') + '</ul>';
}

async function openDoc(c) {
  const t0 = performance.now();
  state.view = 'doc';
  state.docCard = c;
  const blocks = await docBlocks(c.doc.id);
  if (state.docCard !== c) return;
  const { out, at, target } = pieces(blocks, c);
  let start = Math.max(0, target);
  while (start > 0 && !out[start].head && target - start < 20) start--;
  const end = Math.min(out.length, Math.max(target, 0) + 30);
  const tree = outlineTree(blocks);
  const open = new Set();
  const walk = n => { for (const k of n.kids) { if (k.level <= 2) open.add(k); walk(k); } };
  walk(tree);
  const targetBlock = [...at].find(([, p]) => p === target)?.[0];
  const find = (n, i) => { for (const k of n.kids) { if (k.i === i) return k; const f = find(k, i); if (f) return f; } return null; };
  for (let n = find(tree, targetBlock)?.parent; n && n.level; n = n.parent) open.add(n);
  const d = c.doc;
  docEl.classList.remove('show-outline');
  docEl.innerHTML = `<div class="outline-scrim"></div><nav class="outline">${outlineHtml(tree.kids, open)}</nav><div class="pane" id="docpane">
<div class="acts"><button class="ui-button" data-doc="back">${icon('arrow-left')}<span class="lbl">Results</span> <kbd>esc</kbd></button>
<button class="ui-button phone" data-doc="outline">Outline</button><span class="grow"></span>${zoomControl()}
<button class="ui-button primary" data-act="cart">Add<span class="lbl"> card</span> to cart <kbd>a</kbd></button>
<button class="ui-button" data-act="download" title="Download card">${icon('arrow-down')}<span class="lbl">Download card</span> <kbd>d</kbd></button></div>
<p class="ptitle">${esc([[d.school, d.team].filter(Boolean).join(' '), d.side, roundOf(d)].filter(Boolean).join(', '))}</p>
<div class="crumbs">${esc(seasonOf(d.season))} &nbsp; ${esc(d.path.split('/').pop())}</div>
<div class="crumbs">${esc(c.path.filter(Boolean).join(' > '))}</div>
<div class="doc" id="doctext">${out.slice(start, end).map(p => p.html).join('')}</div></div>`;
  $('main').hidden = true;
  docEl.hidden = false;
  document.body.classList.add('show-doc');
  docEl.querySelector('.target')?.scrollIntoView({ block: 'start' });
  afterPaint(() => window.__lat.doc = (window.__lat.doc || []).concat(performance.now() - t0));

  const text = $('doctext'), pane = $('docpane'), nav = docEl.querySelector('.outline');
  const view = { before: start, after: end };
  // Drawing above what is on screen pushes it down; move the scroll by exactly as much, so a
  // jump or the reader's place never drifts back toward the opened card. The browser's own
  // scroll anchoring does this too, but not at the very top of the pane.
  const above = html => {
    const h = pane.scrollHeight;
    text.insertAdjacentHTML('afterbegin', html);
    pane.scrollTop += pane.scrollHeight - h;
  };
  // Draw every piece from what is shown up to piece p (and a little past it).
  const reach = p => {
    if (p < view.before) { above(out.slice(p, view.before).map(x => x.html).join('')); view.before = p; }
    if (p >= view.after) { const e = Math.min(out.length, p + 30); text.insertAdjacentHTML('beforeend', out.slice(view.after, e).map(x => x.html).join('')); view.after = e; }
  };
  // The row for block i, or its nearest shown ancestor if a closed branch hides it.
  const rowFor = i => {
    let li = nav.querySelector(`li[data-b="${i}"]`);
    for (let p = li?.parentElement.closest('li'); p; p = p.parentElement.closest('li')) if (!p.classList.contains('open')) li = p;
    return li;
  };
  let here = null;
  const mark = (i, reveal) => {
    const li = rowFor(i);
    if (!li || li === here) return;
    here?.classList.remove('here');
    li.classList.add('here');
    here = li;
    if (reveal) li.querySelector('.orow').scrollIntoView({ block: 'nearest' });
  };
  if (targetBlock != null) { mark(targetBlock, false); here?.querySelector('.orow').scrollIntoView({ block: 'center' }); }

  nav.addEventListener('click', ev => {
    if (ev.target.closest('.scrimx')) { docEl.classList.remove('show-outline'); return; }
    const li = ev.target.closest('li');
    if (!li) return;
    if (ev.target.closest('.tw')) { li.classList.toggle('open'); return; }
    docEl.classList.remove('show-outline');
    const i = Number(li.dataset.b);
    reach(at.get(i));
    document.getElementById('b' + i)?.scrollIntoView({ block: 'start' });
    if (li.querySelector('ul') && !li.classList.contains('open')) li.classList.add('open');
    mark(i, false);
  });
  // The outline follows the reading position: the last heading or tag above the top of the pane.
  let ticking = false;
  pane.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const top = pane.getBoundingClientRect().top + 100;
      const els = text.querySelectorAll('h1[id],h2[id],h3[id],.dc[id]');
      let last = els[0];
      for (const el of els) {
        if (el.getBoundingClientRect().top > top) break;
        last = el;
      }
      if (last) mark(Number(last.id.slice(1)), true);
    });
  });

  const idle = window.requestIdleCallback || (f => setTimeout(f, 1));
  const step = () => {
    if (!document.contains(text)) return;
    if (view.after < out.length) { const e = Math.min(out.length, view.after + 60); text.insertAdjacentHTML('beforeend', out.slice(view.after, e).map(p => p.html).join('')); view.after = e; }
    if (view.before > 0) { const s = Math.max(0, view.before - 60); above(out.slice(s, view.before).map(p => p.html).join('')); view.before = s; }
    if (view.before > 0 || view.after < out.length) idle(step);
  };
  idle(step);
}

function closeDoc() {
  state.view = 'search';
  state.docCard = null;
  docEl.hidden = true;
  docEl.innerHTML = '';
  document.body.classList.remove('show-doc');
  $('main').hidden = false;
}

// Back from a document: through history when the document was opened from here, so the
// browser's own Back and this button agree.
function back() {
  if (history.state?.fromSearch) history.back();
  else { closeDoc(); setUrl(false); }
}

// Back and forward: put the query, filters and view back as the URL has them.
async function restore() {
  const p = new URLSearchParams(location.search);
  qEl.value = p.get('q') || '';
  state.raw = p.get('raw') === '1';
  state.filters = {};
  for (const el of document.querySelectorAll('#filters [data-f]')) {
    const v = p.get(el.dataset.f) || '';
    state.filters[el.dataset.f] = v;
    if (el.tagName === 'SELECT') el.value = v;
    else el.setAttribute('aria-pressed', String(!!v));
  }
  state.lastText = '';
  const docId = Number(p.get('doc'));
  if (docId) {
    openDoc(await card(docId));
    return;
  }
  closeDoc();
  closeCardScreen();
  state.pushNext = false;
  if (qEl.value) await search(); else renderEmpty();
  const cardId = Number(p.get('card'));
  if (cardId) { state.view = 'card'; document.body.classList.add('show-card'); showCard(cardId, false); }
  state.pushNext = true;
}
window.addEventListener('popstate', restore);

$('home').addEventListener('click', ev => {
  ev.preventDefault();
  qEl.value = ''; state.raw = false; state.lastText = '';
  closeDoc();
  history.pushState({ view: 'search' }, '', BASE);
  renderEmpty();
  state.pushNext = true;
  qEl.focus();
});

// Filters: two toggles and the design system's selects.
$('filters').addEventListener('click', ev => {
  const b = ev.target.closest('button[data-f]');
  if (!b) return;
  const f = b.dataset.f;
  state.filters[f] = state.filters[f] ? '' : '1';
  b.setAttribute('aria-pressed', String(!!state.filters[f]));
  search();
});
$('filters').addEventListener('change', ev => {
  const f = ev.target.dataset?.f;
  if (!f) return;
  state.filters[f] = ev.target.value;
  search();
});
const sinceEl = $('since');
for (let y = new Date().getFullYear(); y >= 2000; y--) sinceEl.add(new Option(`Since ${y}`, String(y)));
for (const y of [1990, 1980, 1970]) sinceEl.add(new Option(`Since ${y}`, String(y)));
fetch(api('facets')).then(r => r.json()).then(f => {
  for (const [value, label] of f.schools) $('school').add(new Option(label, value));
  for (const [value, label] of f.authors) $('author').add(new Option(label, value));
  const p = new URLSearchParams(location.search);
  if (p.get('school')) $('school').value = p.get('school');
  if (p.get('author')) $('author').value = p.get('author');
});
installControls(document, { iconURL: '', selectsOnly: true });

qEl.addEventListener('input', () => { state.raw = false; search(); });
document.addEventListener('keydown', ev => {
  const inInput = ev.target === qEl || ev.target.closest('#filters');
  if (ev.key === 'Escape') {
    if (!$('cart').hidden) $('cart').hidden = true;
    else if (state.view === 'doc') back();
    return;
  }
  if (ev.key === '/' && !inInput) { ev.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (state.view === 'search') {
    if (ev.key === 'ArrowDown' || (!inInput && ev.key === 'j')) { ev.preventDefault(); setFocus(state.focus + 1); return; }
    if (ev.key === 'ArrowUp' || (!inInput && ev.key === 'k')) { ev.preventDefault(); setFocus(state.focus - 1); return; }
  }
  if (ev.key === 'Enter' && ev.shiftKey) { ev.preventDefault(); act('doc'); return; }
  if (ev.key === 'Enter' && ev.target === qEl) { ev.preventDefault(); search(true); return; }
  if (inInput || ev.metaKey || ev.ctrlKey) return;
  if (ev.key === 'a') act('cart');
  if (ev.key === 'd') act('download');
});

saveCart();
history.replaceState({ view: new URLSearchParams(location.search).get('doc') ? 'doc' : 'search', fromSearch: false }, '', location.href);
restore();
