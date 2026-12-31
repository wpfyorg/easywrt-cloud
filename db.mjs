import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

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
      'backups', 'actions', 'alert_events']) {
      run(db, `DELETE FROM ${table} WHERE router_id = ?`, routerId);
    }
    run(db, 'DELETE FROM pairings WHERE router_id = ?', routerId);
    run(db, 'DELETE FROM routers WHERE id = ?', routerId);
  });
  rmSync(join(ctx.dataDir, 'backups', String(routerId)), { recursive: true, force: true });
}

export function deleteBackupFile(ctx, routerId, backupId) {
  rmSync(join(ctx.dataDir, 'backups', String(routerId), `${backupId}.ewb`), { force: true });
}
