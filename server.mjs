import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import { handleApi } from './api.mjs';
import { handleWeb, handleBillingWebhook, handleTelegramWebhook } from './web.mjs';
import { makeMail, makeTelegram, makeDiscord, makeDodo, productsFromEnv } from './billing.mjs';
import { startJobs } from './jobs.mjs';

export function createApp({ env = process.env, ...overrides } = {}) {
  const dataDir = overrides.dataDir ?? env.DATA_DIR ?? './data';
  const db = overrides.db ?? openDb(dataDir);
  const port = Number(env.PORT || 3000);
  const baseUrl = overrides.baseUrl ?? (env.BASE_URL || `http://localhost:${port}`);
  const products = overrides.products ?? productsFromEnv(env);
  const telegramToken = env.TELEGRAM_BOT_TOKEN || '';
  const ctx = {
    env, db, dataDir, baseUrl, products,
    now: overrides.now ?? (() => Math.floor(Date.now() / 1000)),
    rate: new Map(),
    log: overrides.log ?? (line => console.log(line)),
    mail: overrides.mail ?? makeMail({ resendKey: env.RESEND_KEY, mailFrom: env.MAIL_FROM }),
    telegram: overrides.telegram ?? makeTelegram({ token: telegramToken }),
    discord: overrides.discord ?? makeDiscord(),
    dodo: overrides.dodo ?? makeDodo({ apiKey: env.DODO_API_KEY }),
    communityTesting: env.COMMUNITY_TESTING === '1',
    telegramBotUsername: String(env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, ''),
    telegramWebhookSecret: telegramToken
      ? createHash('sha256').update(`ewc-telegram:${telegramToken}`).digest('hex').slice(0, 32)
      : null,
  };
  return ctx;
}

async function handle(ctx, req, res) {
  const started = performance.now();
  let url = null;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; form-action 'self' https://checkout.dodopayments.com https://test.checkout.dodopayments.com; base-uri 'none'; frame-ancestors 'none'");
  const method = req.method;
  // Uptime checks use HEAD; Node drops the body from the reply.
  if (method === 'HEAD') req.method = 'GET';
  try {
    url = new URL(req.url || '/', 'http://local');
    if (url.pathname.startsWith('/v1/')) {
      await handleApi(ctx, req, res, url);
    } else if (url.pathname === '/billing/webhook' && req.method === 'POST') {
      await handleBillingWebhook(ctx, req, res);
    } else if (url.pathname.startsWith('/telegram/webhook/') && req.method === 'POST') {
      await handleTelegramWebhook(ctx, req, res, url);
    } else {
      await handleWeb(ctx, req, res, url);
    }
  } catch (err) {
    const status = !url ? 400 : Number.isInteger(err?.status) ? err.status : 500;
    if (!res.headersSent) {
      const json = url && (/^\/(?:v1|app-api)\//.test(url.pathname) || url.pathname === '/billing/webhook');
      res.writeHead(status, {
        'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(json ? JSON.stringify({ ok: false })
        : (status === 413 ? 'Too large' : status === 400 ? 'Bad request' : 'Something went wrong'));
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    const ms = Math.round(performance.now() - started);
    const pathname = url ? url.pathname : '[bad-request]';
    const logPath = pathname.startsWith('/telegram/webhook/') ? '/telegram/webhook/[redacted]' : pathname;
    ctx.log(`${method} ${logPath} ${res.statusCode} ${ms}ms`);
  }
}

export function createHttpServer(ctx) {
  return createServer((req, res) => { handle(ctx, req, res); });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const ctx = createApp();
  const server = createHttpServer(ctx);
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`EasyWRT Cloud listening on ${host}:${port}`);
  });
  const stopJobs = startJobs(ctx);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      stopJobs();
      server.close(() => {
        try { ctx.db.close(); } catch { /* already closed */ }
        process.exit(0);
      });
    });
  }
}
