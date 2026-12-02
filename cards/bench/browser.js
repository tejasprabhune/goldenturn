// Type queries into the real UI and report keystroke-to-paint and card-to-paint latency.
//   node bench/browser.js http://localhost:8080 bench/queries.txt [delayMs] [shotDir]
const { chromium } = require('playwright');
const fs = require('fs');
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.round(p / 100 * (s.length - 1)))]; };

(async () => {
  const [base, qfile, delay = '120', shots, rtt = '0'] = process.argv.slice(2);
  const queries = fs.readFileSync(qfile, 'utf8').split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  const b = await chromium.launch({ proxy: process.env.HTTPS_PROXY && !base.includes('localhost') ? { server: process.env.HTTPS_PROXY } : undefined });
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  // a simulated network round trip on every API call, to see what the user sees from afar
  if (Number(rtt)) await p.route('**/api/**', async r => { await new Promise(f => setTimeout(f, Number(rtt))); await r.continue(); });
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => m.type() === 'error' && errors.push(m.text()));
  const t0 = Date.now();
  await p.goto(base, { waitUntil: 'load' });
  const loadMs = Date.now() - t0;
  const q = p.locator('#q');
  for (const text of queries) {
    await q.fill('');
    await q.pressSequentially(text, { delay: Number(delay) });
    await p.waitForTimeout(60);
    for (let i = 0; i < 2; i++) { await p.keyboard.press('ArrowDown'); await p.waitForTimeout(40); }
  }
  await p.waitForTimeout(300);
  const lat = await p.evaluate(() => window.__lat);
  const k = lat.keystroke.map(x => x.ms), c = lat.card;
  console.log(`page load ${loadMs} ms; ${k.length} keystrokes painted, ${c.length} card switches`);
  console.log(`  keystroke to results painted  p50 ${pct(k,50).toFixed(1)}  p95 ${pct(k,95).toFixed(1)}  p99 ${pct(k,99).toFixed(1)}  max ${Math.max(...k).toFixed(1)} ms`);
  const inst = lat.instant || [];
  if (inst.length) console.log(`  instant refinement painted     p50 ${pct(inst,50).toFixed(1)}  p95 ${pct(inst,95).toFixed(1)}  (${inst.length} of ${k.length} keystrokes)`);
  console.log(`  arrow to card painted         p50 ${pct(c,50).toFixed(1)}  p95 ${pct(c,95).toFixed(1)}  p99 ${pct(c,99).toFixed(1)}  max ${Math.max(...c).toFixed(1)} ms`);
  if (shots) {
    await q.fill(''); await q.pressSequentially('cap k', { delay: 80 }); await p.waitForTimeout(300);
    await p.screenshot({ path: `${shots}/ui-search.png` });
    await p.click('[data-act="data"]'); await p.waitForTimeout(200);
    await p.evaluate(() => document.querySelector('.data').scrollIntoView());
    await p.screenshot({ path: `${shots}/ui-data.png` });
    await p.click('[data-act="data"]');
    const td = Date.now(); await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target'); 
    console.log(`  open in document (fetch + render) ${Date.now() - td} ms`);
    await p.waitForTimeout(200);
    await p.screenshot({ path: `${shots}/ui-document.png` });
  }
  if (errors.length) console.log('page errors:', errors.slice(0, 5));
  await b.close();
})();
