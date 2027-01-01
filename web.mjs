import { readFileSync, readdirSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { all, get, run, tx, deleteRouter, disableHistoryStoreTx, moveHistory } from './db.mjs';
import { HISTORY_DEFAULT_DAYS, HISTORY_MAX_TOTAL } from './history.mjs';
import {
  isPremium, limitsFor, billingState, getSubscription, lifetimeSold, LIFETIME_CAP,
  createCheckoutUrl, verifyDodoSignature, applyDodoEvent,
} from './billing.mjs';
import { handleTelegramUpdate, ruleEnabled, RULE_KINDS } from './alerts.mjs';
import { sendJson, validateAction } from './api.mjs';
import {
  DAY, HOUR, allow, clampStr, hashToken, ipOf, newToken, parseCookies, readBody, safeNext,
} from './util.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOME = '/app/overview';
const RANGES = { '24h': 1, '7d': 7, '30d': 30, '1y': 365 };

// Paths the browser app renders. Anything else gets the same shell with a 404 status.
const PAGES = new Set(['/', '/community', '/pricing', '/self-host', '/security', '/faq', '/terms', '/privacy',
  '/login', '/signup', '/pair', '/app', '/app/overview', '/app/routers', '/app/logs/dns', '/app/backups',
  '/app/alerts', '/app/billing', '/app/account']);
// Addresses used before the console moved under /app, including links in old alert emails.
const MOVED = { '/routers': '/app/routers', '/alerts': '/app/alerts', '/billing': '/app/billing', '/account': '/app/account' };

const TYPES = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8',
};

// Asset links carry a content hash, so a deploy never mixes a new page with cached old styles.
const SHELL = (() => {
  const base = new URL('./public/', import.meta.url);
  const hash = createHash('sha256');
  for (const name of ['styles.css', 'cloud.css', ...readdirSync(new URL('js/', base)).sort().map(f => `js/${f}`)]) {
    hash.update(readFileSync(new URL(name, base)));
  }
  return readFileSync(new URL('index.html', base), 'utf8').replaceAll('__VERSION__', hash.digest('hex').slice(0, 12));
})();

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function redirect(res, location, status = 303) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

const fail = (res, status, code, error) => sendJson(res, status, { ok: false, code, error });

function currentUser(ctx, req) {
  const sid = parseCookies(req.headers.cookie).sid;
  if (!sid || !/^[0-9a-f]{64}$/.test(sid)) return null;
  return get(ctx.db, `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.hash = ? AND s.expires > ? AND u.deleted IS NULL`, hashToken(sid), ctx.now()) || null;
}

function originOk(ctx, req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return false;
  try {
    return new URL(origin).origin === new URL(ctx.baseUrl).origin;
  } catch {
    return false;
  }
}

