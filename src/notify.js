// Push notifications via ntfy.sh — no signup required.
// Telegram is handled separately by `src/telegram-bot.js` (interactive bot).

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
