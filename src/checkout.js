// Drive the Paylogic checkout end-to-end. After filling the form and picking
// iDEAL, pauses at the Betaal button and calls `awaitConfirmation()`. If that
// resolves to 'confirm' we click Betaal and capture the bank-payment URL.
// If it resolves to anything else (cancel, timeout) we release the cart.
//
// `awaitConfirmation(details)` is provided by the caller. It receives
// { name, price, currency, basketId } and must return a promise resolving to
// 'confirm' | 'cancel' | 'timeout'.

import { chromium } from 'playwright';

const PAYLOGIC_DOMAINS = ['paylogic.com', 'paylogic.eu', 'paylogic.net'];

function isPaylogicUrl(u) {
  try {
    const h = new URL(u).hostname;
    return PAYLOGIC_DOMAINS.some(d => h === d || h.endsWith('.' + d));
  } catch { return true; }
}

async function pickSelectOption(page, selectId, preference) {
  const opts = await page.$$eval(`select#${selectId} option`, (els) =>
    els.map(e => ({ value: e.value, text: (e.textContent || '').trim() })).filter(o => o.value)
  );
  if (!opts.length) return { value: null, text: null, all: [] };
  const cleaned = (v) => v.replace(/^\d+:\s*/, '').trim();
  const want = (preference || '').toLowerCase().trim();
  let match;
  if (want) {
    match = opts.find(o => cleaned(o.value).toLowerCase() === want)
         || opts.find(o => o.text.toLowerCase() === want)
         || (want.length >= 3 ? opts.find(o => o.text.toLowerCase().includes(want)) : null);
  }
  if (!match) return { value: null, text: null, all: opts.slice(0, 12) };
  await page.selectOption(`select#${selectId}`, match.value);
  return { value: match.value, text: match.text };
}

