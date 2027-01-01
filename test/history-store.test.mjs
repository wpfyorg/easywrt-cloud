import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { startApp, pairedRouter } from './helpers.mjs';
import { openDb } from '../db.mjs';
import { dailyTick } from '../jobs.mjs';

const DAY = 86400;
const MAX = 24 * 1024 * 1024;

const dayAt = ts => new Date(ts * 1000).toISOString().slice(0, 10).replaceAll('-', '');
const shiftDay = (day, days) => dayAt(Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`) / 1000 + days * DAY);

function piecePath(kind, day) {
  return `/v1/history-store/${kind}/${day}`;
}

function putPiece(app, token, kind, day, body, options = {}) {
  return app.api.request('PUT', piecePath(kind, day), {
    cookie: false,
    auth: token,
    raw: body,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-History-Epoch': String(options.epoch ?? 0),
      'X-History-Days': String(options.days ?? 30),
      ...(options.headers ?? {}),
    },
  });
}

async function enableStore(app, token, days = 30) {
  const res = await app.api.postJson('/v1/history-store/settings', { enabled: true, days }, { auth: token });
  assert.equal(res.status, 200);
  return res;
}

const listStore = (app, token) => app.api.apiGet('/v1/history-store', token);
const getPiece = (app, token, kind, day) => app.api.apiGet(piecePath(kind, day), token);
const setSettings = (app, token, body) => app.api.postJson('/v1/history-store/settings', body, { auth: token });
const clearStore = (app, token, body) => app.api.postJson('/v1/history-store/clear', body, { auth: token });
const deleteStore = (app, token) => app.api.request('DELETE', '/v1/history-store', {
  cookie: false, auth: token,
});

test('history store: off by default, settings, auth and validation', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const token = router.token;
    const today = dayAt(app.now);

    const initial = await listStore(app, token);
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.data, {
      enabled: false, epoch: 0, days: 30, keepDays: 30, used: 0, max: MAX, pieces: [],
    });
    assert.equal((await listStore(app, 'a'.repeat(64))).status, 401);
    assert.equal((await app.api.apiGet('/v1/history-store')).status, 401);
    assert.equal((await putPiece(app, token, 'events', today, Buffer.from('x'))).status, 409);
    assert.equal((await getPiece(app, token, 'events', today)).status, 404);

    for (const body of [{}, { enabled: 'yes' }, { enabled: true, days: 14 }, { days: 0 }, { days: '30' }]) {
      assert.equal((await setSettings(app, token, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await app.api.request('POST', '/v1/history-store/settings', {
      cookie: false, auth: token, raw: '{bad', headers: { 'Content-Type': 'application/json' },
    })).status, 400);

    const on = await setSettings(app, token, { enabled: true, days: 7 });
    assert.equal(on.status, 200);
    assert.deepEqual(on.data, { ok: true, enabled: true, days: 7, epoch: 0 });
    assert.equal((await setSettings(app, token, { days: 90 })).status, 200);

    const malformed = await app.api.request('PUT', piecePath('events', today), {
      cookie: false, auth: token, raw: Buffer.from('x'),
      headers: { 'X-History-Epoch': '0' },
    });
    assert.equal(malformed.status, 400);
    for (const headers of [
      { 'X-History-Epoch': '-1', 'X-History-Days': '30' },
      { 'X-History-Epoch': 'abc', 'X-History-Days': '30' },
      { 'X-History-Epoch': '0', 'X-History-Days': '14' },
      { 'X-History-Epoch': '0', 'X-History-Days': '07' },
    ]) {
      const res = await app.api.request('PUT', piecePath('events', today), {
        cookie: false, auth: token, raw: Buffer.from('x'), headers,
      });
      assert.equal(res.status, 400, JSON.stringify(headers));
    }

    const futureTwo = dayAt(app.now + 2 * DAY);
    const futureThree = dayAt(app.now + 3 * DAY);
    assert.equal((await putPiece(app, token, 'events', futureTwo, Buffer.from('ok'))).status, 200);
    assert.equal((await putPiece(app, token, 'events', futureThree, Buffer.from('no'))).status, 400);
  } finally {
    await app.close();
  }
});

test('history store: put, replace, same sha and path validation', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const token = router.token;
    const today = dayAt(app.now);
    await enableStore(app, token, 30);

    for (const path of [
      '/v1/history-store/other/' + today,
      '/v1/history-store/EVENTS/' + today,
      '/v1/history-store/events/2026-01-01',
      '/v1/history-store/events/20260230',
      '/v1/history-store/events/..%2F..%2Fetc',
      '/v1/history-store/..%2Fevents/' + today,
    ]) {
      assert.equal((await app.api.request('PUT', path, {
        cookie: false, auth: token, raw: Buffer.from('x'),
        headers: { 'X-History-Epoch': '0', 'X-History-Days': '30' },
      })).status, 400, path);
      assert.equal((await app.api.apiGet(path, token)).status, 400, path);
    }
    assert.equal((await app.api.apiGet(`/v1/history-store/events/${today}/extra`, token)).status, 404);
    assert.equal((await putPiece(app, token, 'events', today, Buffer.alloc(0))).status, 400);
    assert.equal((await putPiece(app, token, 'events', today, Buffer.alloc(2 * 1024 * 1024 + 1, 1))).status, 413);

    const first = Buffer.from('first-piece');
    const put = await putPiece(app, token, 'events', today, first, { epoch: 0, days: 30 });
    assert.equal(put.status, 200);
    assert.deepEqual(put.data, {
      ok: true, size: first.length, sha256: createHash('sha256').update(first).digest('hex'),
    });
    assert.equal((await getPiece(app, token, 'events', today)).text, 'first-piece');

    const listed = await listStore(app, token);
    assert.equal(listed.data.used, first.length);
    assert.deepEqual(listed.data.pieces, [{
      kind: 'events', day: today, size: first.length,
      sha256: put.data.sha256, updated: app.now, epoch: 0,
    }]);
    const downloaded = await getPiece(app, token, 'events', today);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream');
    assert.equal(downloaded.headers.get('cache-control'), 'no-store');
    assert.equal(downloaded.text, 'first-piece');

    const updatedBefore = listed.data.pieces[0].updated;
    app.advance(5);
    const retry = await putPiece(app, token, 'events', today, first);
    assert.equal(retry.status, 200);
    assert.equal((await listStore(app, token)).data.pieces[0].updated, updatedBefore);

    const second = Buffer.from('second-piece-is-longer');
    app.advance(5);
    const replaced = await putPiece(app, token, 'events', today, second);
    assert.equal(replaced.status, 200);
    assert.equal((await getPiece(app, token, 'events', today)).text, 'second-piece-is-longer');
    const replacedList = await listStore(app, token);
    assert.equal(replacedList.data.pieces.length, 1);
    assert.equal(replacedList.data.used, second.length);
    assert.equal(replacedList.data.pieces[0].size, second.length);
    assert.equal(replacedList.data.pieces[0].sha256, createHash('sha256').update(second).digest('hex'));
    assert.equal(replacedList.data.pieces[0].updated, app.now);
    assert.equal((await getPiece(app, token, 'events', today)).text, 'second-piece-is-longer');

    const noAuth = await app.api.request('PUT', piecePath('events', today), {
      cookie: false, raw: Buffer.from('x'),
      headers: { 'X-History-Epoch': '0', 'X-History-Days': '30' },
    });
    assert.equal(noAuth.status, 401);
  } finally {
    await app.close();
  }
});

test('history store: another router cannot read or write, clear and delete are scoped', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'owner@example.com');
    const b = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, a.token, 7);
    await enableStore(app, b.token, 30);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('a-data'), { days: 7 })).status, 200);

    const bList = await listStore(app, b.token);
    assert.equal(bList.data.pieces.length, 0);
    assert.equal((await getPiece(app, b.token, 'events', today)).status, 404);
    assert.equal((await deleteStore(app, b.token)).status, 200);
    assert.equal((await getPiece(app, a.token, 'events', today)).status, 200);
    assert.equal((await listStore(app, b.token)).data.enabled, false);
    assert.equal((await putPiece(app, b.token, 'events', today, Buffer.from('b-data'), { days: 30 })).status, 409);

    // B can turn the switch back on and use the same kind and day without touching A.
    // Its old epoch cannot come back; the epoch raised by delete is required.
    await enableStore(app, b.token, 30);
    assert.equal((await putPiece(app, b.token, 'events', today, Buffer.from('b-old'), { epoch: 0, days: 30 })).status, 409);
    assert.equal((await putPiece(app, b.token, 'events', today, Buffer.from('b-data'), { epoch: 1, days: 30 })).status, 200);
    assert.equal((await getPiece(app, a.token, 'events', today)).text, 'a-data');
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'b-data');

    // Clearing B leaves A alone.
    const clearB = await clearStore(app, b.token, { epoch: 3 });
    assert.equal(clearB.status, 200);
    assert.deepEqual((await listStore(app, b.token)).data.pieces, []);
    assert.equal((await getPiece(app, b.token, 'events', today)).status, 404);
    assert.equal((await getPiece(app, a.token, 'events', today)).text, 'a-data');

    // Clear with a higher epoch deletes A's pieces, keeps settings and advances the epoch.
    const clearA = await clearStore(app, a.token, { epoch: 2 });
    assert.equal(clearA.status, 200);
    assert.equal(clearA.data.epoch, 3);
    assert.equal((await getPiece(app, a.token, 'events', today)).status, 404);
    const cleared = await listStore(app, a.token);
    assert.equal(cleared.data.enabled, true);
    assert.equal(cleared.data.days, 7);
    assert.equal(cleared.data.epoch, 3);
    assert.deepEqual(cleared.data.pieces, []);

    // Clearing again with the stored epoch is harmless and advances it once more.
    const clearAgain = await clearStore(app, a.token, { epoch: 3 });
    assert.equal(clearAgain.status, 200);
    assert.equal(clearAgain.data.epoch, 4);
    assert.deepEqual((await listStore(app, a.token)).data.pieces, []);
    const staleClear = await clearStore(app, a.token, { epoch: 2 });
    assert.equal(staleClear.status, 409);
    assert.equal(staleClear.data.epoch, 4);
    assert.equal((await clearStore(app, a.token, {})).status, 400);
    assert.equal((await clearStore(app, a.token, { epoch: -1 })).status, 400);

    for (const epoch of [0, 2, 3]) {
      const stale = await putPiece(app, a.token, 'events', today, Buffer.from('old'), { epoch, days: 7 });
      assert.equal(stale.status, 409);
      assert.equal(stale.data.epoch, 4);
    }
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('new'), { epoch: 4, days: 7 })).status, 200);
    assert.equal((await listStore(app, a.token)).data.pieces[0].epoch, 4);

    // Delete removes pieces now, switches storage off and raises the epoch.
    assert.equal((await deleteStore(app, a.token)).status, 200);
    const afterDelete = await listStore(app, a.token);
    assert.equal(afterDelete.data.enabled, false);
    assert.equal(afterDelete.data.days, 7);
    assert.equal(afterDelete.data.epoch, 5);
    assert.deepEqual(afterDelete.data.pieces, []);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('new'), { epoch: 4, days: 7 })).status, 409);
    // Turning storage back on does not let the deleted epoch upload again.
    await enableStore(app, a.token, 7);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('old-after-delete'), { epoch: 4, days: 7 })).status, 409);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('new-after-delete'), { epoch: 5, days: 7 })).status, 200);
    assert.equal((await deleteStore(app, a.token)).status, 200);
    assert.equal((await listStore(app, b.token)).data.pieces.length, 0);
  } finally {
    await app.close();
  }
});

test('history store: quota counts replacements against 24 MiB', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const token = router.token;
    const today = dayAt(app.now);
    await enableStore(app, token, 90);
    const twoMiB = Buffer.alloc(2 * 1024 * 1024, 1);
    const half = Buffer.alloc(512 * 1024, 2);
    let n = 0;
    const nextKey = () => {
      const kind = ['events', 'states', 'regions'][n % 3];
      const day = shiftDay(today, -Math.floor(n / 3));
      n += 1;
      return { kind, day };
    };
    for (let i = 0; i < 11; i++) {
      const { kind, day } = nextKey();
      assert.equal((await putPiece(app, token, kind, day, twoMiB, { days: 90 })).status, 200);
    }
    const extra = nextKey();
    assert.equal((await putPiece(app, token, extra.kind, extra.day, half, { days: 90 })).status, 200);
    const small = nextKey();
    assert.equal((await putPiece(app, token, small.kind, small.day, half, { days: 90 })).status, 200);
    let listed = await listStore(app, token);
    assert.equal(listed.data.pieces.length, 13);
    assert.equal(listed.data.used, 11 * twoMiB.length + 2 * half.length);

    // Expanding the small piece would take the total over 24 MiB.
    const over = await putPiece(app, token, small.kind, small.day, twoMiB, { days: 90 });
    assert.equal(over.status, 413);
    assert.equal((await getPiece(app, token, small.kind, small.day)).text, half.toString());
    listed = await listStore(app, token);
    assert.equal(listed.data.used, 11 * twoMiB.length + 2 * half.length);

    // Replacing with the same size passes because the old size is not counted twice.
    const sameSize = Buffer.alloc(twoMiB.length, 3);
    const first = { kind: 'events', day: today };
    const replaced = await putPiece(app, token, first.kind, first.day, sameSize, { days: 90 });
    assert.equal(replaced.status, 200);
    listed = await listStore(app, token);
    assert.equal(listed.data.used, 11 * twoMiB.length + 2 * half.length);
    assert.equal(listed.data.pieces.length, 13);

    // Shrinking frees space for a new piece.
    const shrink = await putPiece(app, token, extra.kind, extra.day, Buffer.from('tiny'), { days: 90 });
    assert.equal(shrink.status, 200);
    const fresh = nextKey();
    assert.equal((await putPiece(app, token, fresh.kind, fresh.day, half, { days: 90 })).status, 200);
  } finally {
    await app.close();
  }
});

test('history store: retention uses the server clock while offline, off keeps until expiry', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'owner@example.com');
    const b = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, a.token, 7);
    await enableStore(app, b.token, 90);

    const oldDay = shiftDay(today, -8);
    const midDay = shiftDay(today, -6);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('today'), { days: 7 })).status, 200);
    assert.equal((await putPiece(app, a.token, 'states', midDay, Buffer.from('mid'), { days: 7 })).status, 200);
    assert.equal((await putPiece(app, a.token, 'regions', oldDay, Buffer.from('old'), { days: 7 })).status, 200);
    assert.equal((await putPiece(app, b.token, 'regions', oldDay, Buffer.from('old-b'), { days: 90 })).status, 200);

    dailyTick(app.ctx, app.now);
    let aList = await listStore(app, a.token);
    assert.deepEqual(aList.data.pieces.map(piece => piece.day).sort(), [midDay, today].sort());
    const bList = await listStore(app, b.token);
    assert.equal(bList.data.pieces.length, 1);

    // A shorter limit applies to already stored pieces too.
    const twenty = shiftDay(today, -20);
    assert.equal((await putPiece(app, a.token, 'events', twenty, Buffer.from('twenty'), { days: 30 })).status, 200);
    assert.equal((await setSettings(app, a.token, { days: 7 })).status, 200);
    dailyTick(app.ctx, app.now);
    assert.equal((await listStore(app, a.token)).data.pieces.length, 2);

    // Turning the switch off keeps pieces until they expire on the server clock.
    assert.equal((await setSettings(app, a.token, { enabled: false })).status, 200);
    app.advance(40 * DAY);
    dailyTick(app.ctx, app.now);
    aList = await listStore(app, a.token);
    assert.equal(aList.data.enabled, false);
    assert.equal(aList.data.pieces.length, 0);
    assert.equal(aList.data.used, 0);
  } finally {
    await app.close();
  }
});

test('history store: unpaired pieces expire after 30 days, router and account delete at once', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 90);
    assert.equal((await putPiece(app, router.token, 'events', today, Buffer.from('orphan'), { days: 90 })).status, 200);
    // Simulate an unpaired router whose row is gone but pieces are still stored.
    app.ctx.db.prepare('DELETE FROM routers WHERE id = ?').run(router.id);
    app.advance(29 * DAY);
    dailyTick(app.ctx, app.now);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(router.id).n, 1);
    app.advance(2 * DAY);
    dailyTick(app.ctx, app.now);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(router.id).n, 0);
  } finally {
    await app.close();
  }

  const app2 = await startApp();
  try {
    const router = await pairedRouter(app2, 'owner@example.com');
    const today = dayAt(app2.now);
    await enableStore(app2, router.token, 30);
    assert.equal((await putPiece(app2, router.token, 'events', today, Buffer.from('gone'), { days: 30 })).status, 200);
    const res = await app2.api.post(`/routers/${router.id}/delete`, {});
    assert.equal(res.status, 200);
    assert.equal(app2.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(router.id).n, 0);
    assert.equal((await getPiece(app2, router.token, 'events', today)).status, 401);
  } finally {
    await app2.close();
  }

  const app3 = await startApp();
  try {
    const router = await pairedRouter(app3, 'owner@example.com');
    const today = dayAt(app3.now);
    await enableStore(app3, router.token, 30);
    assert.equal((await putPiece(app3, router.token, 'events', today, Buffer.from('bye'), { days: 30 })).status, 200);
    const res = await app3.api.post('/account/delete', {});
    assert.equal(res.status, 200);
    assert.equal(app3.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(router.id).n, 0);
    assert.equal((await getPiece(app3, router.token, 'events', today)).status, 401);
  } finally {
    await app3.close();
  }
});

function slowPut(base, path, body, headers, midway) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, base);
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: 'PUT',
      headers: { ...headers, 'Content-Length': body.length },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    const split = Math.floor(body.length / 2);
    req.write(body.subarray(0, split));
    Promise.resolve(midway()).then(() => {
      req.end(body.subarray(split));
    }).catch(err => {
      req.destroy();
      reject(err);
    });
  });
}

test('history store: clear during an upload wins and the partial upload is refused', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 30);
    assert.equal((await putPiece(app, router.token, 'events', today, Buffer.from('old'), { days: 30 })).status, 200);

    const body = Buffer.from('x'.repeat(512 * 1024));
    const upload = slowPut(app.base, piecePath('states', today), body, {
      Authorization: `Bearer ${router.token}`,
      'Content-Type': 'application/octet-stream',
      'X-History-Epoch': '1',
      'X-History-Days': '30',
    }, async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      const cleared = await clearStore(app, router.token, { epoch: 5 });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.epoch, 6);
    });
    const result = await upload;
    assert.equal(result.status, 409);
    assert.equal(JSON.parse(result.text).epoch, 6);
    const listed = await listStore(app, router.token);
    assert.equal(listed.data.epoch, 6);
    assert.deepEqual(listed.data.pieces, []);
    assert.equal((await putPiece(app, router.token, 'states', today, Buffer.from('fresh'), { epoch: 6, days: 30 })).status, 200);
  } finally {
    await app.close();
  }
});

test('history store: a cut-off upload leaves the old piece and no temp files', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 30);
    assert.equal((await putPiece(app, router.token, 'events', today, Buffer.from('old-piece'), { days: 30 })).status, 200);
    const body = Buffer.alloc(1024 * 1024, 7);

    await new Promise(resolve => {
      const target = new URL(piecePath('events', today), app.base);
      const req = http.request({
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${router.token}`,
          'Content-Type': 'application/octet-stream',
          'X-History-Epoch': '0',
          'X-History-Days': '30',
          'Content-Length': body.length,
        },
      });
      req.on('error', () => {});
      req.write(body.subarray(0, 512 * 1024));
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 50);
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    assert.equal((await getPiece(app, router.token, 'events', today)).text, 'old-piece');
    const listed = await listStore(app, router.token);
    assert.equal(listed.data.pieces.length, 1);
    assert.equal(listed.data.pieces[0].size, 'old-piece'.length);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(router.id).n, 1);
  } finally {
    await app.close();
  }
});

