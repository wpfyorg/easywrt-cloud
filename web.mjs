import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { all, get, run, tx, deleteRouter, deleteHistoryPieces, moveHistory } from './db.mjs';
import { HISTORY_DEFAULT_DAYS, HISTORY_MAX_TOTAL } from './history.mjs';
import {
  isPremium, limitsFor, billingState, getSubscription, lifetimeSold, LIFETIME_CAP,
  createCheckoutUrl, verifyDodoSignature, applyDodoEvent, PLANS,
} from './billing.mjs';
import { handleTelegramUpdate, ruleEnabled } from './alerts.mjs';
import { RULE_KINDS } from './alerts.mjs';
import { sendJson, validateAction } from './api.mjs';
import * as pages from './views/pages.mjs';
import {
  DAY, HOUR, allow, clampStr, hashToken, ipOf, newToken, parseCookies, readBody, safeNext,
} from './util.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ORIGIN_ERROR = 'Bad request.';

const MSG = {
  paired: 'Router approved. It connects within a few seconds.',
  disconnected: 'Router disconnected and its data deleted.',
  renamed: 'Router renamed.',
  history_moved: 'Saved history moved to this router.',
  history_deleted: 'Saved history deleted.',
  action: 'Action queued for the router.',
  rules: 'Alert rules saved.',
  telegram: 'Open the Telegram link below to finish connecting.',
  discord: 'Discord webhook saved. A test message was sent.',
  removed: 'Channel removed.',
};

const ERR = {
  bad_action: 'That action or its arguments are not valid.',
  premium: 'Remote actions are available on Premium.',
  bad_name: 'Enter a router name.',
  bad_history_target: 'Choose another router.',
  history_target_used: 'This router already has saved history. Delete its saved history first, then move the other router\'s history here.',
  bad_discord: 'Enter a Discord webhook URL from discord.com.',
  discord_failed: 'Discord did not accept the test message. Check the webhook URL.',
  discord_limit: 'Too many Discord tests. Try again in an hour.',
};

const COLORS = ['#006eff', '#a15c07', '#3b5f9e'];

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

