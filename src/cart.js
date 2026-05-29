// Best-effort auto-add-to-cart for the configured Paylogic category.
// Verified against the day-ticket category (23935e02e7594bdfad44a60346b7f00d).
//
// Flow: open page -> dismiss cookies -> click the first "+" ("Voeg ticket toe aan
// winkelmandje") which POSTs /baskets -> navigate to /shopping-cart -> return the
// final URL and a summary of what's in the cart.
//
// Set AUTO_CART=1 on the server. When the watcher detects 0 -> >0 availability
// it will fire this and ping you the cart URL.

import { chromium } from 'playwright';

export async function tryAddToCart({ shopUid, categoryUid, headless = true, quantity = 1, timeoutMs = 60_000 }) {
  const url = `https://resale.paylogic.com/${shopUid}/${categoryUid}`;
  const browser = await chromium.launch({ headless });
  const ctx = await browser.newContext({ locale: 'nl-NL', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();

  const log = [];
  const note = (s) => { log.push(`[${new Date().toISOString()}] ${s}`); };

  const apiCalls = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('shopping-api') && req.method() === 'POST' && u.endsWith('/baskets')) {
      apiCalls.push({ method: req.method(), url: u, body: req.postData() || '' });
    }
  });

  try {
    note(`goto ${url}`);
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });

    for (const label of ['Accepteren', 'Accept', 'Akkoord', 'Alles accepteren']) {
      const btn = page.getByRole('button', { name: label, exact: false });
      if (await btn.count()) { await btn.first().click().catch(() => {}); note(`dismissed cookie banner: ${label}`); break; }
    }
    await page.waitForTimeout(400);

    // The "+" buttons next to each available ticket. Prefer aria-label for stability;
    // fall back to the class selector if Paylogic ever rewords the label.
    const addBtn = page.locator(
      'button[aria-label*="winkelmandje" i], button[aria-label*="cart" i], button.btn-primary.btn-square'
    );
    const total = await addBtn.count();
    note(`available "+" buttons: ${total}`);
    if (total === 0) throw new Error('no add-to-cart "+" button found — selector may have changed');

    const wanted = Math.min(quantity, total);
    for (let i = 0; i < wanted; i++) {
      const b = addBtn.nth(i);
      await b.scrollIntoViewIfNeeded();
      await b.click();
      await page.waitForTimeout(300);
      note(`clicked "+" #${i + 1}`);
    }

    // Wait for the basket POST to settle.
    await page.waitForResponse(
      (r) => r.url().endsWith('/baskets') && r.request().method() === 'POST',
      { timeout: 10_000 }
    ).catch(() => note('basket POST not observed (may have been cached)'));

    // Go to the cart page.
    const next = page.getByRole('link', { name: 'Volgende - Winkelwagen', exact: false });
    if (await next.count()) {
      await next.first().click();
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    } else {
      await page.goto(`https://resale.paylogic.com/${shopUid}/shopping-cart`, { waitUntil: 'networkidle' });
    }

    const cartText = (await page.evaluate(() => document.body.innerText)).slice(0, 800);
    const isEmpty = /winkelwagen is leeg|cart is empty/i.test(cartText);
    const finalUrl = page.url();
    note(`cart url: ${finalUrl}`);
    note(`cart filled: ${!isEmpty}`);

    await browser.close();
    return {
      ok: !isEmpty,
      url: finalUrl,
      basketPosted: apiCalls.length > 0,
      cartText,
      log,
    };
  } catch (e) {
    note(`error: ${e.message}`);
    await browser.close().catch(() => {});
    return { ok: false, error: e.message, log };
  }
}