async function jsonBody(req) {
  const raw = await readBody(req, 8 * 1024);
  if (!raw.length) return {};
  try {
    const data = JSON.parse(raw.toString('utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function cookieHeader(sid, maxAge) {
  return `sid=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function encodeLoginToken(next) {
  const base = newToken();
  return next ? `${base}.${Buffer.from(next).toString('base64url')}` : base;
}

function getRouter(db, user, id) {
  return get(db, 'SELECT * FROM routers WHERE id = ? AND user_id = ?', id, user.id) || null;
}

const round = value => (value === null || value === undefined ? null : Math.round(value * 100) / 100);

function downsample(rows, max = 240) {
  if (rows.length <= max) return rows;
  const size = Math.ceil(rows.length / max);
  const out = [];
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const point = { t: chunk[0].t };
    for (const key of Object.keys(chunk[0])) {
      if (key === 't') continue;
      let sum = 0;
      let count = 0;
      for (const row of chunk) {
        const value = row[key];
        if (typeof value === 'number' && Number.isFinite(value)) { sum += value; count++; }
      }
      point[key] = count ? sum / count : null;
    }
    out.push(point);
  }
  return out;
}

/* ---------------- Sign-in ---------------- */
async function login(ctx, req, res, data) {
  const email = String(data.email ?? '').trim().toLowerCase();
  const next = safeNext(data.next);
  if (email.length > 254 || !EMAIL_RE.test(email)) return fail(res, 400, 'bad_email', 'Enter a valid email address.');
  const ipOk = allow(ctx, `login-ip:${ipOf(req)}`, 20, HOUR);
  const emailOk = allow(ctx, `login-email:${email}`, 5, HOUR);
  if (!ipOk || !emailOk) return fail(res, 429, 'rate', 'Too many sign-in attempts. Try again in an hour.');
  const db = ctx.db;
  const now = ctx.now();
  let user = get(db, 'SELECT * FROM users WHERE email = ?', email);
  if (user?.deleted) return fail(res, 403, 'deleted', 'This account is scheduled for deletion.');
  if (!user) {
    run(db, 'INSERT INTO users (email, created) VALUES (?, ?) ON CONFLICT(email) DO NOTHING', email, now);
    user = get(db, 'SELECT * FROM users WHERE email = ?', email);
  }
  const token = encodeLoginToken(next);
  const hash = hashToken(token);
  run(db, 'INSERT INTO login_tokens (hash, user_id, expires) VALUES (?, ?, ?)', hash, user.id, now + 15 * 60);
  const link = `${ctx.baseUrl}/login/verify?token=${encodeURIComponent(token)}`;
  try {
    await ctx.mail.send({
      to: email,
      subject: 'Sign in to EasyWRT Cloud',
      text: `Open this link to sign in. It works once and expires in 15 minutes:\n\n${link}\n\nIf you did not ask to sign in, ignore this email.`,
    });
  } catch {
    run(db, 'DELETE FROM login_tokens WHERE hash = ?', hash);
    return fail(res, 503, 'mail', 'Could not send the sign-in email. Try again later.');
  }
  return sendJson(res, 200, { ok: true });
}

function verify(ctx, req, res, url) {
  const db = ctx.db;
  const now = ctx.now();
  const token = url.searchParams.get('token') || '';
  const valid = /^[0-9a-f]{64}(\.[A-Za-z0-9_-]+)?$/.test(token);
  const row = valid ? get(db, `SELECT t.*, u.deleted AS user_deleted FROM login_tokens t
    JOIN users u ON u.id = t.user_id WHERE t.hash = ?`, hashToken(token)) : null;
  if (row) run(db, 'DELETE FROM login_tokens WHERE hash = ?', row.hash);
  if (!row || row.expires <= now) return redirect(res, '/login?error=link');
  if (row.user_deleted) return redirect(res, '/login?error=deleted');
  let next = null;
  const suffix = token.split('.')[1];
  if (suffix) next = safeNext(Buffer.from(suffix, 'base64url').toString('utf8'));
  // Everyone who signs in during community testing keeps Premium for good.
  if (ctx.communityTesting) run(db, 'UPDATE users SET tester = 1 WHERE id = ?', row.user_id);
  const sid = newToken();
  run(db, 'INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)', hashToken(sid), row.user_id, now + 30 * DAY);
  res.setHeader('Set-Cookie', cookieHeader(sid, 30 * DAY));
  return redirect(res, next || HOME);
}

/* ---------------- Pairing ---------------- */
const pairCode = value => clampStr(String(value ?? ''), 16)?.toUpperCase() || null;

function pairingProblem(pairing, now) {
  if (!pairing || pairing.expires <= now) return 'This code is expired or not valid. Start pairing again on your router.';
  if (pairing.user_id) return 'This code has already been approved.';
  return null;
}

// Guessing codes would let an account take over someone else's router, so both steps share one limit.
const pairAllowed = (ctx, user) => allow(ctx, `pair-approve:${user.id}`, 30, HOUR);

function pairCheck(ctx, res, user, code) {
  if (!pairAllowed(ctx, user)) return fail(res, 429, 'rate', 'Too many attempts. Try again in an hour.');
  const pairing = get(ctx.db, 'SELECT * FROM pairings WHERE code = ?', code);
  const problem = pairingProblem(pairing, ctx.now());
  if (problem) return fail(res, 400, 'bad_code', problem);
  return sendJson(res, 200, { ok: true, code: pairing.code, model: pairing.model });
}

function pairApprove(ctx, res, user, data) {
  if (!pairAllowed(ctx, user)) return fail(res, 429, 'rate', 'Too many attempts. Try again in an hour.');
  const db = ctx.db;
  const now = ctx.now();
  const code = pairCode(data.code);
  const name = clampStr(data.name, 64);
  const problem = tx(db, () => {
    const pairing = get(db, 'SELECT * FROM pairings WHERE code = ?', code);
    const invalid = pairingProblem(pairing, now);
    if (invalid) return ['bad_code', invalid];
    const limits = limitsFor(isPremium(ctx, user, now));
    const count = get(db, 'SELECT count(*) AS n FROM routers WHERE user_id = ?', user.id).n;
    const pending = get(db, 'SELECT count(*) AS n FROM pairings WHERE user_id = ? AND expires > ?', user.id, now).n;
    if (count + pending >= limits.routers) {
      return ['limit', `Your plan includes ${limits.routers} router${limits.routers === 1 ? '' : 's'}. Remove one before adding another.`];
    }
    run(db, 'UPDATE pairings SET user_id = ?, name = ? WHERE code = ? AND user_id IS NULL', user.id, name, code);
    return null;
  });
  if (problem) return fail(res, 400, ...problem);
  return sendJson(res, 200, { ok: true });
}

/* ---------------- Console data ---------------- */
function historySummary(db, routerId) {
  const row = get(db, 'SELECT enabled, days, epoch FROM history_store WHERE router_id = ?', routerId);
  const stats = get(db, `SELECT count(*) AS count, coalesce(sum(size), 0) AS used, max(updated) AS updated
    FROM history_pieces WHERE router_id = ?`, routerId);
  return {
    enabled: row ? row.enabled === 1 : false,
    days: row ? row.days : HISTORY_DEFAULT_DAYS,
    epoch: row ? row.epoch : 0,
    count: stats.count, used: stats.used, updated: stats.updated, max: HISTORY_MAX_TOTAL,
  };
}

function routerJson(db, router, now) {
  const last = get(db, 'SELECT * FROM samples WHERE router_id = ? ORDER BY at DESC LIMIT 1', router.id);
  return {
    id: router.id, name: router.name || router.model || `Router ${router.id}`, model: router.model,
    version: router.version, created: router.created, last_seen: router.last_seen, uptime: router.uptime,
    online: Boolean(router.last_seen && now - router.last_seen < 5 * 60), paused: router.paused === 1,
    cpu: round(last?.cpu), mem: round(last?.mem), temp: round(last?.temp), clients: last?.clients ?? null,
    wan_up: last && last.wan_up !== null ? last.wan_up === 1 : null,
  };
}

function actionJson(row) {
  return { id: row.id, router_id: row.router_id, type: row.type, status: row.status, result: row.result, created: row.created };
}

function dnsData(db, ids, days, now, limit) {
  if (!ids.length) return { days, total: 0, dropped: 0, domains: [], series: [] };
  const marks = ids.map(() => '?').join(',');
  const cutoff = now - days * DAY;
  const step = days === 1 ? HOUR : DAY;
  const summary = get(db, `SELECT coalesce(sum(total), 0) AS total, coalesce(sum(dropped), 0) AS dropped
    FROM snapshots WHERE router_id IN (${marks}) AND at >= ?`, ...ids, cutoff);
  const domains = all(db, `SELECT s.router_id, j.key AS name, sum(j.value) AS queries
    FROM snapshots s, json_each(s.domains) j WHERE s.router_id IN (${marks}) AND s.at >= ? AND j.type = 'integer'
    GROUP BY s.router_id, j.key ORDER BY queries DESC, name LIMIT ?`, ...ids, cutoff, limit);
  // A snapshot covers a whole counting window; it is charted at the time the window was last uploaded.
  const buckets = new Map(all(db, `SELECT (at / ${step}) * ${step} AS t, sum(total) AS total FROM snapshots
    WHERE router_id IN (${marks}) AND at >= ? GROUP BY 1`, ...ids, cutoff).map(row => [row.t, row.total]));
  const series = [];
  for (let t = Math.floor(cutoff / step) * step + step; t <= now; t += step) series.push({ t, total: buckets.get(t) ?? 0 });
  return { days, total: summary.total, dropped: summary.dropped, domains, series };
}

function stateJson(ctx, user) {
  const db = ctx.db;
  const now = ctx.now();
  const billing = billingState(ctx, user, now);
  const products = ctx.products || {};
  const mine = (sql, ...args) => all(db, sql.replace('MINE', 'router_id IN (SELECT id FROM routers WHERE user_id = ?)'), user.id, ...args);
  const channels = all(db, 'SELECT kind, target, verified FROM alert_channels WHERE user_id = ?', user.id);
  const pendingTelegram = channels.find(c => c.kind === 'telegram' && !c.verified);
  return {
    ok: true,
    account: { email: user.email, created: user.created, tester: user.tester === 1 },
    plan: {
      ...limitsFor(billing.premium), label: billing.label, detail: billing.detail, trial_end: billing.trialEnd,
      past_due: billing.pastDue, status: billing.sub?.status ?? null, term: billing.sub?.plan ?? null,
      portal: Boolean(billing.sub?.dodo_customer),
      checkout: Object.keys(products).filter(key => products[key]),
      lifetime_left: Math.max(0, LIFETIME_CAP - lifetimeSold(db)),
    },
    routers: all(db, 'SELECT * FROM routers WHERE user_id = ? ORDER BY id', user.id).map(r => ({ ...routerJson(db, r, now), history: historySummary(db, r.id) })),
    devices: mine('SELECT router_id, mac, name, first_seen, last_seen FROM devices WHERE MINE ORDER BY last_seen DESC LIMIT 500'),
    backups: mine('SELECT id, router_id, at, size FROM backups WHERE MINE ORDER BY at DESC, id DESC'),
    alerts: mine(`SELECT id, router_id, kind, at, detail, resolved FROM alert_events
      WHERE MINE AND kind != 'recovery' ORDER BY resolved IS NOT NULL, at DESC LIMIT 100`),
    actions: mine('SELECT * FROM actions WHERE MINE ORDER BY id DESC LIMIT 50').map(actionJson),
    rules: Object.fromEntries(RULE_KINDS.map(kind => [kind, ruleEnabled(db, user.id, kind)])),
    channels: {
      telegram: channels.some(c => c.kind === 'telegram' && c.verified === 1),
      telegram_available: Boolean(ctx.telegramBotUsername),
      telegram_link: pendingTelegram && ctx.telegramBotUsername
        ? `https://t.me/${ctx.telegramBotUsername}?start=${pendingTelegram.target}` : null,
      discord: channels.some(c => c.kind === 'discord' && c.verified === 1),
    },
  };
}

// Ranges beyond the plan fall back to the longest one it includes.
function planDays(ctx, user, range) {
  const max = limitsFor(isPremium(ctx, user, ctx.now())).historyDays;
  const days = RANGES[range] ?? 1;
  return days <= max ? days : max;
}

function metricsJson(ctx, user, router, range) {
  const db = ctx.db;
  const now = ctx.now();
  const days = planDays(ctx, user, range);
  const rows = days === 1
    ? all(db, `SELECT at AS t, cpu, mem, temp, latency_ms AS latency, clients, rx_bps * 8 / 1e6 AS down, tx_bps * 8 / 1e6 AS up
        FROM samples WHERE router_id = ? AND at >= ? ORDER BY at`, router.id, now - DAY)
    : all(db, `SELECT hour AS t, cpu_avg AS cpu, mem_max AS mem, temp_max AS temp, latency_avg AS latency,
        clients_max AS clients, rx_bytes * 8 / 3600.0 / 1e6 AS down, tx_bytes * 8 / 3600.0 / 1e6 AS up
        FROM samples_hourly WHERE router_id = ? AND hour >= ? ORDER BY hour`, router.id, now - days * DAY);
  const points = downsample(rows).map(row => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, key === 't' ? value : round(value)])));
  const devices = all(db, `SELECT d.mac, d.name, d.first_seen, d.last_seen,
      coalesce(sum(t.rx_bytes), 0) AS rx, coalesce(sum(t.tx_bytes), 0) AS tx
    FROM devices d LEFT JOIN device_traffic t ON t.router_id = d.router_id AND t.mac = d.mac AND t.hour >= ?
    WHERE d.router_id = ? GROUP BY d.mac ORDER BY rx + tx DESC, d.last_seen DESC LIMIT 50`,
  Math.floor((now - days * DAY) / HOUR) * HOUR, router.id);
  return { ok: true, days, from: now - days * DAY, to: now, points, devices };
}

