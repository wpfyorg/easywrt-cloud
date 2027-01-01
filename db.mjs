import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { historyPieceDir } from './history.mjs';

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
    for (const table of ['samples', 'samples_hourly', 'devices', 'device_traffic', 'snapshots',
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

export function deleteHistoryPieces(ctx, routerId) {
  run(ctx.db, 'DELETE FROM history_pieces WHERE router_id = ?', routerId);
  rmSync(historyPieceDir(ctx.dataDir, routerId), { recursive: true, force: true });
}