async function formBody(req) {
  const raw = await readBody(req, 8 * 1024);
  return new URLSearchParams(raw.toString('utf8'));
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

function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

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

function lineChart(title, unit, rows, defs) {
  const points = downsample(rows);
  return {
    type: 'line',
    title,
    unit,
    labels: points.map(row => row.t),
    series: defs.map((def, index) => ({
      name: def.name,
      color: COLORS[index % COLORS.length],
      values: points.map(row => round(def.value(row))),
    })),
  };
}

function throughputCharts(label, rows) {
  return [
    {
      title: 'Throughput',
      chart: rows.length ? lineChart(`Throughput, last ${label}`, 'Mbps', rows, [
        { name: 'Download', value: row => row.rx_bps === null ? null : row.rx_bps * 8 / 1e6 },
        { name: 'Upload', value: row => row.tx_bps === null ? null : row.tx_bps * 8 / 1e6 },
      ]) : null,
    },
    {
      title: 'CPU and memory',
      chart: rows.length ? lineChart(`CPU and memory, last ${label}`, '%', rows, [
        { name: 'CPU', value: row => row.cpu },
        { name: 'Memory', value: row => row.mem },
      ]) : null,
    },
    {
      title: 'Temperature',
      chart: rows.length ? lineChart(`Temperature, last ${label}`, '°C', rows, [
        { name: 'Temperature', value: row => row.temp },
      ]) : null,
    },
    {
      title: 'Latency',
      chart: rows.length ? lineChart(`Latency, last ${label}`, 'ms', rows, [
        { name: 'Latency', value: row => row.latency },
      ]) : null,
    },
    {
      title: 'Clients',
      chart: rows.length ? lineChart(`Clients, last ${label}`, 'clients', rows, [
        { name: 'Clients', value: row => row.clients },
      ]) : null,
    },
  ];
}

function buildCharts(db, routerId, range, label, days, now) {
  if (range === '24h') {
    const rows = all(db, `SELECT at AS t, cpu, mem, temp, latency_ms AS latency, loss,
      clients, rx_bps, tx_bps FROM samples WHERE router_id = ? AND at >= ? ORDER BY at`,
    routerId, now - DAY);
    return throughputCharts(label, rows);
  }
  const rows = all(db, `SELECT hour AS t, cpu_avg AS cpu, mem_max AS mem, temp_max AS temp,
    latency_avg AS latency, loss_avg AS loss, clients_max AS clients, rx_bytes, tx_bytes
    FROM samples_hourly WHERE router_id = ? AND hour >= ? ORDER BY hour`,
  routerId, now - days * DAY).map(row => ({
    ...row,
    rx_bps: row.rx_bytes === null ? null : row.rx_bytes / 3600,
    tx_bps: row.tx_bytes === null ? null : row.tx_bytes / 3600,
  }));
  return throughputCharts(label, rows);
}

function buildSpark(db, routerId, now) {
  const rows = all(db, `SELECT at AS t, coalesce(rx_bps, 0) + coalesce(tx_bps, 0) AS bps
    FROM samples WHERE router_id = ? AND at >= ? ORDER BY at`, routerId, now - DAY);
  if (!rows.length) return null;
  const points = downsample(rows, 48);
  return {
    type: 'spark',
    title: 'Throughput, last 24 hours',
    unit: 'Mbps',
    labels: points.map(point => point.t),
    series: [{
      name: 'Throughput',
      color: COLORS[0],
      values: points.map(point => round(point.bps === null ? null : point.bps * 8 / 1e6)),
    }],
  };
}

function dnsHistory(db, routerId, days, now) {
  const cutoff = now - days * DAY;
  const summary = get(db, `SELECT count(*) AS windows, coalesce(sum(total), 0) AS total,
    coalesce(sum(dropped), 0) AS dropped FROM snapshots WHERE router_id = ? AND at >= ?`, routerId, cutoff);
  const domains = all(db, `SELECT j.key AS name, sum(j.value) AS queries
    FROM snapshots s, json_each(s.domains) j WHERE s.router_id = ? AND s.at >= ? AND j.type = 'integer'
    GROUP BY j.key ORDER BY queries DESC, name LIMIT 50`, routerId, cutoff);
  return { days, windows: summary.windows, total: summary.total, dropped: summary.dropped, domains };
}

async function renderLogin(ctx, req, res, options, status = 200) {
  sendHtml(res, status, pages.pageLogin(options));
}

async function handleLoginPost(ctx, req, res) {
  const form = await formBody(req);
  const rawEmail = String(form.get('email') || '').trim();
  const email = rawEmail.toLowerCase();
  const next = safeNext(form.get('next'));
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return renderLogin(ctx, req, res, { next, seq: rawEmail, error: 'Enter a valid email address.' }, 400);
  }
  const ipOk = allow(ctx, `login-ip:${ipOf(req)}`, 20, HOUR);
  const emailOk = allow(ctx, `login-email:${email}`, 5, HOUR);
  if (!ipOk || !emailOk) {
    return renderLogin(ctx, req, res, { next, seq: rawEmail, error: 'Too many sign-in attempts. Try again later.' }, 429);
  }
  const db = ctx.db;
  const now = ctx.now();
  let user = get(db, 'SELECT * FROM users WHERE email = ?', email);
  if (user?.deleted) {
    return renderLogin(ctx, req, res, { next, seq: rawEmail, error: 'This account is scheduled for deletion.' }, 403);
  }
  if (!user) {
    try {
      run(db, 'INSERT INTO users (email, created) VALUES (?, ?)', email, now);
    } catch { /* another request created it */ }
    user = get(db, 'SELECT * FROM users WHERE email = ?', email);
  }
  if (!user) return renderLogin(ctx, req, res, { next, seq: rawEmail, error: 'Could not create the account. Try again later.' }, 503);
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
    return renderLogin(ctx, req, res, { next, seq: rawEmail, error: 'Could not send the sign-in email. Try again later.' }, 503);
  }
  return renderLogin(ctx, req, res, { next, seq: rawEmail, sent: true });
}