test('history store: existing database gets the new tables at start, privacy mentions it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ewc-old-db-'));
  try {
    const path = join(dir, 'cloud.db');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, trial_end INTEGER, deleted INTEGER)');
    old.prepare('INSERT INTO users (email, created) VALUES (?, ?)').run('old@example.com', 1);
    old.close();
    const db = openDb(dir);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name);
    assert.ok(tables.includes('history_store'));
    assert.ok(tables.includes('history_pieces'));
    assert.equal(db.prepare('SELECT email FROM users').get().email, 'old@example.com');
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const app = await startApp();
  try {
    const privacy = await app.api.get('/public/js/marketing.js');
    assert.match(privacy.text, /Encrypted history pieces uploaded by the router when history storage is on/);
    assert.match(privacy.text, /7 days on Free and 365 days on Premium/);
    assert.match(privacy.text, /extra history pieces are kept for 14 days/);
  } finally {
    await app.close();
  }
});

test('history store: delete during an upload switches storage off and refuses the upload', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 30);
    assert.equal((await putPiece(app, router.token, 'events', today, Buffer.from('old'), { days: 30 })).status, 200);

    const body = Buffer.from('y'.repeat(512 * 1024));
    const upload = slowPut(app.base, piecePath('states', today), body, {
      Authorization: `Bearer ${router.token}`,
      'Content-Type': 'application/octet-stream',
      'X-History-Epoch': '0',
      'X-History-Days': '30',
    }, async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      const deleted = await deleteStore(app, router.token);
      assert.equal(deleted.status, 200);
    });
    const result = await upload;
    assert.equal(result.status, 409);
    const listed = await listStore(app, router.token);
    assert.equal(listed.data.enabled, false);
    assert.deepEqual(listed.data.pieces, []);
    assert.equal((await getPiece(app, router.token, 'states', today)).status, 404);
    assert.equal((await putPiece(app, router.token, 'states', today, Buffer.from('fresh'), { days: 30 })).status, 409);
  } finally {
    await app.close();
  }
});

