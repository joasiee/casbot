// paylogic-watcher — educational experiment. See README for full disclaimer.
// Polls a Paylogic resale category, notifies on availability, and optionally
// drives the checkout to the iDEAL bank URL with a Telegram confirmation.

import express from 'express';
import { randomBytes } from 'node:crypto';
import { fetchCategoryStatus } from './src/paylogic.js';
import { sendNtfy } from './src/notify.js';
import { TelegramBot, escapeHtml } from './src/telegram-bot.js';
import * as state from './src/state.js';

const SHOP_UID         = process.env.SHOP_UID    || '88edce7d85834390834acb334b572e75';
const CATEGORY_UID     = process.env.CATEGORY_UID|| '6d4edc182be34398a3ac71de7622d801';
const POLL_MS          = Math.max(5_000, Number(process.env.POLL_MS) || 15_000);
const NTFY_TOPIC       = process.env.NTFY_TOPIC  || '';
const NTFY_SERVER      = process.env.NTFY_SERVER || 'https://ntfy.sh';
const TELEGRAM_TOKEN   = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID   || '';
const AUTO_CART        = process.env.AUTO_CART === '1';
const CONFIRM_TIMEOUT_MS = Math.max(60_000, Number(process.env.CONFIRM_TIMEOUT_MS) || 15 * 60_000);
const customer = {
  firstName:    process.env.CUSTOMER_FIRST_NAME || '',
  lastName:     process.env.CUSTOMER_LAST_NAME  || '',
  email:        process.env.CUSTOMER_EMAIL      || '',
  dob:          process.env.CUSTOMER_DOB        || '',
  gender:       process.env.CUSTOMER_GENDER     || 'man',
  country:      process.env.CUSTOMER_COUNTRY    || 'NL',
  postalCode:   process.env.CUSTOMER_POSTAL_CODE|| '',
  city:         process.env.CUSTOMER_CITY       || '',
  address:      process.env.CUSTOMER_ADDRESS    || '',
  phone:        process.env.CUSTOMER_PHONE      || '',
  phoneCountry: process.env.CUSTOMER_PHONE_COUNTRY || '+31',
};
const customerComplete = customer.firstName && customer.lastName && customer.email && customer.dob && customer.postalCode && customer.city;
const PORT             = Number(process.env.PORT) || 3000;
const PUBLIC_URL       = `https://resale.paylogic.com/${SHOP_UID}/${CATEGORY_UID}`;

const tg = (TELEGRAM_TOKEN && TELEGRAM_CHAT_ID)
  ? new TelegramBot({ token: TELEGRAM_TOKEN, chatId: TELEGRAM_CHAT_ID })
  : null;

await state.load();

// At most one checkout session at a time. The browser is held in memory between
// the "ask" and the "confirm/cancel"; we don't want a second flip to spawn another.
let activeSession = null;

// Pending awaitConfirmation promises keyed by session id.
const pending = new Map(); // sid -> { resolve, messageId, expires, decided }

async function notifyBoth({ title, message, url, priority = 'high', tags = ['ticket'] }) {
  const results = [];
  results.push(await sendNtfy({
    topic: NTFY_TOPIC, server: NTFY_SERVER,
    title, message, url, priority, tags,
  }).catch(e => ({ channel: 'ntfy', ok: false, error: e.message })));
  if (tg) {
    try {
      const text = [
        `<b>${escapeHtml(title)}</b>`,
        escapeHtml(message),
        url ? `<a href="${escapeHtml(url)}">Open</a>` : null,
      ].filter(Boolean).join('\n');
      await tg.sendMessage(text);
      results.push({ channel: 'telegram', ok: true });
    } catch (e) {
      results.push({ channel: 'telegram', ok: false, error: e.message });
    }
  }
  return results;
}

if (tg) {
  tg.onCallback('pay', async (cb) => {
    const sid = (cb.data || '').split(':')[1];
    const p = pending.get(sid);
    if (!p || p.decided) {
      await tg.answerCallback(cb.id, 'This confirmation has already expired or been handled.');
      return;
    }
    p.decided = true;
    await tg.answerCallback(cb.id, 'Confirmed — clicking Betaal…');
    await tg.editMessage(p.messageId, `${p.headerText}\n\n✅ Confirmed. Clicking Betaal and grabbing the bank URL…`);
    p.resolve('confirm');
  });

  tg.onCallback('cancel', async (cb) => {
    const sid = (cb.data || '').split(':')[1];
    const p = pending.get(sid);
    if (!p || p.decided) {
      await tg.answerCallback(cb.id, 'Already handled.');
      return;
    }
    p.decided = true;
    await tg.answerCallback(cb.id, 'Cancelled — releasing cart.');
    await tg.editMessage(p.messageId, `${p.headerText}\n\n❌ Cancelled. Releasing cart.`);
    p.resolve('cancel');
  });

  tg.start();
}

