import { join } from 'node:path';

export const HISTORY_KINDS = ['events', 'states', 'regions'];
export const HISTORY_DAYS = [7, 30, 90];
export const HISTORY_DEFAULT_DAYS = 30;
export const HISTORY_MAX_PIECE = 2 * 1024 * 1024;
export const HISTORY_MAX_TOTAL = 24 * 1024 * 1024;

export function validHistoryDay(day) {
  if (typeof day !== 'string' || !/^\d{8}$/.test(day)) return false;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(4, 6));
  const date = Number(day.slice(6, 8));
  if (year < 1970 || month < 1 || month > 12 || date < 1 || date > 31) return false;
  const value = new Date(Date.UTC(year, month - 1, date));
  return value.getUTCFullYear() === year && value.getUTCMonth() === month - 1 &&
    value.getUTCDate() === date;
}

export function historyDayStartMs(day) {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));
}

export function historyDayAt(ts) {
  const date = new Date(ts * 1000);
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function historyPieceDir(dataDir, routerId) {
  return join(dataDir, 'backups', String(routerId), 'history');
}

export function historyPieceFile(dataDir, routerId, kind, day) {
  return join(historyPieceDir(dataDir, routerId), `${kind}-${day}.bin`);
}