test('history store: the list query does not read encrypted bodies', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 30);
    assert.equal((await putPiece(app, router.token, 'events', today, Buffer.from('secret-body'), { days: 30 })).status, 200);
    app.ctx.db.setAuthorizer((action, table, column) =>
      action === 20 && table === 'history_pieces' && column === 'body' ? 1 : 0);
    try {
      const listed = await listStore(app, router.token);
      assert.equal(listed.status, 200);
      assert.equal(listed.data.used, 'secret-body'.length);
    } finally {
      app.ctx.db.setAuthorizer(null);
    }
  } finally {
    await app.close();
  }
});

test('history store: plan limit caps keepDays, cleanup and old-day uploads', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const token = router.token;
    const today = dayAt(app.now);
    await enableStore(app, token, 90);
    let listed = await listStore(app, token);
    assert.equal(listed.data.days, 90);
    assert.equal(listed.data.keepDays, 90);

    // Backfill inside the premium limit stays allowed.
    const twenty = shiftDay(today, -20);
    assert.equal((await putPiece(app, token, 'events', twenty, Buffer.from('old'), { days: 90 })).status, 200);
    const six = shiftDay(today, -6);
    assert.equal((await putPiece(app, token, 'states', six, Buffer.from('keep'), { days: 90 })).status, 200);

    // After the trial and grace, Free caps retention at 7 days.
    const user = app.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get('owner@example.com');
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 30 * DAY, user.id);
    listed = await listStore(app, token);
    assert.equal(listed.data.days, 90);
    assert.equal(listed.data.keepDays, 7);
    dailyTick(app.ctx, app.now);
    listed = await listStore(app, token);
    assert.deepEqual(listed.data.pieces.map(piece => piece.day), [six]);

    // Old days are refused with their own code; inside the limit plus slack is allowed.
    const refused = await putPiece(app, token, 'events', shiftDay(today, -10), Buffer.from('too-old'), { days: 90 });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, 'history_day_expired');
    assert.equal(refused.data.keepDays, 7);
    assert.equal((await putPiece(app, token, 'events', shiftDay(today, -9), Buffer.from('slack'), { days: 90 })).status, 200);
    assert.equal((await putPiece(app, token, 'events', shiftDay(today, -7), Buffer.from('backfill'), { days: 90 })).status, 200);
  } finally {
    await app.close();
  }
});