function handleVerify(ctx, req, res, url) {
  const db = ctx.db;
  const now = ctx.now();
  const token = url.searchParams.get('token') || '';
  if (!/^[0-9a-f]{64}(\.[A-Za-z0-9_-]+)?$/.test(token)) {
    return sendHtml(res, 400, pages.pageMessage({
      title: 'Sign-in link not valid',
      text: 'This sign-in link is invalid or has expired. Request a new one.',
    }));
  }
  const row = get(db, `SELECT t.*, u.deleted AS user_deleted FROM login_tokens t
    JOIN users u ON u.id = t.user_id WHERE t.hash = ?`, hashToken(token));
  if (row) run(db, 'DELETE FROM login_tokens WHERE hash = ?', hashToken(token));
  if (!row || row.expires <= now) {
    return sendHtml(res, 400, pages.pageMessage({
      title: 'Sign-in link expired',
      text: 'This sign-in link is invalid, used or expired. Request a new one.',
    }));
  }
  if (row.user_deleted) {
    return sendHtml(res, 403, pages.pageMessage({
      title: 'Account scheduled for deletion',
      text: 'This account is scheduled for deletion and cannot be signed in.',
    }));
  }
  let next = null;
  const suffix = token.split('.')[1];
  if (suffix) {
    try { next = safeNext(Buffer.from(suffix, 'base64url').toString('utf8')); } catch { next = null; }
  }
  const sid = newToken();
  run(db, 'INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)',
    hashToken(sid), row.user_id, now + 30 * DAY);
  res.setHeader('Set-Cookie', cookieHeader(sid, 30 * DAY));
  return redirect(res, next || '/routers');
}

async function handlePairPost(ctx, req, res, url) {
  const user = currentUser(ctx, req);
  const code = clampStr(url.searchParams.get('code') || '', 16)?.toUpperCase() || null;
  const formCode = clampStr(String((await formBody(req)).get('code') || ''), 16)?.toUpperCase() || null;
  const requested = code || formCode;
  if (!user) {
    const next = requested ? `/pair?code=${encodeURIComponent(requested)}` : '/pair';
    return redirect(res, `/login?next=${encodeURIComponent(next)}`);
  }
  if (!requested) return redirect(res, '/pair');
  // An approved guessed code would hand someone else's router to this account.
  if (!allow(ctx, `pair-approve:${user.id}`, 20, HOUR)) {
    return sendHtml(res, 429, pages.pagePair({ user, code: requested, error: 'Too many attempts. Try again in an hour.' }));
  }
  const db = ctx.db;
  const now = ctx.now();
  const result = tx(db, () => {
    const pairing = get(db, 'SELECT * FROM pairings WHERE code = ?', requested);
    if (!pairing || pairing.expires <= now) {
      return { invalid: 'This code is expired or not valid. Start pairing again on your router.' };
    }
    if (pairing.user_id) return { invalid: 'This code has already been approved.' };
    const limits = limitsFor(isPremium(ctx, user, now));
    const count = get(db, 'SELECT count(*) AS n FROM routers WHERE user_id = ?', user.id).n;
    const pending = get(db, 'SELECT count(*) AS n FROM pairings WHERE user_id = ? AND expires > ?', user.id, now).n;
    if (count + pending >= limits.routers) {
      return { error: `Your plan includes ${limits.routers} router${limits.routers === 1 ? '' : 's'}. Disconnect one or upgrade to add more.` };
    }
    run(db, 'UPDATE pairings SET user_id = ? WHERE code = ? AND user_id IS NULL', user.id, requested);
    return { ok: true };
  });
  if (result.error || result.invalid) {
    return sendHtml(res, 400, pages.pagePair({ user, code: requested, error: result.error, invalid: result.invalid }));
  }
  return redirect(res, '/routers?msg=paired');
}