async function runConfirmedCheckout(snap) {
  if (activeSession) {
    console.log('[checkout] flip ignored — a checkout session is already in flight');
    return;
  }
  const sid = randomBytes(6).toString('hex');
  activeSession = sid;
  console.log(`[checkout] starting session ${sid}`);

  let messageId = null;
  const awaitConfirmation = async (details) => {
    const headerText = [
      `<b>🎫 Ticket reserved — confirm to pay</b>`,
      `Item: ${escapeHtml(details.name || '(unknown)')}`,
      details.price ? `Total: ${escapeHtml(details.price)}` : null,
      `Reservation expires in ~20 min.`,
    ].filter(Boolean).join('\n');

    const msg = await tg.sendMessage(headerText, {
      keyboard: [[
        { text: '✅ Yes, pay for it', callback_data: `pay:${sid}` },
        { text: '❌ No, release',   callback_data: `cancel:${sid}` },
      ]],
    });
    messageId = msg.message_id;

    return new Promise((resolve) => {
      const entry = {
        resolve, messageId, decided: false, headerText,
        expires: Date.now() + CONFIRM_TIMEOUT_MS,
      };
      pending.set(sid, entry);
      setTimeout(async () => {
        if (entry.decided) return;
        entry.decided = true;
        await tg.editMessage(messageId, `${headerText}\n\n⌛ Timed out (no answer in ${Math.round(CONFIRM_TIMEOUT_MS/60000)} min). Releasing cart.`);
        resolve('timeout');
      }, CONFIRM_TIMEOUT_MS).unref?.();
    });
  };

  try {
    const { runCheckout } = await import('./src/checkout.js');
    const r = await runCheckout({
      shopUid: SHOP_UID, categoryUid: CATEGORY_UID, customer, awaitConfirmation,
      expectedName: snap.name,
      expectedPrice: snap.items[0]?.price ? `€${snap.items[0].price}` : null,
    });
    console.log('[checkout]', { ok: r.ok, decision: r.decision, paymentUrl: r.paymentUrl, error: r.error });

    if (r.ok && r.paymentUrl) {
      const payText = [
        `<b>💳 Open your bank to pay</b>`,
        `Item: ${escapeHtml(r.name || '(ticket)')}`,
        r.price ? `Total: ${escapeHtml(r.price)}` : null,
        `<a href="${escapeHtml(r.paymentUrl)}">▶ Open iDEAL payment</a>`,
        `You have ~20 minutes to complete payment.`,
      ].filter(Boolean).join('\n');
      await tg.sendMessage(payText);
      // Edit the original confirm message to its terminal state.
      if (messageId) await tg.editMessage(messageId, `${pending.get(sid)?.headerText || ''}\n\n✅ Bank URL sent (see next message).`);
    } else if (r.decision === 'cancel' || r.decision === 'timeout') {
      // The cancel/timeout message was already edited in the callback / timer.
      // No further notification needed.
    } else {
      const errText = `<b>⚠️ Auto-checkout failed</b>\n${escapeHtml(r.error || 'unknown error')}\n<a href="${escapeHtml(PUBLIC_URL)}">Open resale page</a>`;
      await tg.sendMessage(errText);
    }
  } finally {
    pending.delete(sid);
    activeSession = null;
    console.log(`[checkout] session ${sid} ended`);
  }
}

