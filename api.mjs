import { randomInt, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, get, run, tx, deleteBackupFile, disableHistoryStoreTx } from './db.mjs';
import {
  HISTORY_DAYS, HISTORY_DEFAULT_DAYS, HISTORY_KINDS, HISTORY_MAX_PIECE, HISTORY_MAX_TOTAL,
  historyDayAt, validHistoryDay,
} from './history.mjs';
import { getSubscription, isPremium, keepsPremiumData, limitsFor } from './billing.mjs';
import { queueAlert, checkSustained } from './alerts.mjs';
import {
  DAY, HOUR, allow, clampInt, clampNum, clampStr, fmtDate, hashToken, httpError,
  ipOf, newToken, readBody,
} from './util.mjs';

const MAX_PAIR = 4 * 1024;
const MAX_CHECKIN = 64 * 1024;
const MAX_SNAPSHOT = 600000;
const MAX_BACKUP = 2 * 1024 * 1024;
const TOTALS_MARKER = '{"scope":"totals"}';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function sendJson(res, status, data) {
  if (res.headersSent) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function fail(res, status) {
  return sendJson(res, status, { ok: false });
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

function routerAuth(ctx, req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([0-9a-f]{64})$/.exec(header);
  if (!match) return null;
  return get(ctx.db, `SELECT r.* FROM routers r JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = ? AND u.deleted IS NULL`, hashToken(match[1])) || null;
}

function makeCode(db, now, model) {
  for (let attempt = 0; attempt < 30; attempt++) {
    let code = '';
    for (let i = 0; i < 8; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    const formatted = `${code.slice(0, 4)}-${code.slice(4)}`;
    const poll = newToken();
    try {
      run(db, 'INSERT INTO pairings (code, poll_hash, model, expires) VALUES (?, ?, ?, ?)',
        formatted, hashToken(poll), model, now + 10 * 60);
      return { code: formatted, poll };
    } catch { /* duplicate code, try again */ }
  }
  throw httpError(503);
}

async function pairStart(ctx, req, res) {
  if (!allow(ctx, `pair:${ipOf(req)}`, 10, HOUR)) return fail(res, 429);
  const data = parseJson(await readBody(req, MAX_PAIR));
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(res, 400);
  const model = clampStr(data.model, 64);
  const now = ctx.now();
  const { code, poll } = makeCode(ctx.db, now, model);
  return sendJson(res, 200, {
    code, poll, url: `${ctx.baseUrl}/pair?code=${code}`, expires: 600,
  });
}

async function pairPoll(ctx, req, res) {
  const data = parseJson(await readBody(req, MAX_PAIR));
  const poll = data?.poll;
  if (typeof poll !== 'string' || !/^[0-9a-f]{64}$/.test(poll)) return fail(res, 400);
  const db = ctx.db;
  const now = ctx.now();
  const pairing = get(db, 'SELECT * FROM pairings WHERE poll_hash = ?', hashToken(poll));
  if (!pairing || pairing.expires <= now) {
    if (pairing) run(db, 'DELETE FROM pairings WHERE code = ?', pairing.code);
    return sendJson(res, 404, { status: 'expired' });
  }
  if (!pairing.user_id) return sendJson(res, 200, { status: 'pending' });

  const user = get(db, 'SELECT * FROM users WHERE id = ?', pairing.user_id);
  if (!user || user.deleted) {
    run(db, 'DELETE FROM pairings WHERE code = ?', pairing.code);
    return fail(res, 403);
  }
  const result = tx(db, () => {
    const limits = limitsFor(isPremium(ctx, user, now));
    const routers = get(db, 'SELECT count(*) AS n FROM routers WHERE user_id = ?', user.id).n;
    const pending = get(db, 'SELECT count(*) AS n FROM pairings WHERE user_id = ? AND expires > ? AND code != ?',
      user.id, now, pairing.code).n;
    if (routers + pending >= limits.routers) {
      run(db, 'DELETE FROM pairings WHERE code = ?', pairing.code);
      return { error: true };
    }
    // The poll secret becomes the router token; only its SHA-256 (poll_hash) is stored.
    const info = run(db, 'INSERT INTO routers (user_id, token_hash, name, model, version, created) VALUES (?, ?, ?, ?, NULL, ?)',
      user.id, pairing.poll_hash, pairing.name, pairing.model, now);
    if (!user.trial_end && !user.tester) run(db, 'UPDATE users SET trial_end = ? WHERE id = ?', now + 14 * DAY, user.id);
    run(db, 'DELETE FROM pairings WHERE code = ?', pairing.code);
    return { status: 'ok', token: poll, router_id: Number(info.lastInsertRowid) };
  });
  if (result.error) return fail(res, 403);
  return sendJson(res, 200, result);
}

async function status(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  try {
    get(ctx.db, 'SELECT router_id FROM snapshots LIMIT 1');
  } catch {
    return fail(res, 503);
  }
  return sendJson(res, 200, { ok: true });
}

async function putSnapshots(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const raw = await readBody(req, MAX_SNAPSHOT);
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return fail(res, 400);
  }
  const now = ctx.now();
  const { id, since, at, domains, dropped, scope = 'domains' } = data ?? {};
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
      !Number.isSafeInteger(since) || !Number.isSafeInteger(at) || since < 0 || since > at ||
      at < now - 30 * DAY || at > now + 300 ||
      !Number.isSafeInteger(dropped) || dropped < 0 ||
      !domains || typeof domains !== 'object' || Array.isArray(domains) ||
      Object.keys(domains).length > 2000) return fail(res, 400);

  const totalsOnly = scope === 'totals';
  if (totalsOnly) {
    if (Object.keys(domains).length || Object.keys(data).length !== 7 ||
        !Number.isSafeInteger(data.total) || data.total < 0) return fail(res, 400);
  } else if (scope !== 'domains' || Object.keys(data).length !== ('scope' in data ? 6 : 5)) {
    return fail(res, 400);
  }

  let total = totalsOnly ? data.total : 0;
  for (const [name, count] of Object.entries(domains)) {
    if (!hostValid(name) || !Number.isSafeInteger(count) || count <= 0) return fail(res, 400);
    total += count;
  }
  if (!Number.isSafeInteger(total)) return fail(res, 400);
  if (router.paused === 1) return sendJson(res, 200, { ok: true });
  run(ctx.db, `INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(router_id, id) DO UPDATE SET since = excluded.since, at = excluded.at,
      domains = excluded.domains, total = excluded.total, dropped = excluded.dropped
    WHERE excluded.at > snapshots.at`,
  router.id, id.toLowerCase(), since, at, totalsOnly ? TOTALS_MARKER : JSON.stringify(domains), total, dropped);
  return sendJson(res, 200, { ok: true });
}

function hostValid(host) {
  return host.length <= 253 && /^[a-z0-9.-]+$/.test(host) && /\.[a-z][^.]*$/.test(host) &&
    host.split('.').every(s => s.length && s.length <= 63 && !s.startsWith('-') && !s.endsWith('-'));
}

async function history(ctx, req, res, router, url) {
  if (!router) return fail(res, 401);
  const value = url.searchParams.get('days') ?? '7';
  if (!['1', '7', '30', '90', '365'].includes(value)) return fail(res, 400);
  const days = Number(value);
  const cutoff = ctx.now() - days * DAY;
  const summary = get(ctx.db, `SELECT count(*) AS windows, coalesce(sum(total), 0) AS total,
    coalesce(sum(dropped), 0) AS dropped FROM snapshots WHERE router_id = ? AND at >= ?`, router.id, cutoff);
  const hosts = all(ctx.db, `SELECT j.key AS name, sum(j.value) AS queries
    FROM snapshots s, json_each(s.domains) j WHERE s.router_id = ? AND s.at >= ? AND j.type = 'integer'
    GROUP BY j.key ORDER BY queries DESC, name LIMIT 50`, router.id, cutoff);
  return sendJson(res, 200, {
    days, windows: summary.windows, total: summary.total, dropped: summary.dropped, domains: hosts,
  });
}

// Same contract as the Cloudflare Worker in the EasyWRT repository.
const PERIOD = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

async function putUsage(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const data = parseJson(await readBody(req, 1000));
  const { period, segment, at, rx, tx } = data ?? {};
  const now = ctx.now();
  if (Object.keys(data ?? {}).length !== 5 || typeof period !== 'string' || !PERIOD.test(period) ||
      typeof segment !== 'string' || !UUID.test(segment) || !Number.isSafeInteger(at) ||
      at < now - 40 * DAY || at > now + 300 ||
      !Number.isSafeInteger(rx) || rx < 0 || !Number.isSafeInteger(tx) || tx < 0) return fail(res, 400);
  if (router.paused === 1) return sendJson(res, 200, { ok: true });
  run(ctx.db, `INSERT INTO usage (router_id, period, segment, at, rx, tx) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(router_id, period, segment) DO UPDATE SET at = excluded.at, rx = excluded.rx, tx = excluded.tx
    WHERE excluded.at > usage.at`, router.id, period, segment.toLowerCase(), at, rx, tx);
  return sendJson(res, 200, { ok: true });
}

async function getUsage(ctx, req, res, router, url) {
  if (!router) return fail(res, 401);
  const period = url.searchParams.get('period') ?? '';
  const exclude = url.searchParams.get('exclude') ?? '';
  if (!PERIOD.test(period) || (exclude && !UUID.test(exclude))) return fail(res, 400);
  const row = get(ctx.db, `SELECT count(*) AS segments, coalesce(sum(rx), 0) AS rx, coalesce(sum(tx), 0) AS tx
    FROM usage WHERE router_id = ? AND period = ? AND segment != ?`, router.id, period, exclude.toLowerCase());
  return sendJson(res, 200, { period, ...row });
}

function clampDevice(d) {
  if (!d || typeof d !== 'object') return null;
  if (typeof d.mac !== 'string' || !/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(d.mac)) return null;
  return {
    mac: d.mac.toLowerCase(),
    name: clampStr(d.name, 64),
    rx: clampInt(d.rx, 0, 1e12) ?? 0,
    tx: clampInt(d.tx, 0, 1e12) ?? 0,
  };
}

function clampResult(r) {
  if (!r || typeof r !== 'object') return null;
  const id = clampInt(r.id, 1, Number.MAX_SAFE_INTEGER);
  if (!id) return null;
  return { id, ok: r.ok === true, detail: clampStr(r.detail, 200) || '' };
}

function safeArgs(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

async function checkin(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const db = ctx.db;
  const now = ctx.now();
  if (router.last_seen && now - router.last_seen < 30) return fail(res, 429);
  const raw = await readBody(req, MAX_CHECKIN);
  const data = parseJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(res, 400);

  const sample = {
    cpu: clampNum(data.cpu, 0, 100),
    mem: clampNum(data.mem, 0, 100),
    temp: clampNum(data.temp, -40, 150),
    rx_bps: clampInt(data.rx_bps, 0, 1e12),
    tx_bps: clampInt(data.tx_bps, 0, 1e12),
    clients: clampInt(data.clients, 0, 100000),
    latency_ms: clampNum(data.latency_ms, 0, 60000),
    loss: clampNum(data.loss, 0, 100),
    wan_up: null,
  };
  const version = clampStr(data.version, 64);
  const wan = data.wan && typeof data.wan === 'object' && !Array.isArray(data.wan) ? data.wan : null;
  if (wan && typeof wan.up === 'boolean') sample.wan_up = wan.up ? 1 : 0;

  let outage = null;
  if (wan && Array.isArray(wan.last_outage) && wan.last_outage.length === 2) {
    const [start, end] = wan.last_outage;
    if (typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) &&
        Number.isFinite(end) && start >= 0 && end >= start && end <= now + 300) {
      const s = Math.floor(start);
      const e = Math.floor(end);
      if (e - s >= 120) outage = `Internet was down for ${Math.round((e - s) / 60)} minutes (ended ${fmtDate(e)}).`;
    }
  }

  // Paused reporting: the router still checks in and collects actions, but its readings are dropped.
  const paused = router.paused === 1;
  if (paused) outage = null;
  const devices = Array.isArray(data.devices) && !paused
    ? data.devices.slice(0, 20).map(clampDevice).filter(Boolean)
    : [];
  const results = Array.isArray(data.results)
    ? data.results.slice(0, 20).map(clampResult).filter(Boolean)
    : [];

  const reply = tx(db, () => {
    if (!paused) run(db, `INSERT OR REPLACE INTO samples
        (router_id, at, cpu, mem, temp, rx_bps, tx_bps, clients, latency_ms, loss, wan_up)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    router.id, now, sample.cpu, sample.mem, sample.temp, sample.rx_bps, sample.tx_bps,
    sample.clients, sample.latency_ms, sample.loss, sample.wan_up);

    if (devices.length) {
      const hour = Math.floor(now / HOUR) * HOUR;
      const known = get(db, 'SELECT count(*) AS n FROM devices WHERE router_id = ?', router.id).n;
      for (const device of devices) {
        const prev = get(db, 'SELECT mac FROM devices WHERE router_id = ? AND mac = ?', router.id, device.mac);
        if (prev) {
          run(db, 'UPDATE devices SET last_seen = ?, name = coalesce(?, name) WHERE router_id = ? AND mac = ?',
            now, device.name, router.id, device.mac);
        } else {
          // The first report from a router is the baseline, not a wave of new devices.
          if (known > 0) queueAlert(ctx, router, 'new_device', `${device.name || 'Unknown device'} (${device.mac})`, now);
          run(db, 'INSERT INTO devices (router_id, mac, name, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)',
            router.id, device.mac, device.name, now, now);
        }
        run(db, `INSERT INTO device_traffic (router_id, mac, hour, rx_bytes, tx_bytes)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(router_id, mac, hour) DO UPDATE SET
              rx_bytes = coalesce(rx_bytes, 0) + excluded.rx_bytes,
              tx_bytes = coalesce(tx_bytes, 0) + excluded.tx_bytes`,
        router.id, device.mac, hour, device.rx, device.tx);
      }
    }

    for (const result of results) {
      run(db, `UPDATE actions SET status = ?, result = ? WHERE id = ? AND router_id = ?
        AND status IN ('pending', 'sent')`,
      result.ok ? 'done' : 'failed', result.detail || null, result.id, router.id);
    }

    const wasAlerted = router.offline_alerted === 1;
    run(db, 'UPDATE routers SET last_seen = ?, offline_alerted = 0, version = coalesce(?, version), uptime = ? WHERE id = ?',
      now, version, clampInt(data.uptime, 0, 1e10), router.id);
    run(db, "UPDATE alert_events SET resolved = ? WHERE router_id = ? AND kind = 'offline' AND resolved IS NULL", now, router.id);
    const updated = { ...router, last_seen: now, offline_alerted: 0, version: version ?? router.version };
    if (wasAlerted) queueAlert(ctx, updated, 'recovery', 'Router is checking in again.', now);
    if (outage) queueAlert(ctx, updated, 'wan_down', outage, now);
    if (!paused) checkSustained(ctx, updated, sample, now);

    const pending = all(db, `SELECT id, type, args FROM actions
      WHERE router_id = ? AND status = 'pending' AND expires > ? ORDER BY id LIMIT 10`, router.id, now);
    for (const action of pending) run(db, "UPDATE actions SET status = 'sent' WHERE id = ?", action.id);
    const user = get(db, 'SELECT * FROM users WHERE id = ?', router.user_id);
    return {
      next: 60,
      plan: isPremium(ctx, user, now) ? 'premium' : 'free',
      actions: pending.map(action => ({ id: action.id, type: action.type, args: safeArgs(action.args) })),
    };
  });
  return sendJson(res, 200, reply);
}

function trimBackups(ctx, router, premium) {
  const limit = limitsFor(premium).backups;
  const rows = all(ctx.db, 'SELECT id FROM backups WHERE router_id = ? ORDER BY id DESC', router.id);
  for (const row of rows.slice(limit)) {
    deleteBackupFile(ctx, router.id, row.id);
    run(ctx.db, 'DELETE FROM backups WHERE id = ?', row.id);
  }
}

async function putBackup(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/octet-stream') return fail(res, 415);
  const raw = await readBody(req, MAX_BACKUP);
  if (!raw.length) return fail(res, 400);
  const db = ctx.db;
  const now = ctx.now();
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const info = run(db, 'INSERT INTO backups (router_id, at, size, sha256) VALUES (?, ?, ?, ?)',
    router.id, now, raw.length, sha256);
  const id = Number(info.lastInsertRowid);
  const dir = join(ctx.dataDir, 'backups', String(router.id));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.ewb`), raw);
  } catch (err) {
    run(db, 'DELETE FROM backups WHERE id = ?', id);
    throw err;
  }
  const user = get(db, 'SELECT * FROM users WHERE id = ?', router.user_id);
  trimBackups(ctx, router, keepsPremiumData(ctx, user, now));
  run(db, "UPDATE alert_events SET resolved = ? WHERE router_id = ? AND kind = 'backup_missing' AND resolved IS NULL", now, router.id);
  return sendJson(res, 200, { id });
}

async function listBackups(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const rows = all(ctx.db, 'SELECT id, at, size FROM backups WHERE router_id = ? ORDER BY id DESC', router.id);
  return sendJson(res, 200, rows.map(row => ({ id: row.id, at: row.at, size: row.size })));
}

async function downloadBackup(ctx, req, res, router, backupId) {
  if (!router) return fail(res, 401);
  const row = get(ctx.db, 'SELECT * FROM backups WHERE id = ? AND router_id = ?', backupId, router.id);
  if (!row) return fail(res, 404);
  let file;
  try {
    file = readFileSync(join(ctx.dataDir, 'backups', String(router.id), `${row.id}.ewb`));
  } catch {
    return fail(res, 404);
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': file.length,
    'Content-Disposition': `attachment; filename="backup-${row.id}.ewb"`,
    'Cache-Control': 'no-store',
  });
  res.end(file);
}


