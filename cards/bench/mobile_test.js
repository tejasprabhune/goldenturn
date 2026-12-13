// Phone checks: the layout fits the screen, a result opens the card as its own screen and Back
// returns to the list, the document's outline opens as a panel, and the cart fits.
//   node bench/mobile_test.js [base URL] [screenshot dir]
const { chromium, devices } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8080', S = process.argv[3] || '/tmp';
(async () => {
  const b = await chromium.launch({ proxy: process.env.HTTPS_PROXY && !BASE.includes('localhost') ? { server: process.env.HTTPS_PROXY } : undefined });
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(String(e)));
  const ok = (name, cond) => console.log((cond ? 'PASS ' : 'FAIL ') + name);
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  await p.goto(BASE + '/');
  await p.locator('#q').tap(); await p.locator('#q').pressSequentially('cap k', { delay: 60 }); await p.waitForTimeout(600);
  ok('results fit the screen', await fits());
  ok('results shown, card hidden', await p.locator('.row').first().isVisible() && await p.locator('#pane').isHidden());
  await p.screenshot({ path: `${S}/m-results.png` });
  await p.locator('.row').nth(1).tap(); await p.waitForTimeout(500);
  ok('tap opens the card screen', await p.locator('#pane .card').isVisible() && await p.locator('#results').isHidden() && p.url().includes('card='));
  ok('card fits the screen', await fits());
  await p.screenshot({ path: `${S}/m-card.png` });
  await p.goBack(); await p.waitForTimeout(500);
  ok('Back returns to the results', await p.locator('.row').first().isVisible() && await p.locator('#pane').isHidden());
  await p.locator('.row').nth(1).tap(); await p.waitForTimeout(400);
  await p.locator('#pane [data-act="results"]').tap(); await p.waitForTimeout(400);
  ok('Results button returns to the list', await p.locator('.row').first().isVisible());
  await p.locator('.row').nth(1).tap(); await p.waitForTimeout(400);
  await p.locator('#pane [data-act="doc"]').tap(); await p.waitForSelector('#docview:not([hidden]) .target');
  ok('document fits the screen', await fits());
  await p.screenshot({ path: `${S}/m-doc.png` });
  await p.locator('[data-doc="outline"]').tap(); await p.waitForTimeout(200);
  ok('outline opens as a panel', await p.locator('.outline').isVisible());
  await p.screenshot({ path: `${S}/m-outline.png` });
  await p.locator('.outline > ul > li').first().locator('> .orow .otext').tap(); await p.waitForTimeout(300);
  ok('choosing an entry closes the panel', await p.locator('.outline').isHidden());
  await p.goBack(); await p.waitForTimeout(500);
  ok('Back from the document returns to the card', await p.locator('#pane .card').isVisible());
  await p.locator('#pane [data-act="cart"]').tap(); await p.locator('#cartbtn').tap(); await p.waitForTimeout(200);
  ok('cart fits the screen', await fits() && await p.locator('.drawer').isVisible());
  await p.screenshot({ path: `${S}/m-cart.png` });
  console.log(errors.length ? 'errors: ' + errors.join(' | ') : 'no page errors');
  await b.close();
})();
