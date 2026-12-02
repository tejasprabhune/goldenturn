// card search: search as you type, a card pane, the opt-in Data panel, a card inside its
// document, and a cart that downloads as one .docx. No framework: every keystroke is one
// fetch on a warm connection and one innerHTML.

import { cardsDocx, save } from './docx.js';

const $ = id => document.getElementById(id);
const qEl = $('q'), resultsEl = $('results'), paneEl = $('pane');
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const HL = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff',
  red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080',
  darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000' };
const DARK = new Set(['blue', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkGray', 'black']);
const hlStyle = hl => !hl ? '' : `background:${HL[hl] || hl};${DARK.has(hl) ? 'color:#fff;' : ''}`;

// Latency marks: keystroke to results painted, click to card painted. Read by bench/browser.js.
window.__lat = { keystroke: [], card: [] };
const afterPaint = fn => requestAnimationFrame(() => setTimeout(fn, 0));

const state = {
  hits: [], focus: 0, filters: {}, read: false, data: false,
  cache: new Map(), cards: new Map(), inflight: null, seq: 0,
  cart: JSON.parse(localStorage.getItem('cart') || '[]'),
};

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

function snipHtml(snip) {
  return snip.map(([t, f, hl]) => t === ' ' && !f ? ' ' : `<span class="s"${hl ? ` style="${hlStyle(hl)}"` : ''}>${esc(t)}</span>`).join('');
}

function query() {
  const p = new URLSearchParams({ q: qEl.value });
  for (const [k, v] of Object.entries(state.filters)) if (v) p.set(k, v);
  return p.toString();
}

// While the server answers a keystroke that extends the last query, the cards already on screen
// that still match are shown at once, so typing never waits on the network to narrow results.
const words = s => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
function refine(prev, text) {
  const ws = words(text);
  if (!ws.length) return [];
  const partial = !/\s$/.test(text);
  return prev.filter(h => {
    const hay = ' ' + words([h.tag, h.cite, h.rest, h.path, h.snip.map(x => x[0]).join(' ')].join(' ')).join(' ') + ' ';
    return ws.every((w, i) => (partial && i === ws.length - 1) ? hay.includes(' ' + w) : hay.includes(' ' + w + ' ') || hay.includes(' ' + w));
  });
}

async function search(full = false) {
  const t0 = performance.now();
  const qs = query();
  const key = (full ? 'F' : 'S') + qs;
  const seq = ++state.seq;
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
    const r = await fetch(`/api/${full ? 'search' : 'suggest'}?${qs}`);
    data = await r.json();
    if (state.cache.size > 500) state.cache.clear();
    state.cache.set(key, data);
  }
  if (seq !== state.seq) return;
  state.hits = data.hits;
  state.focus = 0;
  renderResults(full);
  afterPaint(() => window.__lat.keystroke.push({ q: qEl.value, ms: performance.now() - t0, cached: data === state.cache.get(key) && false }));
  if (state.hits.length) showCard(state.hits[0].id, false);
  history.replaceState(null, '', '?' + qs);
}

function renderEmpty() {
  state.hits = [];
  resultsEl.innerHTML = '<div class="empty">Type to search 85,842 cards from 10,598 NDT-CEDA round docs.</div>';
  paneEl.innerHTML = '';
}

function renderResults(full) {
  if (!state.hits.length) {
    resultsEl.innerHTML = '<div class="empty">No cards match. Try fewer words or clear a filter.</div>';
    paneEl.innerHTML = '';
    return;
  }
  resultsEl.innerHTML = `<div class="rhead"><span>${full ? 'Full search' : 'Top'} ${state.hits.length}</span><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> move <kbd>&crarr;</kbd> full search</span></div>` +
    state.hits.map((h, i) => `<div class="row${i === state.focus ? ' focus' : ''}" data-i="${i}">
<div class="where">${esc(h.path)}</div><div class="tag">${esc(h.tag)}</div>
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

async function card(id) {
  let c = state.cards.get(id);
  if (!c) {
    c = fetch(`/api/card/${id}`).then(r => r.json());
    state.cards.set(id, c);
  }
  return c;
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

function renderCard(c) {
  const runs = c.runs || { cite: [], body: [] };
  const inCart = state.cart.some(x => x.id === c.id);
  let cite = runs.cite || [], body = runs.body || [];
  if (state.read) {
    cite = cite.filter(r => r[1] & 4);
    body = body.map(p => p.filter(r => r[3])).filter(p => p.length);
  }
  paneEl.innerHTML = `<div class="acts">
<button class="btn primary" data-act="cart">${inCart ? 'In cart' : 'Add to cart'} <kbd>a</kbd></button>
<button class="btn" data-act="download">Download card <kbd>d</kbd></button>
<button class="btn" data-act="doc">Open in document <kbd>&#8679;&crarr;</kbd></button>
<button class="btn${state.data ? ' on' : ''}" data-act="data">Data</button>
<span class="grow"></span>
<span class="seg"><button class="${state.read ? '' : 'on'}" data-act="full">Full</button><button class="${state.read ? 'on' : ''}" data-act="read">Read</button></span></div>
<div class="where">${esc(c.path.filter(Boolean).join(' > '))}</div>
<div class="card${state.read ? ' read' : ''}"><div class="ptag">${esc(c.tag)}</div>${paraHtml(cite)}${body.map(paraHtml).join('')}</div>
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
  const id = Number(paneEl.dataset.id);
  return id ? card(id) : null;
}

async function act(name) {
  const c = await currentCard();
  if (!c) return;
  if (name === 'cart') toggleCart(c);
  else if (name === 'download') save(cardsDocx([c]), `${(c.cite || 'card').replace(/[^\w ]+/g, '').trim() || 'card'}.docx`);
  else if (name === 'doc') openDoc(c);
  else if (name === 'data') { state.data = !state.data; renderCard(c); }
  else if (name === 'read' || name === 'full') { state.read = name === 'read'; renderCard(c); }
}

paneEl.addEventListener('pointerover', async ev => {
  if (ev.target.closest('[data-act="doc"]')) { const c = await currentCard(); if (c) docBlocks(c.doc.id); }
});
paneEl.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]');
  if (b) act(b.dataset.act);
});
resultsEl.addEventListener('click', ev => {
  const row = ev.target.closest('.row');
  if (row) setFocus(Number(row.dataset.i));
});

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
  renderCard(c);
  if (!$('cart').hidden) renderCart();
}
function renderCart() {
  const el = $('cart');
  el.hidden = false;
  el.innerHTML = `<div class="scrim" data-cart="close"></div><aside class="drawer"><header><p class="ptitle">Cart</p>
<button class="btn" data-cart="close">Close <kbd>esc</kbd></button></header>
<div class="list">${state.cart.map((x, i) => `<div class="item"><div><div class="tag">${esc(x.tag)}</div><div class="cite"><b>${esc(x.cite)}</b></div></div><button data-rm="${i}" title="Remove">&times;</button></div>`).join('') || '<div class="empty">No cards yet. Press <kbd>a</kbd> on a card to add it.</div>'}</div>
<footer><button class="btn primary full" data-cart="download"${state.cart.length ? '' : ' disabled'}>Download ${state.cart.length} card${state.cart.length === 1 ? '' : 's'}</button>
<button class="btn full" data-cart="clear">Clear cart</button></footer></aside>`;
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
// blocks around the card are drawn first; the rest follow in idle time, and the browser's
// scroll anchoring keeps the card in place as they arrive.
const docs = new Map();
function docBlocks(id) {
  if (!docs.has(id)) docs.set(id, fetch(`/api/doc/${id}`).then(r => r.json()));
  return docs.get(id);
}

function blockHtml(blocks, c) {
  let tags = -1, open = false, target = -1;
  const parts = [];
  blocks.forEach(([role, runs], i) => {
    let h = '';
    if (role >= 1 && role <= 4 && open) { h += '</div>'; open = false; }
    if (role >= 1 && role <= 3) h += `<h${role} id="b${i}">${esc(runs.map(r => r[0]).join(''))}</h${role}>`;
    else if (role === 4) {
      tags++;
      if (tags === c.idx) target = i;
      h += `<div class="dc${tags === c.idx ? ' target' : ''}" id="b${i}"><h4>${esc(runs.map(r => r[0]).join(''))}</h4>`;
      open = true;
    } else h += paraHtml(runs);
    parts.push(h);
  });
  if (open) parts[parts.length - 1] += '</div>';
  return { parts, target };
}

async function openDoc(c) {
  const t0 = performance.now();
  const blocks = await docBlocks(c.doc.id);
  const { parts, target } = blockHtml(blocks, c);
  // the window: back to the heading above the card, forward 60 blocks, cut at block boundaries
  let start = target;
  while (start > 0 && !(blocks[start][0] >= 1 && blocks[start][0] <= 3) && target - start < 40) start--;
  while (start > 0 && blocks[start][0] !== 4 && !(blocks[start][0] >= 1 && blocks[start][0] <= 3)) start--;
  let end = Math.min(blocks.length, target + 60);
  while (end < blocks.length && !(blocks[end][0] >= 1 && blocks[end][0] <= 4)) end++;
  const outline = blocks.map(([role, runs], i) => role >= 1 && role <= 3
    ? `<a class="l${role}" href="#b${i}">${esc(runs.map(r => r[0]).join('')) || '&nbsp;'}</a>` : '').join('');
  const view = $('docview');
  view.innerHTML = `<nav class="outline">${outline}</nav><div class="pane" id="docpane">
<div class="acts"><button class="btn" data-doc="back">&larr; Results <kbd>esc</kbd></button><span class="grow"></span>
<button class="btn primary" data-act="cart">Add card to cart <kbd>a</kbd></button>
<button class="btn" data-act="download">Download card <kbd>d</kbd></button></div>
<p class="ptitle">${esc([c.doc.school, c.doc.team].join(' '))}, ${esc(c.doc.side)}, ${esc(c.doc.tournament)} ${esc(c.doc.round)}</p>
<div class="crumbs">${esc(c.doc.path.split('/').pop())}</div>
<div class="crumbs">${esc(c.path.filter(Boolean).join(' > '))}</div>
<div class="doc" id="doctext">${parts.slice(start, end).join('')}</div></div>`;
  $('main').hidden = true;
  view.hidden = false;
  document.getElementById('b' + target)?.scrollIntoView({ block: 'start' });
  const above = [...view.querySelectorAll('.outline a')].filter(a => Number(a.getAttribute('href').slice(2)) <= target).pop();
  above?.classList.add('here');
  above?.scrollIntoView({ block: 'center' });
  afterPaint(() => window.__lat.doc = (window.__lat.doc || []).concat(performance.now() - t0));
  // the rest, in chunks, after the first paint
  const text = document.getElementById('doctext');
  const idle = window.requestIdleCallback || (f => setTimeout(f, 1));
  let before = start, after = end;
  const step = () => {
    if (!document.contains(text)) return;
    if (after < parts.length) { text.insertAdjacentHTML('beforeend', parts.slice(after, after + 150).join('')); after += 150; }
    if (before > 0) { const s = Math.max(0, before - 150); text.insertAdjacentHTML('afterbegin', parts.slice(s, before).join('')); before = s; }
    if (before > 0 || after < parts.length) idle(step);
  };
  idle(step);
}
$('docview').addEventListener('click', ev => {
  if (ev.target.closest('[data-doc="back"]')) closeDoc();
  const b = ev.target.closest('[data-act]');
  if (b) act(b.dataset.act);
});
function closeDoc() { $('docview').hidden = true; $('main').hidden = false; }

// Filters
$('filters').addEventListener('click', ev => {
  const chip = ev.target.closest('button.chip');
  if (!chip) return;
  const f = chip.dataset.f;
  state.filters[f] = state.filters[f] ? '' : '1';
  chip.classList.toggle('set', !!state.filters[f]);
  search();
});
$('filters').addEventListener('change', ev => {
  const f = ev.target.dataset.f;
  if (!f) return;
  state.filters[f] = ev.target.value.trim();
  ev.target.closest('.chip').classList.toggle('set', !!state.filters[f]);
  search();
});

qEl.addEventListener('input', () => search());
document.addEventListener('keydown', ev => {
  const inInput = ev.target === qEl || ev.target.closest('#filters');
  if (ev.key === 'Escape') {
    if (!$('cart').hidden) $('cart').hidden = true;
    else if (!$('docview').hidden) closeDoc();
    return;
  }
  if (ev.key === '/' && !inInput) { ev.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (ev.key === 'ArrowDown' || (!inInput && ev.key === 'j')) { ev.preventDefault(); setFocus(state.focus + 1); return; }
  if (ev.key === 'ArrowUp' || (!inInput && ev.key === 'k')) { ev.preventDefault(); setFocus(state.focus - 1); return; }
  if (ev.key === 'Enter' && ev.shiftKey) { ev.preventDefault(); act('doc'); return; }
  if (ev.key === 'Enter' && ev.target === qEl) { ev.preventDefault(); search(true); return; }
  if (inInput || ev.metaKey || ev.ctrlKey) return;
  if (ev.key === 'a') act('cart');
  if (ev.key === 'd') act('download');
});

saveCart();
const initial = new URLSearchParams(location.search);
if (initial.get('q')) { qEl.value = initial.get('q'); search(); }