test('history store: Premium grace keeps the higher limit until it ends', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const token = router.token;
    const today = dayAt(app.now);
    await enableStore(app, token, 90);
    const user = app.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get('owner@example.com');
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 40 * DAY, user.id);
    app.ctx.db.prepare(`INSERT INTO subscriptions (user_id, plan, status, period_end, updated)
      VALUES (?, 'yearly', 'active', ?, ?)`).run(user.id, app.now - 5 * DAY, app.now);
    const old = shiftDay(today, -20);
    assert.equal((await putPiece(app, token, 'events', old, Buffer.from('old'), { days: 90 })).status, 200);
    let listed = await listStore(app, token);
    assert.equal(listed.data.keepDays, 90);
    dailyTick(app.ctx, app.now);
    assert.equal((await listStore(app, token)).data.pieces.length, 1);

    // After the 14-day grace, the yearly account drops to Free retention.
    app.ctx.db.prepare('UPDATE subscriptions SET period_end = ? WHERE user_id = ?').run(app.now - 20 * DAY, user.id);
    listed = await listStore(app, token);
    assert.equal(listed.data.keepDays, 7);
    dailyTick(app.ctx, app.now);
    assert.deepEqual((await listStore(app, token)).data.pieces, []);
  } finally {
    await app.close();
  }
});

