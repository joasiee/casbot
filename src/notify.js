// Notifications: ntfy.sh (push, no signup) and/or Telegram (bot API).
// Both are configured via env vars; you can use either or both.

export async function sendNtfy({ topic, server = 'https://ntfy.sh', title, message, url, priority = 'high', tags = ['ticket'] }) {
  if (!topic) return { skipped: true, channel: 'ntfy' };
  const headers = {
    'Title': title,
    'Priority': priority,
    'Tags': tags.join(','),
  };
  if (url) headers['Click'] = url;
  const res = await fetch(`${server}/${topic}`, { method: 'POST', headers, body: message });
  return { channel: 'ntfy', ok: res.ok, status: res.status };
}

// Telegram: create a bot via @BotFather → token. Get your chat id by
// messaging your bot once then GET /getUpdates, or use @userinfobot.
export async function sendTelegram({ token, chatId, title, message, url }) {
  if (!token || !chatId) return { skipped: true, channel: 'telegram' };
  const text = [
    title ? `*${escapeMd(title)}*` : null,
    message ? escapeMd(message) : null,
    url ? `\n[Open in browser](${url})` : null,
  ].filter(Boolean).join('\n');
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'MarkdownV2',
      disable_web_page_preview: false,
      link_preview_options: { is_disabled: false, prefer_large_media: true },
    }),
  });
  const body = await res.json().catch(() => ({}));
  return { channel: 'telegram', ok: res.ok && body.ok, status: res.status, body };
}

// MarkdownV2 needs these chars escaped.
function escapeMd(s) {
  return String(s).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
}

export async function notifyAll(payload, cfg) {
  const results = [];
  results.push(await sendNtfy({
    topic: cfg.ntfyTopic, server: cfg.ntfyServer,
    title: payload.title, message: payload.message, url: payload.url,
    priority: payload.priority, tags: payload.tags,
  }).catch(e => ({ channel: 'ntfy', ok: false, error: e.message })));
  results.push(await sendTelegram({
    token: cfg.telegramToken, chatId: cfg.telegramChatId,
    title: payload.title, message: payload.message, url: payload.url,
  }).catch(e => ({ channel: 'telegram', ok: false, error: e.message })));
  return results;
}

// `sendTelegram` here uses MarkdownV2 + the basic sendMessage API. The
// interactive bot with inline-keyboard callbacks is implemented separately in
// `src/telegram-bot.js`. The new server.js prefers that path; this helper
// stays available for one-off non-interactive notifications.
