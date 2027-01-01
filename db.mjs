import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HISTORY_DEFAULT_DAYS } from './history.mjs';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDb(dataDir) {
  mkdirSync(join(dataDir, 'backups'), { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'cloud.db'));
  initDb(db);
  return db;
}

export function openMemoryDb() {
  const db = new DatabaseSync(':memory:');
  initDb(db);
  return db;
}

function initDb(db) {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(schema);
  // Columns added after the first release; CREATE TABLE IF NOT EXISTS leaves older tables alone.
  for (const [table, column, type] of [
    ['users', 'tester', 'INTEGER NOT NULL DEFAULT 0'],
    ['pairings', 'name', 'TEXT'],
    ['routers', 'paused', 'INTEGER NOT NULL DEFAULT 0'],
    ['routers', 'uptime', 'INTEGER'],
    ['alert_events', 'resolved', 'INTEGER'],
  ]) {
    const known = db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column);
    if (!known) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

export const all = (db, sql, ...args) => db.prepare(sql).all(...args);
export const get = (db, sql, ...args) => db.prepare(sql).get(...args);
export const run = (db, sql, ...args) => db.prepare(sql).run(...args);

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteRouter(ctx, routerId) {
  const db = ctx.db;
  tx(db, () => {
    for (const table of ['samples', 'samples_hourly', 'devices', 'device_traffic', 'snapshots', 'usage',
      'backups', 'actions', 'alert_events', 'history_pieces']) {
      run(db, `DELETE FROM ${table} WHERE router_id = ?`, routerId);
    }
    run(db, 'DELETE FROM history_store WHERE router_id = ?', routerId);
    run(db, 'DELETE FROM pairings WHERE router_id = ?', routerId);
    run(db, 'DELETE FROM routers WHERE id = ?', routerId);
  });
  rmSync(join(ctx.dataDir, 'backups', String(routerId)), { recursive: true, force: true });
}

export function deleteBackupFile(ctx, routerId, backupId) {
  rmSync(join(ctx.dataDir, 'backups', String(routerId), `${backupId}.ewb`), { force: true });
}

export function disableHistoryStoreTx(db, routerId) {
  run(db, 'DELETE FROM history_pieces WHERE router_id = ?', routerId);
  run(db, `INSERT INTO history_store (router_id, enabled, days, epoch) VALUES (?, 0, ?, 1)
    ON CONFLICT(router_id) DO UPDATE SET enabled = 0, epoch = epoch + 1`, routerId, HISTORY_DEFAULT_DAYS);
}

export function disableHistoryStore(ctx, routerId) {
  tx(ctx.db, () => disableHistoryStoreTx(ctx.db, routerId));
}

export function moveHistory(ctx, userId, sourceId, targetId) {
  const db = ctx.db;
  return tx(db, () => {
    const count = get(db, `SELECT count(*) AS n FROM routers r JOIN users u ON u.id = r.user_id
      WHERE r.id IN (?, ?) AND r.user_id = ? AND u.deleted IS NULL`, sourceId, targetId, userId).n;
    if (count !== 2) {
      const err = new Error('Router not found');
      err.status = 404;
      throw err;
    }
    const targetPieces = get(db, 'SELECT count(*) AS n FROM history_pieces WHERE router_id = ?', targetId).n;
    if (targetPieces > 0) return { ok: false, reason: 'target_has_pieces' };
    const source = get(db, 'SELECT enabled, days, epoch FROM history_store WHERE router_id = ?', sourceId);
    const target = get(db, 'SELECT enabled, days, epoch FROM history_store WHERE router_id = ?', targetId);
    const epoch = Math.max(source?.epoch ?? 0, target?.epoch ?? 0) + 1;
    run(db, `INSERT INTO history_store (router_id, enabled, days, epoch) VALUES (?, ?, ?, ?)
      ON CONFLICT(router_id) DO UPDATE SET enabled = excluded.enabled, days = excluded.days,
        epoch = excluded.epoch`, targetId, source?.enabled ?? 0, source?.days ?? HISTORY_DEFAULT_DAYS, epoch);
    run(db, 'UPDATE history_pieces SET router_id = ? WHERE router_id = ?', targetId, sourceId);
    disableHistoryStoreTx(db, sourceId);
    return { ok: true };
  });
}
