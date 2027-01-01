import { all, get, run } from './db.mjs';
import { isPremium, getSubscription } from './billing.mjs';
import { HOUR, MINUTE, clampStr, fmtDate } from './util.mjs';

// Alert kinds that can be switched off per account. "recovery" follows the offline rule.
export const RULE_KINDS = ['offline', 'wan_down', 'new_device', 'high_cpu', 'high_mem', 'high_temp', 'backup_missing'];

const PREMIUM_ONLY = new Set(['wan_down', 'new_device', 'high_cpu', 'high_mem', 'high_temp', 'backup_missing']);

export function ruleEnabled(db, userId, kind) {
  const ruleKind = kind === 'recovery' ? 'offline' : kind;
  const row = get(db, 'SELECT enabled FROM alert_rules WHERE user_id = ? AND kind = ?', userId, ruleKind);
  return !row || row.enabled !== 0;
}

export function queueAlert(ctx, router, kind, detail, now) {
  const db = ctx.db;
  const user = get(db, 'SELECT * FROM users WHERE id = ?', router.user_id);
  if (!user || user.deleted) return false;
  const sub = getSubscription(db, user.id);
  if (PREMIUM_ONLY.has(kind) && !isPremium(ctx, user, now, sub)) return false;
  if (!ruleEnabled(db, user.id, kind)) return false;
  const cleanDetail = clampStr(String(detail ?? ''), 300) || '';
  // Each alert type fires at most once per router per hour.
  const recent = get(db, 'SELECT id FROM alert_events WHERE router_id = ? AND kind = ? AND at > ?',
    router.id, kind, now - HOUR);
  if (recent) return false;
  if (kind === 'wan_down') {
    const seen = get(db, "SELECT id FROM alert_events WHERE router_id = ? AND kind = 'wan_down' AND detail = ?",
      router.id, cleanDetail);
    if (seen) return false;
  }
  run(db, 'INSERT INTO alert_events (router_id, kind, at, detail, sent) VALUES (?, ?, ?, ?, 0)',
    router.id, kind, now, cleanDetail);
  return true;
}

export async function deliverPendingAlerts(ctx, now) {
  const db = ctx.db;
  run(db, 'DELETE FROM alert_events WHERE sent = 0 AND at < ?', now - 24 * HOUR);
  const events = all(db, 'SELECT * FROM alert_events WHERE sent = 0 ORDER BY at, id LIMIT 50');
  for (const event of events) {
    const router = get(db, 'SELECT * FROM routers WHERE id = ?', event.router_id);
    const user = router ? get(db, 'SELECT * FROM users WHERE id = ?', router.user_id) : null;
    if (!router || !user || user.deleted) {
      run(db, 'UPDATE alert_events SET sent = 1 WHERE id = ?', event.id);
      continue;
    }
    const { subject, body } = alertText(ctx, router, event.kind, event.detail);
    let delivered = false;
    try {
      await ctx.mail.send({ to: user.email, subject, text: body });
      delivered = true;
    } catch { /* leave queued for the next minute */ }
    if (isPremium(ctx, user, now)) {
      const channels = all(db, 'SELECT * FROM alert_channels WHERE user_id = ? AND verified = 1', user.id);
      for (const channel of channels) {
        try {
          if (channel.kind === 'telegram') {
            await ctx.telegram.send(channel.target, body);
            delivered = true;
          } else if (channel.kind === 'discord') {
            await ctx.discord.send(channel.target, body);
            delivered = true;
          }
        } catch { /* other channels still get the alert */ }
      }
    }
    if (delivered) run(db, 'UPDATE alert_events SET sent = 1 WHERE id = ?', event.id);
  }
}

function routerName(router) {
  return router.name || `Router ${router.id}`;
}

export function alertText(ctx, router, kind, detail) {
  const name = routerName(router);
  const link = `${ctx.baseUrl}/app/routers/${router.id}`;
  const tail = `\n\n${link}`;
  switch (kind) {
    case 'offline':
      return { subject: `${name} is offline`, body: `${name} has not checked in for 5 minutes.${tail}` };
    case 'recovery':
      return { subject: `${name} is back online`, body: `${name} is checking in again.${tail}` };
    case 'wan_down':
      return { subject: `${name}: internet was down`, body: `${name}: ${detail}${tail}` };
    case 'new_device':
      return { subject: `New device on ${name}`, body: `A new device joined ${name}: ${detail}.${tail}` };
    case 'high_cpu':
      return { subject: `High CPU on ${name}`, body: `${name}: ${detail}${tail}` };
    case 'high_mem':
      return { subject: `High memory use on ${name}`, body: `${name}: ${detail}${tail}` };
    case 'high_temp':
      return { subject: `High temperature on ${name}`, body: `${name}: ${detail}${tail}` };
    case 'backup_missing':
      return { subject: `Backup missing for ${name}`, body: `${name} has not uploaded a backup in 48 hours.${tail}` };
    default:
      return { subject: `Alert for ${name}`, body: `${detail}${tail}` };
  }
}

