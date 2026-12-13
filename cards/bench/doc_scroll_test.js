// A jump in the document outline, or the opened card, must stay where it is while the rest of the
// document is drawn around it, even on a slow machine (CPU throttled 6x).
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const cdp = await p.context().newCDPSession(p);
  await p.goto(process.argv[2] || 'http://localhost:8080/');
  await p.locator('#q').pressSequentially('Trump has abolished federal collective bargaining rights militant unitary', { delay: 10 });
  await p.waitForTimeout(500); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const watch = async (label, id) => {
    const tops = [];
    for (let t = 0; t < 8; t++) { tops.push(await p.evaluate(i => Math.round(document.getElementById('b' + i)?.getBoundingClientRect().top ?? -1), id)); await p.waitForTimeout(250); }
    console.log(`${label}: ${JSON.stringify(tops)} ${new Set(tops).size === 1 ? 'STAYS' : 'MOVES'}`);
  };
  // opened card, nothing clicked, while the rest of the document is drawn above and below it
  await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target');
  await watch('opened card while drawing', await p.evaluate(() => document.querySelector('.target').id.slice(1)));
  // close and reopen, then jump to the top entry straight away
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.keyboard.press('Shift+Enter'); await p.waitForSelector('#docview:not([hidden]) .target');
  const first = p.locator('.outline > ul > li').first();
  const id = await first.getAttribute('data-b');
  await first.locator('> .orow .otext').click();
  await watch('jump to the top while drawing', id);
  await b.close();
})();