function historyMeta(db, routerId) {
  const row = get(db, 'SELECT enabled, days, epoch FROM history_store WHERE router_id = ?', routerId);
  return row ? { enabled: row.enabled === 1, days: row.days, epoch: row.epoch }
    : { enabled: false, days: HISTORY_DEFAULT_DAYS, epoch: 0 };
}

function saveHistoryMeta(db, routerId, meta) {
  run(db, `INSERT INTO history_store (router_id, enabled, days, epoch) VALUES (?, ?, ?, ?)
    ON CONFLICT(router_id) DO UPDATE SET enabled = excluded.enabled, days = excluded.days,
      epoch = excluded.epoch`, routerId, meta.enabled ? 1 : 0, meta.days, meta.epoch);
}

function historyKeepDays(ctx, user, chosenDays, now) {
  const keep = keepsPremiumData(ctx, user, now, getSubscription(ctx.db, user.id))
    ? limitsFor(true) : limitsFor(false);
  return Math.min(chosenDays, keep.historyDays);
}

async function listHistoryStore(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const meta = historyMeta(ctx.db, router.id);
  const pieces = all(ctx.db, `SELECT kind, day, size, sha256, updated, epoch
    FROM history_pieces WHERE router_id = ? ORDER BY day, kind`, router.id);
  const used = pieces.reduce((sum, piece) => sum + piece.size, 0);
  const user = get(ctx.db, 'SELECT * FROM users WHERE id = ?', router.user_id);
  const keepDays = historyKeepDays(ctx, user, meta.days, ctx.now());
  return sendJson(res, 200, {
    enabled: meta.enabled, epoch: meta.epoch, days: meta.days, keepDays,
    used, max: HISTORY_MAX_TOTAL, pieces,
  });
}

