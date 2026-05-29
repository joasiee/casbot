# paylogic-watcher

> ⚠️ **For educational purposes only.** This repository is a personal
> experiment in web scraping, browser automation, and payment-flow handoff
> design. It is not intended for production use, commercial use, or any use
> that violates a third-party platform's terms of service. The author is not
> affiliated with Paylogic and assumes no liability for any consequences of
> running this code. By using it you accept all responsibility for compliance
> with the terms of service of any platform you point it at.

Polls a Paylogic resale category and pings you the moment a ticket becomes
available. Optionally drives a headless browser through the full checkout to
the iDEAL bank-payment URL — with an interactive Telegram confirmation step
so you decide whether to commit before any money moves.

## What it watches

- Page: `https://resale.paylogic.com/{SHOP_UID}/{CATEGORY_UID}`
- Two opaque IDs from the URL pick the shop and the category.

Detection hits the same public JSON endpoint the page itself uses
(`https://shopping-api.paylogic.com/resale/{SHOP_UID}`) and reads
`statistics.available` for the target category. Tiny request, ~200 ms.

## Notifications

Pick either or both. The flip notification fires from 0 → >0 available; the
checkout notification fires after a successful auto-checkout.

### ntfy.sh — zero setup

1. Pick a non-guessable topic (e.g. `paylogic-watcher-7f1a9c2`).
2. Install the ntfy app, subscribe to that topic.
3. Set `NTFY_TOPIC=paylogic-watcher-7f1a9c2` on the server.

### Telegram — slightly more setup, much nicer UX

