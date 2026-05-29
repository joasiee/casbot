// One-off: render both URLs and dump rendered text + intercepted XHR/fetch
// so we can find the exact availability signal.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';

const SHOP = '88edce7d85834390834acb334b572e75';
const URLS = {
  unavailable: `https://resale.paylogic.com/${SHOP}/6d4edc182be34398a3ac71de7622d801`,
  available:   `https://resale.paylogic.com/${SHOP}/23935e02e7594bdfad44a60346b7f00d`,
};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ locale: 'en-US' });

for (const [label, url] of Object.entries(URLS)) {
  const page = await ctx.newPage();
  const apiCalls = [];
  page.on('response', async (resp) => {
    const u = resp.url();
    if (u.includes('shopping-api.paylogic.com') || u.includes('paylogic') && u.includes('api')) {
      try {
        const ct = resp.headers()['content-type'] || '';
        const body = ct.includes('json') ? await resp.text() : `<${ct}, ${resp.status()}>`;
        apiCalls.push({ url: u, status: resp.status(), body: body.slice(0, 4000) });
      } catch {}
    }
  });

  console.log(`\n=== ${label}: ${url} ===`);
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForTimeout(2000);

  const text = await page.evaluate(() => document.body.innerText);
  const html = await page.content();
  await fs.writeFile(`./dump_${label}.txt`, text);
  await fs.writeFile(`./dump_${label}.html`, html);
  await fs.writeFile(`./dump_${label}_api.json`, JSON.stringify(apiCalls, null, 2));

  // Print the buttons / form CTAs we can see
  const ctas = await page.$$eval('button, a[role=button], a.btn, [class*=button]', els =>
    els.map(e => ({ tag: e.tagName, text: e.innerText.trim().slice(0, 80), disabled: e.disabled }))
       .filter(e => e.text)
  );
  console.log('CTAs:', ctas);
  console.log('TEXT (first 600):', text.slice(0, 600));
  console.log('API calls captured:', apiCalls.length);
  await page.close();
}

await browser.close();
console.log('\nDone. See dump_*.txt / dump_*.html / dump_*_api.json');