export async function runCheckout({ shopUid, categoryUid, customer, awaitConfirmation, expectedName, expectedPrice, timeoutMs = 90_000 }) {
  const url = `https://resale.paylogic.com/${shopUid}/${categoryUid}`;
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ locale: 'nl-NL', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();

  const log = [];
  const note = (s) => { log.push(`[${new Date().toISOString()}] ${s}`); };

  let basketId = null;
  page.on('response', async (resp) => {
    const u = resp.url();
    if (u.endsWith('/baskets') && resp.request().method() === 'POST' && resp.status() < 400) {
      try { const b = await resp.json(); basketId = b?.uid || b?._links?.self?.href || null; } catch {}
    }
  });

  const releaseCart = async () => {
    try {
      await page.goto(`https://resale.paylogic.com/${shopUid}/shopping-cart`, { waitUntil: 'networkidle' });
      const remove = page.getByRole('button', { name: 'Verwijderen', exact: false });
      if (await remove.count()) { await remove.first().click(); note('released cart'); }
    } catch (e) { note(`release error: ${e.message}`); }
  };

  // Prefer caller-supplied values (from the watcher's snap of the public API)
  // since the cart-page DOM is inconsistent across renders.
  let totalPrice = expectedPrice || null;
  let ticketName = expectedName || null;

  try {
    note(`goto ${url}`);
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });

    for (const label of ['Accepteren', 'Accept']) {
      const btn = page.getByRole('button', { name: label, exact: false });
      if (await btn.count()) { await btn.first().click().catch(() => {}); break; }
    }
    await page.waitForTimeout(300);

    const plus = page.locator(
      'button[aria-label*="winkelmandje" i], button[aria-label*="cart" i], button.btn-primary.btn-square'
    ).first();
    if (!(await plus.count())) throw new Error('no "+" button — category sold out?');
    await plus.click();
    note('ticket added');
    await page.waitForResponse(
      (r) => r.url().endsWith('/baskets') && r.request().method() === 'POST',
      { timeout: 15_000 }
    ).catch(() => {});

    const toCart = page.getByRole('link', { name: 'Volgende - Winkelwagen', exact: false });
    if (await toCart.count()) await toCart.first().click();
    await page.waitForLoadState('networkidle', { timeout: 30_000 });

    // Best-effort cart-page sanity check — read the "Totaal" line if present.
    // We don't fail if it's not parseable; the caller-supplied expectedPrice wins.
    const summary = await page.evaluate(() => {
      const lines = document.body.innerText.split('\n').map(l => l.trim());
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] === 'Totaal' && lines[i + 1]?.startsWith('€')) {
          return { total: lines[i + 1].replace(/\s+/g, '') };
        }
      }
      return {};
    });
    if (summary.total) totalPrice = summary.total;
    note(`cart total parsed: ${summary.total || '(none, using expectedPrice)'}`);

    const afrekenen = page.getByRole('link', { name: 'Afrekenen', exact: false })
      .or(page.getByRole('button', { name: 'Afrekenen', exact: false }));
    if (!(await afrekenen.count())) throw new Error('Afrekenen button not found');
    await afrekenen.first().click();
    await page.waitForLoadState('networkidle', { timeout: 30_000 });
    note(`checkout url: ${page.url()}`);

    // --- Fill form ---
    await page.fill('#first_name', customer.firstName);
    await page.fill('#last_name', customer.lastName);
    await page.fill('#email', customer.email);
    const [d, m, y] = parseDob(customer.dob);
    await page.fill('#date_of_birth-day', d);
    await page.fill('#date_of_birth-month', m);
    await page.fill('#date_of_birth-year', y);
    const gen = await pickSelectOption(page, 'gender', customer.gender || 'man');
    if (!gen.value) throw new Error(`could not pick gender "${customer.gender}"; available: ${JSON.stringify(gen.all)}`);
    note(`gender: ${gen.text}`);
    const ctry = await pickSelectOption(page, 'country', customer.country || 'NL');
    if (!ctry.value) throw new Error(`could not pick country "${customer.country}"; sample: ${JSON.stringify(ctry.all)}`);
    note(`country: ${ctry.text}`);
    await page.fill('#postal_code', customer.postalCode);
    await page.fill('#city', customer.city);
    if (customer.address) await page.fill('#address', customer.address).catch(() => {});
    if (customer.phone) {
      if (customer.phoneCountry) await pickSelectOption(page, 'phone_number-countryCode', customer.phoneCountry.replace(/^\+/, ''));
      await page.fill('#phone_number-phoneNumber', String(customer.phone).replace(/^\+?\d{2,3}/, ''));
    }
    await page.locator('#refund-protection-false').click().catch(() => {});

    const labels = await page.$$eval('label', els => els.map(e => ({ for: e.htmlFor, text: (e.innerText || '').trim() })));
    const idealMeta = labels.find(l => /ideal/i.test(l.text) && l.for?.startsWith('payment-method-'));
    if (!idealMeta) throw new Error(`iDEAL label not found`);
    await page.locator(`label[for="${idealMeta.for}"]`).click();
    const checked = await page.$eval(`#${idealMeta.for}`, el => el.checked).catch(() => false);
    if (!checked) throw new Error('iDEAL radio did not become checked');
    note('iDEAL selected');

    await page.screenshot({ path: './shot_checkout_filled.png', fullPage: false }).catch(() => {});

    // --- Pause for confirmation ---
    note('awaiting confirmation');
    const decision = await awaitConfirmation({
      name: ticketName || '(ticket)',
      price: totalPrice,
      basketId,
    });
    note(`decision: ${decision}`);

    if (decision !== 'confirm') {
      await releaseCart();
      await browser.close();
      return { ok: false, decision, log, name: ticketName, price: totalPrice };
    }

    // --- Click Betaal and capture redirect ---
    const pay = page.getByRole('button', { name: /^Betaal/, exact: false });
    if (!(await pay.count())) throw new Error('Betaal button not found');

    const offSite = new Promise((resolve) => {
      const handler = () => {
        const u = page.url();
        if (!isPaylogicUrl(u)) {
          page.off('framenavigated', handler);
          resolve(u);
        }
      };
      page.on('framenavigated', handler);
      setTimeout(() => { page.off('framenavigated', handler); resolve(null); }, 30_000);
    });

    note('clicking Betaal');
    await pay.first().click();

    let paymentUrl = await offSite;
    if (!paymentUrl) {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        await page.waitForTimeout(500);
        if (!isPaylogicUrl(page.url())) { paymentUrl = page.url(); break; }
      }
      if (!paymentUrl) paymentUrl = page.url();
    }
    note(`payment URL: ${paymentUrl}`);

    await page.screenshot({ path: './shot_after_pay.png', fullPage: false }).catch(() => {});
    await browser.close();
    return { ok: true, decision: 'confirm', paymentUrl, basketId, name: ticketName, price: totalPrice, log };

  } catch (e) {
    note(`error: ${e.message}`);
    await page.screenshot({ path: './shot_checkout_error.png', fullPage: false }).catch(() => {});
    await releaseCart().catch(() => {});
    await browser.close().catch(() => {});
    return { ok: false, error: e.message, log };
  }
}

function parseDob(s) {
  if (!s) throw new Error('CUSTOMER_DOB missing');
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return [m[3], m[2], m[1]];
  if ((m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/))) return [m[1], m[2], m[3]];
  throw new Error(`CUSTOMER_DOB must be YYYY-MM-DD or DD-MM-YYYY, got: ${s}`);
}