1. Open Telegram, chat with [@BotFather](https://t.me/BotFather), `/newbot`,
   pick a name. Copy the HTTP API token (looks like `1234567:AAH...`).
2. Send any message to your new bot.
3. Get your numeric chat id: open
   `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser → look for
   `"chat":{"id":123456789,...}`. Or just message
   [@userinfobot](https://t.me/userinfobot).
4. Set `TELEGRAM_BOT_TOKEN=1234567:AAH...` and `TELEGRAM_CHAT_ID=123456789`.

## Finishing the booking — interactive iDEAL handoff

When `AUTO_CART=1` and all `CUSTOMER_*` env vars are set, the bot runs an
**interactive checkout**:

1. Detects the 0 → >0 flip → starts a headless Chromium session.
2. Adds the ticket → fills your personal data → selects iDEAL → **pauses at
   the Betaal button**.
3. Sends a Telegram message:

   > 🎫 **Ticket reserved — confirm to pay**
   > Item: *(category name)*
   > Total: *(€ amount)*
   > Reservation expires in ~20 min.
   > [✅ Yes, pay for it] [❌ No, release]

4. On **Yes** → clicks Betaal → captures the iDEAL bank-payment URL →
   sends a second Telegram message with the URL. Tap it to confirm in your
   bank app.
5. On **No** (or no answer in `CONFIRM_TIMEOUT_MS`, default 15 min) →
   releases the cart cleanly.

The browser session is held in memory between the question and your answer.
The Telegram bot uses long-polling (no public webhook URL needed).

Only one checkout session runs at a time — a second flip during a pending
confirmation is logged and skipped.

Config env vars (all required for the interactive checkout):

| var                       | example                       |
|---------------------------|-------------------------------|
| `CUSTOMER_FIRST_NAME`     | `Jane`                        |
| `CUSTOMER_LAST_NAME`      | `Doe`                         |
| `CUSTOMER_EMAIL`          | `jane@example.com`            |
| `CUSTOMER_DOB`            | `1990-01-31`                  |
| `CUSTOMER_GENDER`         | `man` / `vrouw` / `anders`    |
| `CUSTOMER_COUNTRY`        | `NL`                          |
| `CUSTOMER_POSTAL_CODE`    | `1000AA`                      |
| `CUSTOMER_CITY`           | `Den Haag`                    |
| `CUSTOMER_ADDRESS`        | `Hoofdstraat 1` (optional)    |
| `CUSTOMER_PHONE`          | `612345678` (optional)        |
| `CUSTOMER_PHONE_COUNTRY`  | `+31` (default)               |
| `CONFIRM_TIMEOUT_MS`      | `900000` (15 min, default)    |

If any required `CUSTOMER_*` var is missing, `AUTO_CART=1` falls back to
cart-only mode (basket reserved, no checkout, no iDEAL URL).

Why the bank URL works on your phone: iDEAL identifies a payment by
transaction reference, not by browser cookie — so the URL the bot captured
in its headless session is portable. You authenticate with your bank in
your own app; the bot never sees your bank credentials.

## Run locally

```pwsh
npm install
npx playwright install chromium       # only if you want AUTO_CART=1
$env:NTFY_TOPIC = "paylogic-watcher-7f1a9c2"
$env:POLL_MS = "10000"
node server.js
```

Then open <http://localhost:3000> for the status page.

### Env vars

| var            | default                                  | meaning                                          |
|----------------|------------------------------------------|--------------------------------------------------|
| `SHOP_UID`     | *(hardcoded default)*                    | first path segment in the resale URL             |
| `CATEGORY_UID` | *(hardcoded default)*                    | second path segment                              |
| `POLL_MS`      | `15000`                                  | poll interval, min `5000`                        |
| `NTFY_TOPIC`   | *(empty)*                                | ntfy.sh topic to push to                         |
| `NTFY_SERVER`  | `https://ntfy.sh`                        | self-hosted ntfy ok                              |
| `TELEGRAM_BOT_TOKEN` | *(empty)*                          | from @BotFather                                  |
| `TELEGRAM_CHAT_ID`   | *(empty)*                          | your numeric chat id                             |
| `AUTO_CART`    | `0`                                      | `1` enables auto-checkout (Telegram required for the confirm step) |
| `CONFIRM_TIMEOUT_MS` | `900000`                           | how long the bot waits for your Telegram tap before releasing the cart |
| `CUSTOMER_FIRST_NAME` | *(empty)*                         | required for iDEAL handoff                       |
| `CUSTOMER_LAST_NAME`  | *(empty)*                         |                                                  |
| `CUSTOMER_EMAIL`      | *(empty)*                         |                                                  |
| `CUSTOMER_DOB`        | *(empty)*                         | `YYYY-MM-DD` or `DD-MM-YYYY`                      |
| `CUSTOMER_GENDER`     | `man`                             | matches dropdown text — `man` / `vrouw` / `anders` |
| `CUSTOMER_COUNTRY`    | `NL`                              | ISO code                                         |
| `CUSTOMER_POSTAL_CODE`| *(empty)*                         |                                                  |
| `CUSTOMER_CITY`       | *(empty)*                         |                                                  |
| `CUSTOMER_ADDRESS`    | *(empty)*                         | optional                                         |
| `CUSTOMER_PHONE`      | *(empty)*                         | optional                                         |
| `CUSTOMER_PHONE_COUNTRY` | `+31`                          |                                                  |
| `PORT`         | `3000`                                   | HTTP port for the status view                    |

## Where to deploy

You only need a tiny always-on container that can speak outbound HTTPS.

| option              | cost     | always-on | notes                                                    |
|---------------------|----------|-----------|----------------------------------------------------------|
| **Koyeb**           | free     | yes       | 1 free service, deploys from GitHub via Dockerfile.      |
| **Fly.io**          | ~$2/mo   | yes       | Smallest paid tier; trial credit covers ~2 months.       |
| **Oracle Cloud**    | free     | yes       | Always-Free Ampere VM (1 vCPU, 6 GB). Most generous.     |
| **Render**          | free     | **no**    | Free web services sleep after 15 min — breaks polling.   |

### Koyeb (recommended)

1. Push this repo to GitHub.
2. <https://app.koyeb.com> → Create Service → GitHub → pick the repo.
3. Builder: Dockerfile. Region: `fra` (Frankfurt). Instance: Eco Nano (512 MB)
   for free, or Eco Micro (~$2.7/mo) if Chromium OOMs.
4. Set env vars (mark sensitive ones as Secret).
5. Deploy. URL is `https://<service>-<account>.koyeb.app`.

### Fly.io

1. Install flyctl, log in: `iwr https://fly.io/install.ps1 -useb | iex; fly auth login`
2. `fly launch --no-deploy --copy-config --name paylogic-watcher` — accept
   defaults, **skip** creating Postgres / Redis.
3. `fly volumes create watcher_data --size 1 --region ams`
4. `fly secrets set NTFY_TOPIC=paylogic-watcher-7f1a9c2 TELEGRAM_BOT_TOKEN=...`
5. `fly deploy`

### Oracle Cloud Free VM

Spin up an Always-Free Ampere instance, install Docker, then
`docker run -d --restart=always -p 80:3000 -e NTFY_TOPIC=... -v /opt/watcher:/data <image>`.

> If `AUTO_CART=1`, give the container at least 512 MB — Chromium is hungry.

## Files

- `server.js` — Express app, poller, status view, Telegram callback wiring
- `src/paylogic.js` — the single HTTP call that does the availability check
- `src/notify.js` — ntfy.sh push helper
- `src/telegram-bot.js` — long-polling Telegram bot with inline-keyboard callbacks
- `src/checkout.js` — Playwright auto-checkout with pause-and-resume confirmation
- `src/state.js` — persistent state + flip history
- `Dockerfile`, `fly.toml` — deploy

## Caveats

- Resale platforms have bot mitigation. If the selectors stop matching, the
  Telegram message will say "Auto-checkout failed" with the error.
- This may violate Paylogic's terms of service. Use at your own risk —
  again, this code exists for learning and experimentation, not for
  large-scale or commercial automation.
