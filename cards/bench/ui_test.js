const { chromium } = require('playwright');
// Browser checks of the UI's behaviour: node bench/ui_test.js [base URL] [screenshot dir]
const BASE = process.argv[2] || 'http://localhost:8080', S = process.argv[3] || '/tmp';
(async () => {
  const b = await chromium.launch({ proxy: process.env.HTTPS_PROXY && !BASE.includes('localhost') ? { server: process.env.HTTPS_PROXY } : undefined });
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', e => errors.push(String(e))); p.on('console', m => m.type() === 'error' && errors.push(m.text()));
  const ok = (name, cond) => console.log((cond ? 'PASS ' : 'FAIL ') + name);
  await p.goto(BASE + '/');
  const q = p.locator('#q');
  await q.pressSequentially('afropess', { delay: 60 }); await p.waitForTimeout(400);
  ok('search shows results', await p.locator('.row').count() > 5);
  await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target');
  ok('doc open, url has doc', p.url().includes('doc='));
  await p.screenshot({ path: `${S}/t-doc.png` });
  await p.click('[data-doc="back"]'); await p.waitForTimeout(300);
  ok('Results button returns to search', await p.locator('#main').isVisible() && p.url().includes('q=afropess') && !p.url().includes('doc='));
  await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target');
  await p.goBack(); await p.waitForTimeout(400);
  ok('browser Back from doc returns to search', await p.locator('#main').isVisible() && (await q.inputValue()) === 'afropess');
  await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target');
  await q.click(); await q.fill(''); await q.pressSequentially('heg good', { delay: 60 }); await p.waitForTimeout(400);
  ok('typing in doc view shows search', await p.locator('#main').isVisible() && await p.locator('#docview').isHidden());
  await p.click('#home'); await p.waitForTimeout(200);
  ok('logo clears', (await q.inputValue()) === '');
  await p.goBack(); await p.waitForTimeout(500);
  ok('Back after logo restores previous query', (await q.inputValue()) === 'heg good' && await p.locator('.row').count() > 5);
  // read mode on the Baraka card
  await q.fill(''); await q.pressSequentially('petty bourgeois intellectual elitism', { delay: 30 }); await p.waitForTimeout(500);
  await p.click('[data-act="read"]'); await p.waitForTimeout(200);
  await p.screenshot({ path: `${S}/t-read.png` });
  const readText = await p.locator('.card.read').innerText();
  ok('read mode keeps word gaps', !/accusethem|launchedcounter/.test(readText));
  console.log('  read sample:', readText.slice(120, 330).replace(/\n/g, ' '));
  await p.click('[data-act="full"]');
  // team reading
  await q.fill(''); await q.pressSequentially('emory gy', { delay: 60 }); await p.waitForTimeout(500);
  ok('emory gy read as a team', (await p.locator('#readinglabel').innerText()) === 'Emory GaYo');
  console.log('  teams shown:', (await p.locator('.row .team').allInnerTexts()).slice(0, 4));
  await p.screenshot({ path: `${S}/t-team.png` });
  // dropdowns
  await p.locator('.ui-combobox').first().click(); await p.waitForTimeout(150);
  await p.screenshot({ path: `${S}/t-select.png`, clip: { x: 0, y: 60, width: 1440, height: 420 } });
  await p.keyboard.press('Escape');
  const widths = await p.locator('#filters .ui-combobox').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().width)));
  console.log('  select widths:', widths);
  // zoom by trackpad pinch
  await p.mouse.move(1000, 500);
  const z0 = await p.locator('#pane .zoom output').innerText();
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -60); await p.keyboard.up('Control'); await p.waitForTimeout(100);
  const z1 = await p.locator('#pane .zoom output').innerText();
  ok(`pinch zoom ${z0} -> ${z1}`, z0 !== z1);
  await p.click('#pane .zoom output');
  console.log(errors.length ? 'errors: ' + errors.slice(0, 3).join(' | ') : 'no page errors');
  await b.close();
})();
