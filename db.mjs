import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, mkdirSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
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

export function moveHistory(ctx, userId, sourceId, targetId) {
  const db = ctx.db;
  const sourceDir = historyPieceDir(ctx.dataDir, sourceId);
  const targetDir = historyPieceDir(ctx.dataDir, targetId);
  let backupDir = null;
  let movedSource = false;
  try {
    const result = tx(db, () => {
      const count = get(db, `SELECT count(*) AS n FROM routers r JOIN users u ON u.id = r.user_id
        WHERE r.id IN (?, ?) AND r.user_id = ? AND u.deleted IS NULL`, sourceId, targetId, userId).n;
      if (count !== 2) {
        const err = new Error('Router not found');
        err.status = 404;
        throw err;
      }
      const targetPieces = get(db, 'SELECT count(*) AS n FROM history_pieces WHERE router_id = ?', targetId).n;
      if (targetPieces > 0) return { ok: false, reason: 'target_has_pieces' };
      if (existsSync(targetDir)) {
        backupDir = `${targetDir}.old-${randomBytes(6).toString('hex')}`;
        renameSync(targetDir, backupDir);
      }
      if (existsSync(sourceDir)) {
        mkdirSync(join(ctx.dataDir, 'backups', String(targetId)), { recursive: true });
        renameSync(sourceDir, targetDir);
        movedSource = true;
      }
      run(db, 'DELETE FROM history_store WHERE router_id = ?', targetId);
      run(db, 'UPDATE history_store SET router_id = ? WHERE router_id = ?', targetId, sourceId);
      run(db, 'UPDATE history_pieces SET router_id = ? WHERE router_id = ?', targetId, sourceId);
      return { ok: true };
    });
    if (!result.ok) return result;
  } catch (err) {
    if (movedSource) {
      try { renameSync(targetDir, sourceDir); } catch { /* best effort */ }
    }
    if (backupDir) {
      try { renameSync(backupDir, targetDir); } catch { /* best effort */ }
    }
    if (backupDir === null && !existsSync(targetDir)) {
      try { rmdirSync(join(ctx.dataDir, 'backups', String(targetId))); } catch { /* best effort */ }
    }
    throw err;
  }
  if (backupDir) rmSync(backupDir, { recursive: true, force: true });
  return { ok: true };
}