/* ---------------- Console changes ---------------- */
async function routerChange(ctx, res, user, router, action, data) {
  const db = ctx.db;
  const now = ctx.now();
  if (action === 'actions') {
    if (!isPremium(ctx, user, now)) return fail(res, 403, 'premium', 'Remote actions are available on Premium.');
    const { type, ...args } = data;
    const valid = validateAction(type, args);
    if (!valid) return fail(res, 400, 'bad_action', 'That action or its arguments are not valid.');
    const waiting = get(db, `SELECT count(*) AS n FROM actions WHERE router_id = ? AND type = ?
      AND status IN ('pending', 'sent') AND expires > ?`, router.id, valid.type, now).n;
    if (waiting) return fail(res, 409, 'waiting', 'That request is already waiting for the router.');
    run(db, `INSERT INTO actions (router_id, type, args, created, expires, status)
      VALUES (?, ?, ?, ?, ?, 'pending')`, router.id, valid.type, JSON.stringify(valid.args), now, now + 10 * 60);
  } else if (action === 'rename') {
    const name = clampStr(data.name, 64);
    if (!name) return fail(res, 400, 'bad_name', 'Enter a router name.');
    run(db, 'UPDATE routers SET name = ? WHERE id = ?', name, router.id);
  } else if (action === 'reporting') {
    if (typeof data.paused !== 'boolean') return fail(res, 400, 'bad_request', 'Bad request.');
    run(db, 'UPDATE routers SET paused = ? WHERE id = ?', data.paused ? 1 : 0, router.id);
  } else if (action === 'history/delete') {
    tx(db, () => disableHistoryStoreTx(db, router.id));
  } else if (action === 'history/move') {
    const targetId = Number(data.target);
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === router.id) {
      return fail(res, 400, 'bad_history_target', 'Choose another router.');
    }
    const target = getRouter(db, user, targetId);
    if (!target) return fail(res, 404, 'router', 'That router is not in your account.');
    const result = moveHistory(ctx, user.id, router.id, target.id);
    if (!result.ok) {
      return fail(res, 409, 'history_target_used', 'This router already has saved history. Delete its saved history first, then move the other router’s history here.');
    }
    return sendJson(res, 200, { ok: true, target: target.id });
  } else {
    deleteRouter(ctx, router.id);
  }
  return sendJson(res, 200, { ok: true });
}