function renderRouterDetail(ctx, res, user, router, options = {}, status = 200) {
  const db = ctx.db;
  const now = ctx.now();
  const sub = getSubscription(db, user.id);
  const premium = isPremium(ctx, user, now, sub);
  const rangeOptions = [
    { value: '24h', label: '24 hours', days: 1, allowed: true },
    { value: '7d', label: '7 days', days: 7, allowed: true },
    { value: '30d', label: '30 days', days: 30, allowed: premium },
    { value: '1y', label: '1 year', days: 365, allowed: premium },
  ];
  const requestedRange = String(options.range || '24h');
  const selected = rangeOptions.find(option => option.value === requestedRange && option.allowed) || rangeOptions[0];
  const charts = buildCharts(db, router.id, selected.value, selected.label, selected.days, now);
  const cutoffHour = Math.floor((now - selected.days * DAY) / HOUR) * HOUR;
  const devices = all(db, `SELECT dt.mac AS mac, d.name AS name,
      coalesce(sum(dt.rx_bytes), 0) AS rx, coalesce(sum(dt.tx_bytes), 0) AS tx
    FROM device_traffic dt LEFT JOIN devices d ON d.router_id = dt.router_id AND d.mac = dt.mac
    WHERE dt.router_id = ? AND dt.hour >= ?
    GROUP BY dt.mac ORDER BY (coalesce(sum(dt.rx_bytes), 0) + coalesce(sum(dt.tx_bytes), 0)) DESC, dt.mac LIMIT 10`,
  router.id, cutoffHour);
  const dns = dnsHistory(db, router.id, Math.min(selected.days, limitsFor(premium).historyDays), now);
  const backups = all(db, 'SELECT * FROM backups WHERE router_id = ? ORDER BY id DESC LIMIT 30', router.id);
  const actions = all(db, 'SELECT * FROM actions WHERE router_id = ? ORDER BY id DESC LIMIT 10', router.id);
  const storeRow = get(db, 'SELECT enabled, days, epoch FROM history_store WHERE router_id = ?', router.id);
  const stats = get(db, `SELECT count(*) AS count, coalesce(sum(size), 0) AS used, max(updated) AS updated
    FROM history_pieces WHERE router_id = ?`, router.id);
  const history = {
    enabled: storeRow ? storeRow.enabled === 1 : false,
    days: storeRow ? storeRow.days : HISTORY_DEFAULT_DAYS,
    epoch: storeRow ? storeRow.epoch : 0,
    count: stats.count, used: stats.used, updated: stats.updated, max: HISTORY_MAX_TOTAL,
  };
  const otherRouters = all(db, 'SELECT id, name FROM routers WHERE user_id = ? AND id != ? ORDER BY id', user.id, router.id);
  const notice = options.notice ?? null;
  const error = options.error ?? null;
  const html = pages.pageRouterDetail({
    user, router, now, premium, range: selected.value, rangeOptions, charts, devices, dns,
    backups, actions, history, otherRouters, error, notice,
  });
  sendHtml(res, status, html);
}