export function runOfflineChecks(ctx, now) {
  const db = ctx.db;
  const due = all(db, `SELECT * FROM routers
    WHERE offline_alerted = 0 AND coalesce(last_seen, created) < ?`, now - 5 * MINUTE);
  for (const router of due) {
    run(db, 'UPDATE routers SET offline_alerted = 1 WHERE id = ?', router.id);
    const last = router.last_seen || router.created;
    queueAlert(ctx, router, 'offline', `No check-in since ${fmtDate(last)}.`, now);
  }
}

export function checkBackupMissing(ctx, now) {
  const db = ctx.db;
  const routers = all(db, `SELECT r.*,
      (SELECT count(*) FROM backups b WHERE b.router_id = r.id) AS backup_total,
      (SELECT count(*) FROM backups b WHERE b.router_id = r.id AND b.at >= ?) AS backup_recent,
      (SELECT max(b.at) FROM backups b WHERE b.router_id = r.id) AS backup_last
    FROM routers r WHERE r.last_seen > ?`, now - 48 * HOUR, now - 5 * MINUTE);
  for (const router of routers) {
    if (router.backup_total > 0 && router.backup_recent === 0) {
      const alerted = get(db, `SELECT id FROM alert_events
        WHERE router_id = ? AND kind = 'backup_missing' AND at > ?`, router.id, router.backup_last);
      if (!alerted) queueAlert(ctx, router, 'backup_missing', 'No backup in the last 48 hours.', now);
    }
  }
}

function thresholdText(kind, value) {
  if (kind === 'high_cpu') return `CPU stayed above 90% for 10 minutes (latest ${Math.round(value)}%).`;
  if (kind === 'high_mem') return `Memory stayed above 90% for 10 minutes (latest ${Math.round(value)}%).`;
  return `Temperature stayed above 85 °C for 10 minutes (latest ${Math.round(value)} °C).`;
}

// Requires ten minutes of continuous samples over the threshold.
export function checkSustained(ctx, router, sample, now) {
  const db = ctx.db;
  const rows = all(db, `SELECT at, cpu, mem, temp FROM samples
    WHERE router_id = ? AND at >= ? AND at <= ? ORDER BY at`,
  router.id, now - 11 * MINUTE, now);
  const sustained = (key, limit) => {
    let count = 0;
    let first = null;
    for (let i = rows.length - 1; i >= 0; i--) {
      const value = rows[i][key];
      if (value === null || value <= limit) break;
      count++;
      first = rows[i].at;
    }
    return count >= 10 && first !== null && now - first >= 9 * MINUTE;
  };
  if (sustained('cpu', 90)) {
    queueAlert(ctx, router, 'high_cpu', thresholdText('high_cpu', sample.cpu), now);
  }
  if (sustained('mem', 90)) {
    queueAlert(ctx, router, 'high_mem', thresholdText('high_mem', sample.mem), now);
  }
  if (sustained('temp', 85)) {
    queueAlert(ctx, router, 'high_temp', thresholdText('high_temp', sample.temp), now);
  }
}

export function handleTelegramUpdate(ctx, update) {
  const db = ctx.db;
  const message = update?.message;
  if (!message || typeof message.text !== 'string') return;
  const chatId = message.chat?.id;
  if (!Number.isFinite(chatId) && typeof chatId !== 'string') return;
  const match = /^\/start(?:@\S+)?\s+([0-9a-f]{64})$/.exec(message.text.trim());
  if (!match) return;
  const pending = get(db, "SELECT * FROM alert_channels WHERE kind = 'telegram' AND verified = 0 AND target = ?", match[1]);
  if (!pending) return;
  run(db, "UPDATE alert_channels SET target = ?, verified = 1 WHERE id = ?", String(chatId), pending.id);
}