function discordUrl(value) {
  const raw = clampStr(value, 300);
  try {
    const { protocol, hostname, pathname } = new URL(raw);
    return protocol === 'https:' && /^(?:[\w-]+\.)?discord(?:app)?\.com$/i.test(hostname) &&
      pathname.startsWith('/api/webhooks/') ? raw : null;
  } catch {
    return null;
  }
}

async function alertChange(ctx, res, user, action, data) {
  const db = ctx.db;
  if (action === 'resolve') {
    const only = Number.isSafeInteger(data.id) ? data.id : null;
    if (only === null && data.all !== true) return fail(res, 400, 'bad_request', 'Bad request.');
    run(db, `UPDATE alert_events SET resolved = ? WHERE resolved IS NULL AND (? IS NULL OR id = ?)
      AND router_id IN (SELECT id FROM routers WHERE user_id = ?)`, ctx.now(), only, only, user.id);
  } else if (action === 'rules') {
    const changes = Object.entries(data);
    if (!changes.length || changes.some(([kind, on]) => !RULE_KINDS.includes(kind) || typeof on !== 'boolean')) {
      return fail(res, 400, 'bad_rule', 'Unknown alert rule.');
    }
    tx(db, () => {
      for (const [kind, on] of changes) {
        run(db, `INSERT INTO alert_rules (user_id, kind, enabled) VALUES (?, ?, ?)
          ON CONFLICT(user_id, kind) DO UPDATE SET enabled = excluded.enabled`, user.id, kind, on ? 1 : 0);
      }
    });
  } else if (action === 'telegram') {
    if (!get(db, "SELECT id FROM alert_channels WHERE user_id = ? AND kind = 'telegram' AND verified = 1", user.id)) {
      run(db, "DELETE FROM alert_channels WHERE user_id = ? AND kind = 'telegram'", user.id);
      run(db, "INSERT INTO alert_channels (user_id, kind, target, verified) VALUES (?, 'telegram', ?, 0)", user.id, newToken());
    }
  } else if (action === 'discord') {
    if (!allow(ctx, `discord:${user.id}`, 10, HOUR)) return fail(res, 429, 'rate', 'Too many Discord tests. Try again in an hour.');
    const target = discordUrl(data.url);
    if (!target) return fail(res, 400, 'bad_discord', 'Enter a Discord webhook URL from discord.com.');
    try {
      await ctx.discord.send(target, 'EasyWRT Cloud test message. Alerts will be sent here.');
    } catch {
      return fail(res, 502, 'discord_failed', 'Discord did not accept the test message. Check the webhook URL.');
    }
    run(db, "DELETE FROM alert_channels WHERE user_id = ? AND kind = 'discord'", user.id);
    run(db, "INSERT INTO alert_channels (user_id, kind, target, verified) VALUES (?, 'discord', ?, 1)", user.id, target);
  } else {
    if (data.kind !== 'telegram' && data.kind !== 'discord') return fail(res, 400, 'bad_request', 'Bad request.');
    run(db, 'DELETE FROM alert_channels WHERE user_id = ? AND kind = ?', user.id, data.kind);
  }
  return sendJson(res, 200, { ok: true });
}