async function handleRouterPost(ctx, req, res, user, router, action) {
  const db = ctx.db;
  const now = ctx.now();
  if (action === 'actions') {
    if (!isPremium(ctx, user, now)) return redirect(res, `/routers/${router.id}?err=premium`);
    const form = await formBody(req);
    const type = String(form.get('type') || '');
    const input = {};
    if (type === 'adguard_pause') {
      const minutes = String(form.get('minutes') || '');
      input.minutes = /^\d+$/.test(minutes) ? Number(minutes) : NaN;
      const client = form.get('client');
      if (client) input.client = String(client);
    } else if (type === 'block_device' || type === 'unblock_device') {
      input.mac = String(form.get('mac') || '');
    }
    const valid = validateAction(type, input);
    if (!valid) return redirect(res, `/routers/${router.id}?err=bad_action`);
    run(db, `INSERT INTO actions (router_id, type, args, created, expires, status)
      VALUES (?, ?, ?, ?, ?, 'pending')`, router.id, valid.type, JSON.stringify(valid.args), now, now + 10 * 60);
    return redirect(res, `/routers/${router.id}?msg=action`);
  }
  if (action === 'rename') {
    const form = await formBody(req);
    const name = clampStr(String(form.get('name') || ''), 64);
    if (!name) return redirect(res, `/routers/${router.id}?err=bad_name`);
    run(db, 'UPDATE routers SET name = ? WHERE id = ? AND user_id = ?', name, router.id, user.id);
    return redirect(res, `/routers/${router.id}?msg=renamed`);
  }
  if (action === 'delete') {
    deleteRouter(ctx, router.id);
    return redirect(res, '/routers?msg=disconnected');
  }
  if (action === 'history/delete') {
    deleteHistoryPieces(ctx, router.id);
    return redirect(res, `/routers/${router.id}?msg=history_deleted`);
  }
  if (action === 'history/move') {
    const form = await formBody(req);
    const targetId = Number(form.get('target'));
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === router.id) {
      return redirect(res, `/routers/${router.id}?err=bad_history_target`);
    }
    const target = getRouter(db, user, targetId);
    if (!target) return sendHtml(res, 404, pages.pageNotFound(user));
    const result = moveHistory(ctx, user.id, router.id, target.id);
    if (!result.ok) return redirect(res, `/routers/${target.id}?err=history_target_used`);
    return redirect(res, `/routers/${target.id}?msg=history_moved`);
  }
  return redirect(res, '/routers');
}

function renderAlerts(ctx, res, user, options = {}, status = 200) {
  const db = ctx.db;
  const now = ctx.now();
  const premium = isPremium(ctx, user, now);
  const channels = all(db, 'SELECT * FROM alert_channels WHERE user_id = ? ORDER BY id', user.id);
  const telegramConnected = channels.some(channel => channel.kind === 'telegram' && channel.verified === 1);
  const pending = channels.find(channel => channel.kind === 'telegram' && channel.verified === 0);
  const canTelegram = Boolean(ctx.telegramBotUsername);
  const telegramLink = pending && canTelegram
    ? `https://t.me/${ctx.telegramBotUsername}?start=${pending.target}`
    : null;
  const discordConnected = channels.some(channel => channel.kind === 'discord' && channel.verified === 1);
  const rules = {};
  for (const kind of RULE_KINDS) rules[kind] = ruleEnabled(db, user.id, kind);
  sendHtml(res, status, pages.pageAlerts({
    user, premium, telegramLink, telegramConnected, discordConnected, canTelegram, rules,
    notice: options.notice ?? null,
    error: options.error ?? null,
  }));
}

