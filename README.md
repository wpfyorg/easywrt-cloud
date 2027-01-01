# EasyWRT Cloud

A small hosted service for OpenWrt routers running EasyWRT. Routers pair with a code, check in once a minute, upload DNS snapshots and encrypted backups, and receive alerts when they go offline or something looks wrong. When history storage is turned on, routers can also upload encrypted history pieces that the server stores in SQLite and cannot read; pieces follow the router's chosen 7, 30 or 90 day limit, capped by the account plan's history retention. The hosted instance runs at [easywrt.bricksgenius.com](https://easywrt.bricksgenius.com); this repository is the whole server and can be self-hosted.

One Node process, one SQLite database, and a plain JavaScript site and console in `public/` that talks to the JSON API under `/app-api`. No framework, no build step, no npm dependencies. Requires Node 22.13 or newer.

## Run locally

```sh
DATA_DIR=./data PORT=3000 BASE_URL=http://localhost:3000 node server.mjs
```

Check it is up:

```sh
curl http://127.0.0.1:3000/healthz
```

Run the tests (fully offline, in-memory SQLite, fake senders):

```sh
node --test
```

Sign-in emails go through Resend, so set `RESEND_KEY` and `MAIL_FROM` before signing in. The session cookie is `Secure`: Chrome and Firefox accept it on `http://localhost`, other setups need HTTPS, which Caddy provides in production.

## Configuration

Everything is configured through environment variables.

| Variable | Purpose |
| --- | --- |
| `BASE_URL` | Public URL, e.g. `https://easywrt.bricksgenius.com`. Used for links and POST origin checks. |
| `PORT`, `HOST` | Listen address. Defaults `3000` and `127.0.0.1` (put Caddy in front). |
| `DATA_DIR` | SQLite database and backup files. Default `./data`. |
| `RESEND_KEY`, `MAIL_FROM` | Resend API key and sender address for magic links and alerts. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | Optional bot for Telegram alerts. |
| `COMMUNITY_TESTING` | Set to `1` during community testing. Everyone who signs in while it is on keeps Premium for good, also after it is switched off. |
| `DODO_API_KEY` | Dodo Payments API key (checkout and customer portal). |
| `DODO_WEBHOOK_SECRET` | Dodo webhook signing secret (`whsec_...`). |
| `DODO_PRODUCT_MONTHLY`, `DODO_PRODUCT_YEARLY`, `DODO_PRODUCT_LIFETIME` | Dodo product IDs for the three plans. |

## Self-hosting

The hosted instance runs as one small VM (Oracle Cloud Always Free) and stores its data in Oracle US East (Ashburn); Resend sends email, Dodo handles payments, and nightly backups go to Cloudflare R2. The same steps work on any Ubuntu VM.

1. Create an Ubuntu 24.04 VM with ports 80 and 443 open. Point `easywrt.bricksgenius.com` (or your domain) at it. Install Node 22, Caddy, `sqlite3` and `rclone`.
2. Copy this repository to `/opt/easywrt-cloud` and create a service user:
   ```sh
   useradd --system --home /var/lib/easywrt-cloud --shell /usr/sbin/nologin easywrt-cloud
   ```
3. Write `/etc/easywrt-cloud/env` with mode `600` (owned by root; systemd reads it before dropping privileges):
   ```sh
   BASE_URL=https://easywrt.bricksgenius.com
   RESEND_KEY=...
   MAIL_FROM=...
   DODO_API_KEY=...
   DODO_WEBHOOK_SECRET=...
   DODO_PRODUCT_MONTHLY=...
   DODO_PRODUCT_YEARLY=...
   DODO_PRODUCT_LIFETIME=...
   TELEGRAM_BOT_TOKEN=...
   TELEGRAM_BOT_USERNAME=...
   ```
4. Install the service:
   ```sh
   cp deploy/easywrt-cloud.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now easywrt-cloud
   ```
   It listens on `127.0.0.1:3000`, stores data in `/var/lib/easywrt-cloud` (created by systemd), and logs method, path, status and duration only.
5. Install Caddy:
   ```sh
   cp deploy/Caddyfile /etc/caddy/Caddyfile
   systemctl reload caddy
   ```
   Caddy terminates TLS and forwards the real client address. Behind Cloudflare, `{remote_host}` is Cloudflare's address and everyone shares one sign-in limit: accept traffic from Cloudflare only and use `{http.request.header.CF-Connecting-IP}` instead. Its access log is off so query strings (magic-link tokens) are never written to logs.
6. Email (Resend): add your sending domain in Resend, publish the SPF and DKIM DNS records it shows (plus a DMARC record), then set `MAIL_FROM` to an address on that domain and `RESEND_KEY` to an API key. Mail is required for sign-in.
7. Telegram alerts (optional): create a bot with @BotFather, set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME`, and register the webhook. The webhook secret in the URL is derived from the bot token:
   ```sh
   SECRET=$(printf 'ewc-telegram:%s' "$TELEGRAM_BOT_TOKEN" | sha256sum | cut -c1-32)
   curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook?url=$BASE_URL/telegram/webhook/$SECRET"
   ```
8. Dodo Payments: create monthly, yearly and lifetime products and set the `DODO_PRODUCT_*` IDs. Add a webhook endpoint at `https://easywrt.bricksgenius.com/billing/webhook` for `payment.succeeded`, `subscription.active`, `subscription.renewed`, `subscription.cancelled`, and `payment.failed` (also subscription failed/past_due/on_hold events), and set `DODO_WEBHOOK_SECRET` to its signing secret. Checkout, portal and webhook payloads should be re-checked against Dodo's current docs before taking real payments.
9. Backups: create a private Cloudflare R2 bucket and an `rclone` remote named `r2` configured for it, then:
   ```sh
   cp deploy/backup.service deploy/backup.timer /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now backup.timer
   systemctl start backup.service   # test one run
   ```
   `backup.sh` writes a consistent copy with `sqlite3 .backup`, packs it with the uploaded backups, uploads to `R2_REMOTE` (default `r2:easywrt-cloud-backups`), and deletes archives older than 30 days. Adjust `R2_REMOTE`, `DATA_DIR` or `KEEP_DAYS` in the unit if needed.

To restore: download the newest archive from R2 and stop `easywrt-cloud`. With the service stopped, remove `cloud.db-wal` and `cloud.db-shm` from `/var/lib/easywrt-cloud` before replacing `cloud.db`, extract `cloud.db` and `backups/` into `/var/lib/easywrt-cloud` with owner `easywrt-cloud`, then start the service.

Before going live, confirm the Dodo webhook signature scheme, your Resend DNS records, and your Telegram bot settings. These were not verified against the live services during development.

## License

AGPL-3.0. See [LICENSE](LICENSE).