async function putHistoryPiece(ctx, req, res, router, kind, day) {
  if (!router) return fail(res, 401);
  const epochHeader = typeof req.headers['x-history-epoch'] === 'string'
    ? req.headers['x-history-epoch'].trim() : '';
  const daysHeader = typeof req.headers['x-history-days'] === 'string'
    ? req.headers['x-history-days'].trim() : '';
  if (!/^\d+$/.test(epochHeader)) return fail(res, 400);
  const epoch = Number(epochHeader);
  if (!Number.isSafeInteger(epoch)) return fail(res, 400);
  if (!HISTORY_DAYS.some(value => String(value) === daysHeader)) return fail(res, 400);
  const days = Number(daysHeader);

  const raw = await readBody(req, HISTORY_MAX_PIECE);
  if (!raw.length) return fail(res, 400);
  // Read the clock after the body: a slow upload can outlast the day or the plan.
  const now = ctx.now();
  if (day > historyDayAt(now + 2 * DAY)) return fail(res, 400);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const result = tx(ctx.db, () => {
    const alive = get(ctx.db, `SELECT r.id FROM routers r JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND u.deleted IS NULL`, router.id);
    if (!alive) return { status: 401, body: { ok: false } };
    const meta = historyMeta(ctx.db, router.id);
    if (!meta.enabled) return { status: 409, body: { ok: false } };
    if (epoch < meta.epoch) return { status: 409, body: { ok: false, epoch: meta.epoch } };
    const user = get(ctx.db, 'SELECT * FROM users WHERE id = ?', router.user_id);
    const keepDays = historyKeepDays(ctx, user, days, now);
    if (day < historyDayAt(now - (keepDays + 2) * DAY)) {
      return { status: 409, body: { ok: false, code: 'history_day_expired', keepDays } };
    }
    const existing = get(ctx.db, `SELECT sha256, epoch FROM history_pieces
      WHERE router_id = ? AND kind = ? AND day = ?`, router.id, kind, day);
    if (existing && existing.sha256 === sha256) {
      if (epoch > existing.epoch) {
        run(ctx.db, `UPDATE history_pieces SET epoch = ?
          WHERE router_id = ? AND kind = ? AND day = ?`, epoch, router.id, kind, day);
      }
      saveHistoryMeta(ctx.db, router.id, {
        enabled: meta.enabled, days, epoch: Math.max(meta.epoch, epoch),
      });
      return { status: 200, body: { ok: true, size: raw.length, sha256 } };
    }
    const used = get(ctx.db, `SELECT coalesce(sum(size), 0) AS n FROM history_pieces
      WHERE router_id = ? AND NOT (kind = ? AND day = ?)`, router.id, kind, day).n;
    if (used + raw.length > HISTORY_MAX_TOTAL) return { status: 413, body: { ok: false } };
    run(ctx.db, `INSERT INTO history_pieces (router_id, kind, day, size, sha256, updated, epoch, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(router_id, kind, day) DO UPDATE SET size = excluded.size, sha256 = excluded.sha256,
        updated = excluded.updated, epoch = excluded.epoch, body = excluded.body`,
    router.id, kind, day, raw.length, sha256, now, epoch, raw);
    saveHistoryMeta(ctx.db, router.id, {
      enabled: meta.enabled, days, epoch: Math.max(meta.epoch, epoch),
    });
    return { status: 200, body: { ok: true, size: raw.length, sha256 } };
  });
  return sendJson(res, result.status, result.body);
}