async function handleAlertsPost(ctx, req, res, user, path) {
  const db = ctx.db;
  if (path === '/alerts/telegram') {
    const hasVerified = get(db, "SELECT id FROM alert_channels WHERE user_id = ? AND kind = 'telegram' AND verified = 1", user.id);
    if (!hasVerified) {
      run(db, "DELETE FROM alert_channels WHERE user_id = ? AND kind = 'telegram' AND verified = 0", user.id);
      run(db, "INSERT INTO alert_channels (user_id, kind, target, verified) VALUES (?, 'telegram', ?, 0)",
        user.id, newToken());
    }
    return redirect(res, '/alerts?msg=telegram');
  }
  if (path === '/alerts/discord') {
    if (!allow(ctx, `discord:${user.id}`, 10, HOUR)) return redirect(res, '/alerts?err=discord_limit');
    const form = await formBody(req);
    const raw = clampStr(String(form.get('url') || ''), 300);
    let valid = false;
    if (raw) {
      try {
        const parsed = new URL(raw);
        const host = parsed.hostname.toLowerCase();
        valid = parsed.protocol === 'https:' &&
          (host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com') || host.endsWith('.discordapp.com')) &&
          parsed.pathname.startsWith('/api/webhooks/');
      } catch { valid = false; }
    }
    if (!valid) return redirect(res, '/alerts?err=bad_discord');
    try {
      await ctx.discord.send(raw, 'EasyWRT Cloud test message. Alerts will be sent here.');
    } catch {
      return redirect(res, '/alerts?err=discord_failed');
    }
    run(db, "DELETE FROM alert_channels WHERE user_id = ? AND kind = 'discord'", user.id);
    run(db, "INSERT INTO alert_channels (user_id, kind, target, verified) VALUES (?, 'discord', ?, 1)", user.id, raw);
    return redirect(res, '/alerts?msg=discord');
  }
  if (path === '/alerts/channel/delete') {
    const form = await formBody(req);
    const kind = String(form.get('kind') || '');
    if (kind === 'telegram' || kind === 'discord') {
      run(db, 'DELETE FROM alert_channels WHERE user_id = ? AND kind = ?', user.id, kind);
    }
    return redirect(res, '/alerts?msg=removed');
  }
  if (path === '/alerts/rules') {
    const form = await formBody(req);
    tx(db, () => {
      for (const kind of RULE_KINDS) {
        const enabled = form.get(kind) ? 1 : 0;
        run(db, `INSERT INTO alert_rules (user_id, kind, enabled) VALUES (?, ?, ?)
          ON CONFLICT(user_id, kind) DO UPDATE SET enabled = excluded.enabled`, user.id, kind, enabled);
      }
    });
    return redirect(res, '/alerts?msg=rules');
  }
  return redirect(res, '/alerts');
}

async function renderBilling(ctx, res, user, options = {}, status = 200) {
  const now = ctx.now();
  const state = billingState(ctx, user, now);
  const products = ctx.products || {};
  const configured = Boolean(products.monthly || products.yearly || products.lifetime);
  let portalUrl = null;
  if (state.sub?.dodo_customer && typeof ctx.dodo?.portal === 'function') {
    try { portalUrl = await ctx.dodo.portal(state.sub.dodo_customer); } catch { portalUrl = null; }
  }
  const paidNotice = options.paid ? 'Thanks. Your plan updates as soon as Dodo confirms the payment.' : null;
  sendHtml(res, status, pages.pageBilling({
    user, state, products, configured, portalUrl,
    lifetimeLeft: Math.max(0, LIFETIME_CAP - lifetimeSold(ctx.db)),
    notice: options.notice ?? paidNotice,
    error: options.error ?? null,
  }));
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
    user: { id: user.id, email: user.email, created: user.created, trial_end: user.trial_end },
    subscription: sub,
    routers: routers.map(({ token_hash: _tokenHash, ...rest }) => rest),
    devices: rowsFor(`SELECT * FROM devices WHERE router_id IN (${placeholders}) ORDER BY router_id, mac`),
    device_traffic: rowsFor(`SELECT * FROM device_traffic WHERE router_id IN (${placeholders}) ORDER BY router_id, mac, hour`),
    samples_hourly: rowsFor(`SELECT * FROM samples_hourly WHERE router_id IN (${placeholders}) ORDER BY router_id, hour`),
    samples: rowsFor(`SELECT * FROM samples WHERE router_id IN (${placeholders}) ORDER BY router_id, at`),
    snapshots,
    backups: rowsFor(`SELECT * FROM backups WHERE router_id IN (${placeholders}) ORDER BY router_id, id`),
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

export async function handleWeb(ctx, req, res, url) {
  const path = url.pathname;
  const method = req.method;
  const db = ctx.db;
  const now = ctx.now();

  if (method === 'GET' && path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('ok');
  }
  if (method === 'GET' && path.startsWith('/public/')) {
    const rel = path.slice('/public/'.length);
    if (/^(?:[\w.-]+\/)*[\w.-]+\.(?:css|js|svg|png|woff2|txt)$/.test(rel) && !rel.includes('..')) {
      const types = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml',
        png: 'image/png', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
      try {
        const body = readFileSync(new URL(`./public/${rel}`, import.meta.url));
        res.writeHead(200, {
          'Content-Type': types[rel.split('.').pop()],
          'Content-Length': body.length,
          'Cache-Control': 'public, max-age=3600',
        });
        return res.end(body);
      } catch { /* missing file, fall through to not found */ }
    }
  }
  if (method === 'GET' && path === '/privacy') return sendHtml(res, 200, pages.pagePrivacy(currentUser(ctx, req)));
  if (method === 'GET' && path === '/terms') return sendHtml(res, 200, pages.pageTerms(currentUser(ctx, req)));

  if (method === 'POST' && !originOk(ctx, req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(ORIGIN_ERROR);
  }

  if (method === 'GET' && path === '/') {
    const user = currentUser(ctx, req);
    if (user) return redirect(res, '/routers');
    return sendHtml(res, 200, pages.pageHome({
      user: null, plans: PLANS, free: limitsFor(false), premium: limitsFor(true), lifetimeCap: LIFETIME_CAP,
    }));
  }

  if (path === '/login') {
    const user = currentUser(ctx, req);
    if (method === 'GET') {
      if (user) return redirect(res, '/routers');
      const notice = url.searchParams.get('msg') === 'account_deleted'
        ? 'Your account is scheduled for deletion and you have been signed out.' : null;
      return renderLogin(ctx, req, res, { next: safeNext(url.searchParams.get('next')), notice });
    }
    if (method === 'POST') return handleLoginPost(ctx, req, res);
  }

  if (method === 'GET' && path === '/login/verify') return handleVerify(ctx, req, res, url);

  if (method === 'POST' && path === '/logout') {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid && /^[0-9a-f]{64}$/.test(sid)) run(db, 'DELETE FROM sessions WHERE hash = ?', hashToken(sid));
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    return redirect(res, '/login');
  }

  if (path === '/pair') {
    const user = currentUser(ctx, req);
    if (method === 'POST') return handlePairPost(ctx, req, res, url);
    if (method === 'GET') {
      const code = clampStr(url.searchParams.get('code') || '', 16)?.toUpperCase() || null;
      const next = code ? `/pair?code=${encodeURIComponent(code)}` : '/pair';
      let invalid = null;
      if (code) {
        const pairing = get(db, 'SELECT * FROM pairings WHERE code = ?', code);
        if (!pairing || pairing.expires <= now) {
          invalid = 'This code is expired or not valid. Start pairing again on your router.';
        } else if (pairing.user_id) {
          invalid = 'This code has already been approved.';
        }
      }
      if (!user) return renderLogin(ctx, req, res, { next, pairCode: code, error: invalid });
      return sendHtml(res, 200, pages.pagePair({ user, code, next, invalid }));
    }
  }

  const pageUser = currentUser(ctx, req);

  if (method === 'GET' && path === '/routers') {
    if (!pageUser) return redirect(res, '/login?next=/routers');
    const routerRows = all(db, 'SELECT * FROM routers WHERE user_id = ? ORDER BY id', pageUser.id);
    const sub = getSubscription(db, pageUser.id);
    const routers = routerRows.map(router => ({ ...router, spark: buildSpark(db, router.id, now) }));
    return sendHtml(res, 200, pages.pageRouters({
      user: pageUser, routers, now, limits: limitsFor(isPremium(ctx, pageUser, now, sub)),
      notice: MSG[url.searchParams.get('msg')] || null,
    }));
  }

  const detailMatch = /^\/routers\/(\d+)$/.exec(path);
  if (detailMatch) {
    if (!pageUser) return redirect(res, '/login?next=/routers');
    const router = getRouter(db, pageUser, Number(detailMatch[1]));
    if (!router) return sendHtml(res, 404, pages.pageNotFound(pageUser));
    if (method === 'GET') {
      return renderRouterDetail(ctx, res, pageUser, router, {
        range: url.searchParams.get('range'),
        notice: MSG[url.searchParams.get('msg')] || null,
        error: ERR[url.searchParams.get('err')] || null,
      });
    }
  }

  const routerPostMatch = /^\/routers\/(\d+)\/(actions|rename|delete|history\/move|history\/delete)$/.exec(path);
  if (method === 'POST' && routerPostMatch) {
    if (!pageUser) return redirect(res, '/login?next=/routers');
    const router = getRouter(db, pageUser, Number(routerPostMatch[1]));
    if (!router) return sendHtml(res, 404, pages.pageNotFound(pageUser));
    return handleRouterPost(ctx, req, res, pageUser, router, routerPostMatch[2]);
  }

  if (path === '/alerts') {
    if (!pageUser) return redirect(res, '/login?next=/alerts');
    if (method === 'GET') {
      return renderAlerts(ctx, res, pageUser, {
        notice: MSG[url.searchParams.get('msg')] || null,
        error: ERR[url.searchParams.get('err')] || null,
      });
    }
    if (method === 'POST') return handleAlertsPost(ctx, req, res, pageUser, path);
  }
  if (method === 'POST' && path.startsWith('/alerts/')) {
    if (!pageUser) return redirect(res, '/login?next=/alerts');
    return handleAlertsPost(ctx, req, res, pageUser, path);
  }

  if (path === '/billing') {
    if (!pageUser) return redirect(res, '/login?next=/billing');
    if (method === 'GET') {
      return renderBilling(ctx, res, pageUser, {
        notice: MSG[url.searchParams.get('msg')] || null,
        error: ERR[url.searchParams.get('err')] || null,
        paid: Boolean(url.searchParams.get('paid')),
      });
    }
    if (method === 'POST') {
      const sub = getSubscription(db, pageUser.id);
      if (sub?.plan === 'lifetime' && sub.status === 'active') {
        return renderBilling(ctx, res, pageUser, { error: 'You have lifetime access. No further payments.' }, 409);
      }
      const form = await formBody(req);
      try {
        const target = await createCheckoutUrl(ctx, pageUser, String(form.get('plan') || ''));
        return redirect(res, target);
      } catch (err) {
        const message = err?.status === 409
          ? 'Lifetime is sold out.'
          : err?.status === 400 ? 'Choose a plan.' : 'Could not start checkout. Try again later.';
        return renderBilling(ctx, res, pageUser, { error: message }, err?.status === 409 ? 409 : 503);
      }
    }
  }

  if (path === '/account') {
    if (!pageUser) return redirect(res, '/login?next=/account');
    if (method === 'GET') {
      return sendHtml(res, 200, pages.pageAccount({ user: pageUser, notice: MSG[url.searchParams.get('msg')] || null }));
    }
  }

  if (method === 'GET' && path === '/account/export') {
    if (!pageUser) return redirect(res, '/login?next=/account');
    const body = JSON.stringify(exportData(ctx, pageUser, now), null, 1);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="easywrt-cloud-export.json"',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    return res.end(body);
  }

  if (method === 'POST' && path === '/account/delete') {
    if (!pageUser) return redirect(res, '/login');
    const routerIds = all(db, 'SELECT id FROM routers WHERE user_id = ?', pageUser.id).map(row => row.id);
    tx(db, () => {
      run(db, 'UPDATE users SET deleted = ? WHERE id = ?', now, pageUser.id);
      run(db, 'DELETE FROM sessions WHERE user_id = ?', pageUser.id);
      run(db, 'DELETE FROM login_tokens WHERE user_id = ?', pageUser.id);
    });
    for (const routerId of routerIds) deleteHistoryPieces(ctx, routerId);
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    return redirect(res, '/login?msg=account_deleted');
  }

  return sendHtml(res, 404, pages.pageNotFound(pageUser || null));
}