test('history store: an upload that ends after the grace period follows the lower limit', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const day = shiftDay(dayAt(app.now), -20);
    await enableStore(app, router.token, 90);
    const user = app.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get('owner@example.com');
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 40 * DAY, user.id);
    app.ctx.db.prepare(`INSERT INTO subscriptions (user_id, plan, status, period_end, updated)
      VALUES (?, 'yearly', 'active', ?, ?)`).run(user.id, app.now - 13 * DAY, app.now);
    const result = await slowPut(app.base, piecePath('events', day), Buffer.alloc(1024, 'x'), {
      Authorization: `Bearer ${router.token}`,
      'Content-Type': 'application/octet-stream',
      'X-History-Epoch': '1',
      'X-History-Days': '90',
    }, async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      app.advance(2 * DAY);
    });
    assert.equal(result.status, 409);
    assert.equal(JSON.parse(result.text).code, 'history_day_expired');
    assert.deepEqual((await listStore(app, router.token)).data.pieces, []);
  } finally {
    await app.close();
  }
});

test('history store: account export lists piece metadata without bodies', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, router.token, 30);
    const body = Buffer.from('secret-history-body');
    const put = await putPiece(app, router.token, 'events', today, body, { days: 30 });
    assert.equal(put.status, 200);
    const exp = await app.api.get('/account/export');
    assert.equal(exp.status, 200);
    const data = JSON.parse(exp.text);
    assert.deepEqual(data.history_pieces, [{
      router_id: router.id, kind: 'events', day: today, size: body.length,
      sha256: put.data.sha256, updated: app.now, epoch: 0,
    }]);
    assert.equal('body' in data.history_pieces[0], false);
    assert.equal(exp.text.includes('secret-history-body'), false);
    assert.equal(exp.text.includes(body.toString('base64')), false);
  } finally {
    await app.close();
  }
});