async function checkout(ctx, res, user, data) {
  const sub = getSubscription(ctx.db, user.id);
  if (user.tester || (sub?.plan === 'lifetime' && sub.status === 'active')) {
    return fail(res, 409, 'lifetime', 'You have lifetime access. No further payments.');
  }
  try {
    return sendJson(res, 200, { ok: true, url: await createCheckoutUrl(ctx, user, String(data.plan || '')) });
  } catch (err) {
    if (err?.status === 409) return fail(res, 409, 'sold_out', 'Lifetime is sold out.');
    if (err?.status === 400) return fail(res, 400, 'bad_plan', 'Choose a plan.');
    return fail(res, 503, 'checkout', 'Could not start checkout. Try again later.');
  }
}

async function handleAppApi(ctx, req, res, url) {
  const db = ctx.db;
  const path = url.pathname.slice('/app-api'.length);
  const post = req.method === 'POST';
  if (!post && req.method !== 'GET') return fail(res, 405, 'method', 'Method not allowed.');
  if (post && !originOk(ctx, req)) return fail(res, 403, 'origin', 'Bad request.');
  const data = post ? await jsonBody(req) : null;
  if (post && !data) return fail(res, 400, 'bad_request', 'Bad request.');

  if (post && path === '/login') return login(ctx, req, res, data);
  if (post && path === '/logout') {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid) run(db, 'DELETE FROM sessions WHERE hash = ?', hashToken(sid));
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    return sendJson(res, 200, { ok: true });
  }

  const user = currentUser(ctx, req);
  if (!post && path === '/state' && !user) return sendJson(res, 200, { ok: true, account: null });
  if (!user) return fail(res, 401, 'signed_out', 'Sign in to continue.');

  if (!post) {
    if (path === '/state') return sendJson(res, 200, stateJson(ctx, user));
    if (path === '/pair') return pairCheck(ctx, res, user, pairCode(url.searchParams.get('code')));
    if (path === '/dns') {
      const wanted = url.searchParams.get('router');
      const ids = all(db, 'SELECT id FROM routers WHERE user_id = ?', user.id).map(r => r.id)
        .filter(id => !wanted || String(id) === wanted);
      return sendJson(res, 200, { ok: true, ...dnsData(db, ids, planDays(ctx, user, url.searchParams.get('range')), ctx.now(), 500) });
    }
    if (path === '/portal') {
      const sub = getSubscription(db, user.id);
      if (!sub?.dodo_customer) return fail(res, 404, 'portal', 'There is no billing profile for this account.');
      const portal = await ctx.dodo.portal(sub.dodo_customer).catch(() => null);
      if (!portal) return fail(res, 503, 'portal', 'Could not open the billing portal. Try again later.');
      return sendJson(res, 200, { ok: true, url: portal });
    }
  }
  const routerMatch = /^\/routers\/(\d+)\/(metrics|actions|rename|reporting|delete|history\/move|history\/delete)$/.exec(path);
  if (routerMatch && post === (routerMatch[2] !== 'metrics')) {
    const router = getRouter(db, user, Number(routerMatch[1]));
    if (!router) return fail(res, 404, 'router', 'That router is not in your account.');
    if (!post) return sendJson(res, 200, metricsJson(ctx, user, router, url.searchParams.get('range')));
    return routerChange(ctx, res, user, router, routerMatch[2], data);
  }
  if (post) {
    if (path === '/pair') return pairApprove(ctx, res, user, data);
    const alertMatch = /^\/alerts\/(resolve|rules|telegram|discord|remove)$/.exec(path);
    if (alertMatch) return alertChange(ctx, res, user, alertMatch[1], data);
    if (path === '/checkout') return checkout(ctx, res, user, data);
    if (path === '/account/delete') {
      const routerIds = all(db, 'SELECT id FROM routers WHERE user_id = ?', user.id).map(row => row.id);
      tx(db, () => {
        for (const routerId of routerIds) {
          run(db, 'DELETE FROM history_pieces WHERE router_id = ?', routerId);
          run(db, 'DELETE FROM history_store WHERE router_id = ?', routerId);
        }
        run(db, 'UPDATE users SET deleted = ? WHERE id = ?', ctx.now(), user.id);
        run(db, 'DELETE FROM sessions WHERE user_id = ?', user.id);
        run(db, 'DELETE FROM login_tokens WHERE user_id = ?', user.id);
      });
      res.setHeader('Set-Cookie', cookieHeader('', 0));
      return sendJson(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'not_found', 'Not found.');
}

function exportData(ctx, user, now) {
  const db = ctx.db;
  const routers = all(db, 'SELECT * FROM routers WHERE user_id = ? ORDER BY id', user.id);
  const ids = routers.map(router => router.id);
  const rowsFor = (sql, extra = []) => ids.length ? all(db, sql, ...ids, ...extra) : [];
  const placeholders = ids.map(() => '?').join(',');
  const snapshots = rowsFor(`SELECT router_id, id, since, at, domains, total, dropped FROM snapshots
    WHERE router_id IN (${placeholders}) ORDER BY router_id, at`).map(row => {
    const totals = row.domains === '{"scope":"totals"}';
    let domains = {};
    if (!totals) { try { domains = JSON.parse(row.domains); } catch { domains = {}; } }
    return { router_id: row.router_id, id: row.id, since: row.since, at: row.at, scope: totals ? 'totals' : 'domains', domains, total: row.total, dropped: row.dropped };
  });
  const sub = getSubscription(db, user.id);
  return {
    exported_at: new Date(now * 1000).toISOString(),
    user: { id: user.id, email: user.email, created: user.created, trial_end: user.trial_end, tester: user.tester === 1 },
    subscription: sub,
    routers: routers.map(({ token_hash: _tokenHash, ...rest }) => rest),
    devices: rowsFor(`SELECT * FROM devices WHERE router_id IN (${placeholders}) ORDER BY router_id, mac`),
    device_traffic: rowsFor(`SELECT * FROM device_traffic WHERE router_id IN (${placeholders}) ORDER BY router_id, mac, hour`),
    samples_hourly: rowsFor(`SELECT * FROM samples_hourly WHERE router_id IN (${placeholders}) ORDER BY router_id, hour`),
    samples: rowsFor(`SELECT * FROM samples WHERE router_id IN (${placeholders}) ORDER BY router_id, at`),
    snapshots,
    usage: rowsFor(`SELECT * FROM usage WHERE router_id IN (${placeholders}) ORDER BY router_id, period, at`),
    backups: rowsFor(`SELECT * FROM backups WHERE router_id IN (${placeholders}) ORDER BY router_id, id`),
    history_store: rowsFor(`SELECT * FROM history_store WHERE router_id IN (${placeholders}) ORDER BY router_id`),
    history_pieces: rowsFor(`SELECT * FROM history_pieces WHERE router_id IN (${placeholders}) ORDER BY router_id, kind, day`)
      .map(({ body, ...rest }) => ({ ...rest, body: Buffer.from(body).toString('base64') })),
    actions: rowsFor(`SELECT * FROM actions WHERE router_id IN (${placeholders}) ORDER BY router_id, id`).map(action => {
      let args = {};
      try { args = JSON.parse(action.args); } catch { args = {}; }
      return { ...action, args };
    }),
    alert_channels: all(db, 'SELECT * FROM alert_channels WHERE user_id = ? ORDER BY id', user.id),
    alert_rules: all(db, 'SELECT * FROM alert_rules WHERE user_id = ? ORDER BY kind', user.id),
    alert_events: rowsFor(`SELECT * FROM alert_events WHERE router_id IN (${placeholders}) ORDER BY router_id, at`),
  };
}

export async function handleBillingWebhook(ctx, req, res) {
  const raw = await readBody(req, 64 * 1024);
  const secret = ctx.env.DODO_WEBHOOK_SECRET || '';
  if (!verifyDodoSignature(secret, req.headers, raw, ctx.now())) return sendJson(res, 401, { ok: false });
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return sendJson(res, 400, { ok: false }); }
  await applyDodoEvent(ctx, event, ctx.now());
  return sendJson(res, 200, { ok: true });
}

