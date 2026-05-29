// Minimal Telegram bot: long-polling, inline-keyboard messages, callback dispatch.
// No webhook setup required — works on any VPS that has outbound HTTPS.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export class TelegramBot {
  constructor({ token, chatId }) {
    this.token = token;
    this.chatId = chatId;
    this.offset = 0;
    this.handlers = new Map(); // callback_data prefix → async handler(cb)
    this.running = false;
    this.api = `https://api.telegram.org/bot${token}`;
  }

  onCallback(prefix, handler) {
    this.handlers.set(prefix, handler);
  }

  async sendMessage(text, { keyboard } = {}) {
    const body = {
      chat_id: this.chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    };
    const res = await fetch(`${this.api}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await res.json();
    if (!j.ok) throw new Error(`telegram sendMessage failed: ${JSON.stringify(j)}`);
    return j.result; // includes message_id
  }

  async editMessage(messageId, text, { keyboard = null } = {}) {
    const body = {
      chat_id: this.chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: keyboard || [] },
    };
    await fetch(`${this.api}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {});
  }

  async answerCallback(callbackId, text = '') {
    await fetch(`${this.api}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackId, text }),
    }).catch(() => {});
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._loop().catch(e => console.error('[tg] poll loop crashed', e));
  }

  stop() { this.running = false; }

  async _loop() {
    // First call with offset=0 just drains old updates so we never replay stale callbacks.
    try {
      const r = await fetch(`${this.api}/getUpdates?offset=-1&timeout=0`);
      const j = await r.json();
      if (j.ok && j.result?.length) this.offset = j.result[j.result.length - 1].update_id + 1;
    } catch {}

    while (this.running) {
      try {
        const res = await fetch(`${this.api}/getUpdates?offset=${this.offset}&timeout=25`, { signal: AbortSignal.timeout(35_000) });
        const j = await res.json();
        if (!j.ok) { await sleep(3000); continue; }
        for (const update of j.result || []) {
          this.offset = update.update_id + 1;
          const cb = update.callback_query;
          if (!cb) continue;
          // Only accept callbacks from the configured chat.
          const fromChat = String(cb.message?.chat?.id ?? cb.from?.id ?? '');
          if (fromChat !== String(this.chatId)) {
            await this.answerCallback(cb.id, 'Not authorised');
            continue;
          }
          const [prefix] = (cb.data || '').split(':');
          const handler = this.handlers.get(prefix);
          if (handler) {
            try { await handler(cb); } catch (e) { console.error('[tg cb]', e); }
          } else {
            await this.answerCallback(cb.id, 'Unknown action');
          }
        }
      } catch (e) {
        console.error('[tg poll]', e.message);
        await sleep(5000);
      }
    }
  }
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}