async function getHistoryPiece(ctx, req, res, router, kind, day) {
  if (!router) return fail(res, 401);
  const row = get(ctx.db, `SELECT body FROM history_pieces
    WHERE router_id = ? AND kind = ? AND day = ?`, router.id, kind, day);
  if (!row) return fail(res, 404);
  const body = Buffer.from(row.body);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function setHistorySettings(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const data = parseJson(await readBody(req, 4096));
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(res, 400);
  const hasEnabled = Object.hasOwn(data, 'enabled');
  const hasDays = Object.hasOwn(data, 'days');
  if (!hasEnabled && !hasDays) return fail(res, 400);
  if (hasEnabled && typeof data.enabled !== 'boolean') return fail(res, 400);
  if (hasDays && !HISTORY_DAYS.includes(data.days)) return fail(res, 400);
  const result = tx(ctx.db, () => {
    const alive = get(ctx.db, `SELECT r.id FROM routers r JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND u.deleted IS NULL`, router.id);
    if (!alive) return { status: 401, body: { ok: false } };
    const meta = historyMeta(ctx.db, router.id);
    const next = {
      enabled: hasEnabled ? data.enabled : meta.enabled,
      days: hasDays ? data.days : meta.days,
      epoch: meta.epoch,
    };
    saveHistoryMeta(ctx.db, router.id, next);
    return {
      status: 200,
      body: { ok: true, enabled: next.enabled, days: next.days, epoch: next.epoch },
    };
  });
  return sendJson(res, result.status, result.body);
}

async function clearHistoryStore(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const data = parseJson(await readBody(req, 4096));
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      !Number.isSafeInteger(data.epoch) || data.epoch < 0) return fail(res, 400);
  const result = tx(ctx.db, () => {
    const alive = get(ctx.db, `SELECT r.id FROM routers r JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND u.deleted IS NULL`, router.id);
    if (!alive) return { status: 401, body: { ok: false } };
    const meta = historyMeta(ctx.db, router.id);
    if (data.epoch < meta.epoch) {
      return { status: 409, body: { ok: false, epoch: meta.epoch } };
    }
    run(ctx.db, 'DELETE FROM history_pieces WHERE router_id = ?', router.id);
    const epoch = Math.max(meta.epoch, data.epoch) + 1;
    saveHistoryMeta(ctx.db, router.id, { enabled: meta.enabled, days: meta.days, epoch });
    return { status: 200, body: { ok: true, epoch } };
  });
  return sendJson(res, result.status, result.body);
}