export async function handleTelegramWebhook(ctx, req, res, url) {
  const secret = ctx.telegramWebhookSecret;
  const provided = url.pathname.slice('/telegram/webhook/'.length);
  if (!secret || typeof provided !== 'string') return sendJson(res, 404, { ok: false });
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return sendJson(res, 404, { ok: false });
  let update = null;
  try { update = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')); } catch { update = null; }
  if (update) handleTelegramUpdate(ctx, update);
  return sendJson(res, 200, { ok: true });
}

function sendAsset(res, path) {
  const rel = path.slice('/public/'.length);
  if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:css|js|svg|png|woff2|txt)$/.test(rel)) return false;
  let body;
  try { body = readFileSync(new URL(`./public/${rel}`, import.meta.url)); } catch { return false; }
  res.writeHead(200, {
    'Content-Type': TYPES[rel.split('.').pop()],
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(body);
  return true;
}

export async function handleWeb(ctx, req, res, url) {
  const path = url.pathname.replace(/(.)\/+$/, '$1');
  if (path.startsWith('/app-api/')) return handleAppApi(ctx, req, res, url);
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false });
  if (path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('ok');
  }
  if (path.startsWith('/public/') && sendAsset(res, path)) return undefined;
  if (path === '/login/verify') return verify(ctx, req, res, url);
  const moved = MOVED[path] ?? (/^\/routers\/\d+$/.test(path) ? `/app${path}` : null);
  if (moved) return redirect(res, moved, 301);
  if (path === '/account/export') {
    const user = currentUser(ctx, req);
    if (!user) return redirect(res, '/login?next=/app/account');
    const body = JSON.stringify(exportData(ctx, user, ctx.now()), null, 1);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="easywrt-cloud-export.json"',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    return res.end(body);
  }
  return sendHtml(res, PAGES.has(path) || /^\/app\/routers\/\d+$/.test(path) ? 200 : 404, SHELL);
}