async function tick() {
  try {
    const snap = await fetchCategoryStatus(SHOP_UID, CATEGORY_UID);
    state.recordCheck({ ok: true, snap });

    const prev = state.snapshot().lastAvailable;
    const now = snap.available;

    if (prev == null) {
      state.setLastAvailable(now);
      await state.save();
      console.log(`[init] ${snap.name}: available=${now}`);
      return;
    }

    if (now > 0 && prev === 0) {
      console.log(`[FLIP] ${snap.name}: ${prev} -> ${now} (available!)`);
      state.recordFlip({ from: prev, to: now, snap });
      state.setLastAvailable(now);
      await state.save();

      // Immediate "tickets available" notification (ntfy + a simple TG msg).
      const price = snap.items[0]?.price ? `€${snap.items[0].price}` : '';
      await notifyBoth({
        title: 'Paylogic ticket available',
        message: `${snap.name}: ${now} ticket(s) available! ${price}`,
        url: PUBLIC_URL, priority: 'urgent', tags: ['tada'],
      }).catch(e => console.error('[notify:flip] error', e));

      if (AUTO_CART && customerComplete && tg) {
        // Fire-and-forget — runCheckout is long-running (waits for user confirm).
        runConfirmedCheckout(snap).catch(e => console.error('[checkout] crashed', e));
      }
    } else if (now !== prev) {
      console.log(`[change] ${snap.name}: ${prev} -> ${now}`);
      state.setLastAvailable(now);
      await state.save();
    } else {
      console.log(`[ok] ${snap.name}: available=${now} sold=${snap.sold}`);
    }
  } catch (e) {
    console.error('[tick] error', e.message);
    state.recordCheck({ ok: false, error: e });
  }
}

const checkoutMode = !AUTO_CART
  ? 'disabled'
  : !tg
    ? 'disabled (AUTO_CART needs TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID)'
    : !customerComplete
      ? 'disabled (AUTO_CART needs all CUSTOMER_* env vars set)'
      : 'interactive';

console.log(`paylogic-watcher | shop=${SHOP_UID} category=${CATEGORY_UID} interval=${POLL_MS}ms ntfy=${NTFY_TOPIC ? 'on' : 'off'} telegram=${tg ? 'on' : 'off'} autoCart=${AUTO_CART} checkout=${checkoutMode}`);
if (AUTO_CART && (!tg || !customerComplete)) {
  console.warn(`[config] AUTO_CART is set but the interactive checkout is ${checkoutMode}; flips will only notify.`);
}
tick();
setInterval(tick, POLL_MS);

// Status page.
const app = express();
app.get('/', (_req, res) => {
  const s = state.snapshot();
  const cur = s.lastSnapshot;
  res.type('html').send(`<!doctype html><html><head><meta charset=utf-8><title>paylogic-watcher</title>
<style>body{font:14px system-ui;margin:2rem auto;max-width:780px;color:#222}h1{font-size:18px}code{background:#f4f4f4;padding:2px 6px;border-radius:4px}.ok{color:#0a0}.warn{color:#a60}.err{color:#c00}table{border-collapse:collapse;margin-top:1rem}td,th{border-bottom:1px solid #eee;padding:6px 12px;text-align:left}</style>
</head><body>
<h1>paylogic-watcher</h1>
<p>Watching <a href="${PUBLIC_URL}">${PUBLIC_URL}</a></p>
<table>
<tr><th>started</th><td>${s.startedAt}</td></tr>
<tr><th>last check</th><td>${s.lastCheckedAt || '(never)'} ${s.lastError ? `<span class=err>${s.lastError}</span>` : ''}</td></tr>
<tr><th>checks</th><td>${s.checks} (${s.flips} flips)</td></tr>
<tr><th>category</th><td>${cur?.name || '?'}</td></tr>
<tr><th class=${cur?.available > 0 ? 'ok' : 'warn'}>available</th><td><b>${cur?.available ?? '?'}</b></td></tr>
<tr><th>sold</th><td>${cur?.sold ?? '?'}</td></tr>
<tr><th>poll interval</th><td>${POLL_MS} ms</td></tr>
<tr><th>ntfy</th><td>${NTFY_TOPIC ? 'configured' : '(unset)'}</td></tr>
<tr><th>telegram</th><td>${tg ? 'configured' : '(unset)'}</td></tr>
<tr><th>auto-cart</th><td>${AUTO_CART ? 'enabled' : 'disabled'}</td></tr>
<tr><th>checkout</th><td>${checkoutMode}</td></tr>
<tr><th>active session</th><td>${activeSession || '(none)'}</td></tr>
</table>
<h3>Recent flips</h3>
<pre>${JSON.stringify(s.history, null, 2)}</pre>
</body></html>`);
});
app.get('/healthz', (_req, res) => res.json({ ok: true, ...state.snapshot() }));
app.listen(PORT, () => console.log(`http://0.0.0.0:${PORT}`));