async function deleteHistoryStore(ctx, req, res, router) {
  if (!router) return fail(res, 401);
  const result = tx(ctx.db, () => {
    const alive = get(ctx.db, `SELECT r.id FROM routers r JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND u.deleted IS NULL`, router.id);
    if (!alive) return { status: 401, body: { ok: false } };
    disableHistoryStoreTx(ctx.db, router.id);
    return { status: 200, body: { ok: true } };
  });
  return sendJson(res, result.status, result.body);
}

const SIMPLE_ACTIONS = new Set(['reboot', 'wifi_restart', 'speedtest', 'backup']);

export function validateAction(type, input) {
  if (typeof type !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (SIMPLE_ACTIONS.has(type)) return { type, args: {} };
  if (type === 'adguard_pause') {
    if (!Number.isInteger(input.minutes) || input.minutes < 5 || input.minutes > 240) return null;
    const args = { minutes: input.minutes };
    if (input.client !== undefined && input.client !== null && input.client !== '') {
      if (typeof input.client !== 'string') return null;
      const client = clampStr(input.client, 64);
      if (!client) return null;
      args.client = client;
    }
    return { type, args };
  }
  return null;
}

export async function handleApi(ctx, req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'POST /v1/pair') return pairStart(ctx, req, res);
  if (route === 'POST /v1/pair/poll') return pairPoll(ctx, req, res);

  const router = routerAuth(ctx, req);
  if (route === 'GET /v1/history-store') return listHistoryStore(ctx, req, res, router);
  if (route === 'POST /v1/history-store/settings') return setHistorySettings(ctx, req, res, router);
  if (route === 'POST /v1/history-store/clear') return clearHistoryStore(ctx, req, res, router);
  if (route === 'DELETE /v1/history-store') return deleteHistoryStore(ctx, req, res, router);
  const pieceMatch = /^\/v1\/history-store\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (pieceMatch && (req.method === 'GET' || req.method === 'PUT')) {
    if (!router) return fail(res, 401);
    const [, kind, day] = pieceMatch;
    if (!HISTORY_KINDS.includes(kind) || !validHistoryDay(day)) return fail(res, 400);
    if (req.method === 'PUT') return putHistoryPiece(ctx, req, res, router, kind, day);
    return getHistoryPiece(ctx, req, res, router, kind, day);
  }
  switch (route) {
    case 'GET /v1/status': return status(ctx, req, res, router);
    case 'PUT /v1/snapshots': return putSnapshots(ctx, req, res, router);
    case 'GET /v1/history': return history(ctx, req, res, router, url);
    case 'PUT /v1/usage': return putUsage(ctx, req, res, router);
    case 'GET /v1/usage': return getUsage(ctx, req, res, router, url);
    case 'POST /v1/checkin': return checkin(ctx, req, res, router);
    case 'PUT /v1/backups': return putBackup(ctx, req, res, router);
    case 'GET /v1/backups': return listBackups(ctx, req, res, router);
  }
  const backupMatch = /^\/v1\/backups\/(\d+)$/.exec(url.pathname);
  if (backupMatch && req.method === 'GET') {
    return downloadBackup(ctx, req, res, router, Number(backupMatch[1]));
  }
  return fail(res, 404);
}
