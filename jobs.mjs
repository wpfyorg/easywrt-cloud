import { all, run, tx, deleteRouter, deleteBackupFile } from './db.mjs';
import { keepsPremiumData, limitsFor, getSubscription } from './billing.mjs';
import { deliverPendingAlerts, runOfflineChecks, checkBackupMissing } from './alerts.mjs';
import { DAY } from './util.mjs';
import { HISTORY_DEFAULT_DAYS, historyDayStartMs } from './history.mjs';

export async function minuteTick(ctx, now = ctx.now()) {
  const db = ctx.db;
  run(db, "UPDATE actions SET status = 'expired' WHERE status IN ('pending', 'sent') AND expires < ?", now);
  run(db, 'DELETE FROM pairings WHERE expires < ?', now);
  runOfflineChecks(ctx, now);
  checkBackupMissing(ctx, now);
  await deliverPendingAlerts(ctx, now);
}

export function hourlyTick(ctx, now = ctx.now()) {
  const db = ctx.db;
  const hourStart = Math.floor(now / 3600) * 3600;
  tx(db, () => {
    // One row per complete hour; already rolled hours are left alone.
    run(db, `INSERT INTO samples_hourly (router_id, hour, cpu_avg, cpu_max, mem_max, temp_max,
        rx_bytes, tx_bytes, clients_max, latency_avg, loss_avg, down_minutes)
      SELECT router_id, (at / 3600) * 3600, avg(cpu), max(cpu), max(mem), max(temp),
        coalesce(sum(rx_bps * 60), 0), coalesce(sum(tx_bps * 60), 0), max(clients),
        avg(latency_ms), avg(loss), sum(CASE WHEN wan_up = 0 THEN 1 ELSE 0 END)
      FROM samples WHERE at < ?
      GROUP BY router_id, (at / 3600) * 3600
      ON CONFLICT(router_id, hour) DO NOTHING`, hourStart);
    run(db, 'DELETE FROM samples WHERE at < ?', now - 7 * DAY);
  });
}

function purgeUser(ctx, userId, routerIds) {
  const db = ctx.db;
  for (const routerId of routerIds) deleteRouter(ctx, routerId);
  run(db, 'DELETE FROM subscriptions WHERE user_id = ?', userId);
  run(db, 'DELETE FROM alert_channels WHERE user_id = ?', userId);
  run(db, 'DELETE FROM alert_rules WHERE user_id = ?', userId);
  run(db, 'DELETE FROM login_tokens WHERE user_id = ?', userId);
  run(db, 'DELETE FROM sessions WHERE user_id = ?', userId);
  run(db, 'DELETE FROM pairings WHERE user_id = ?', userId);
  run(db, 'DELETE FROM users WHERE id = ?', userId);
}

function expireHistoryPieces(ctx, now, allowedByRouter) {
  const db = ctx.db;
  const rows = all(db, `SELECT p.router_id, p.kind, p.day, p.updated,
      r.id AS existing_router, coalesce(s.days, ?) AS days
    FROM history_pieces p
    LEFT JOIN routers r ON r.id = p.router_id
    LEFT JOIN history_store s ON s.router_id = p.router_id`, HISTORY_DEFAULT_DAYS);
  const expired = rows.filter(row => {
    if (row.existing_router === null) return row.updated <= now - 30 * DAY;
    const allowed = allowedByRouter.get(row.router_id) ?? limitsFor(false).historyDays;
    return historyDayStartMs(row.day) / 1000 < now - Math.min(row.days, allowed) * DAY;
  });
  if (!expired.length) return;
  tx(db, () => {
    for (const row of expired) {
      run(db, `DELETE FROM history_pieces WHERE router_id = ? AND kind = ? AND day = ?`,
        row.router_id, row.kind, row.day);
    }
  });
}

export function dailyTick(ctx, now = ctx.now()) {
  const db = ctx.db;
  const users = all(db, 'SELECT * FROM users');
  const allowedHistoryDays = new Map();
  for (const user of users) {
    const routerIds = all(db, 'SELECT id FROM routers WHERE user_id = ?', user.id).map(row => row.id);
    if (user.deleted) {
      purgeUser(ctx, user.id, routerIds);
      continue;
    }
    const sub = getSubscription(db, user.id);
    // Expired Premium keeps its history and backups for the 14-day grace period.
    const keep = keepsPremiumData(ctx, user, now, sub) ? limitsFor(true) : limitsFor(false);
    const cutoff = now - keep.historyDays * DAY;
    for (const routerId of routerIds) {
      allowedHistoryDays.set(routerId, keep.historyDays);
      run(db, 'DELETE FROM samples_hourly WHERE router_id = ? AND hour < ?', routerId, cutoff);
      run(db, 'DELETE FROM device_traffic WHERE router_id = ? AND hour < ?', routerId, cutoff);
      run(db, 'DELETE FROM snapshots WHERE router_id = ? AND at < ?', routerId, cutoff);
      run(db, 'DELETE FROM devices WHERE router_id = ? AND last_seen < ?', routerId, cutoff);
      const backups = all(db, 'SELECT id FROM backups WHERE router_id = ? ORDER BY id DESC', routerId);
      for (const backup of backups.slice(keep.backups)) {
        deleteBackupFile(ctx, routerId, backup.id);
        run(db, 'DELETE FROM backups WHERE id = ?', backup.id);
      }
    }
  }
  expireHistoryPieces(ctx, now, allowedHistoryDays);
  run(db, 'DELETE FROM usage WHERE at < ?', now - 400 * DAY);
  run(db, 'DELETE FROM login_tokens WHERE expires < ?', now);
  run(db, 'DELETE FROM sessions WHERE expires < ?', now);
  run(db, 'DELETE FROM alert_events WHERE at < ? AND sent = 1', now - 365 * DAY);
}

export function startJobs(ctx) {
  const every = (ms, fn) => {
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await fn(); } catch { /* timers keep running */ } finally { busy = false; }
    }, ms);
    timer.unref();
    return timer;
  };
  const timers = [
    every(60_000, () => minuteTick(ctx)),
    every(3600_000, () => hourlyTick(ctx)),
    every(86400_000, () => dailyTick(ctx)),
  ];
  return () => timers.forEach(timer => clearInterval(timer));
}
