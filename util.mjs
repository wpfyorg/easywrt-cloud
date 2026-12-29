import { createHash, randomBytes } from 'node:crypto';

export const SECOND = 1;
export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;

export const hashToken = value => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('hex');

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

export function httpError(status, message = '') {
  const err = new Error(message || `HTTP ${status}`);
  err.status = status;
  return err;
}

export function clampNum(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, value));
}

export function clampInt(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampStr(value, max) {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

// In-memory fixed-window limiter. Good enough for a single process.
export function allow(ctx, key, limit, windowSec) {
  const now = ctx.now();
  const cutoff = now - windowSec;
  let hits = ctx.rate.get(key);
  if (!hits) { hits = []; ctx.rate.set(key, hits); }
  while (hits.length && hits[0] <= cutoff) hits.shift();
  if (hits.length >= limit) return false;
  hits.push(now);
  if (ctx.rate.size > 5000) {
    for (const [k, v] of ctx.rate) {
      if (!v.length || v[v.length - 1] <= cutoff) ctx.rate.delete(k);
    }
  }
  return true;
}

export function ipOf(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

export async function readBody(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw httpError(413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) out[key] = part.slice(index + 1).trim();
  }
  return out;
}

export function fmtDate(ts, withTime = true) {
  if (!ts) return 'never';
  const iso = new Date(ts * 1000).toISOString();
  return withTime ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : iso.slice(0, 10);
}

export function fmtAgo(now, ts) {
  if (!ts) return 'never';
  const diff = Math.max(0, now - ts);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / 3600)} h ago`;
  return `${Math.floor(diff / DAY)} days ago`;
}

export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') ||
      value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value) || value.length > 300) return null;
  return value;
}
