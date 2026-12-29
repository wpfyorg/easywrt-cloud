import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startApp, pairedRouter } from './helpers.mjs';

const day = 86400;

async function setup() {
  const app = await startApp();
  const router = await pairedRouter(app, 'owner@example.com');
  const at = app.now;
  const sample = { id: randomUUID(), since: at - day, at, domains: { 'a.example': 3 }, dropped: 1 };
  const call = (path, auth = router.token) => app.api.apiGet(path, auth);
  const put = (changes = {}, auth = router.token) => app.api.request('PUT', '/v1/snapshots', {
    cookie: false, auth, json: { ...sample, ...changes },
  });
  return { app, router, at, sample, call, put };
}

test('status: fails closed and reports a broken database as 503', async () => {
  const app = await startApp();
  try {
    assert.equal((await app.api.apiGet('/v1/status', 'a'.repeat(64))).status, 401);
    assert.equal((await app.api.get('/v1/status')).status, 401);
    const router = await pairedRouter(app, 'owner@example.com');
    const ok = await app.api.apiGet('/v1/status', router.token);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data, { ok: true });
    assert.equal((await app.api.apiGet('/v1/status', 'b'.repeat(64))).status, 401);
    app.ctx.db.exec('DROP TABLE snapshots');
    assert.equal((await app.api.apiGet('/v1/status', router.token)).status, 503);
  } finally {
    await app.close();
  }
});

test('snapshots: bounds payload, counts, timestamps and history range', async () => {
  const { app, at, put, call } = await setup();
  try {
    for (const invalid of [
      { id: 'x' }, { since: at + 1 }, { dropped: -1 }, { domains: [] },
      { domains: { 'bad..example': 1 } }, { domains: { 'a.example': 0 } },
      { at: at - 31 * day }, { at: at + 301 },
      { domains: Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`${i}.example`, 1])) },
    ]) {
      assert.equal((await put(invalid)).status, 400, JSON.stringify(invalid).slice(0, 80));
    }
    assert.equal((await put({ extra: 'a'.repeat(600000) })).status, 413);
    assert.equal((await app.api.request('PUT', '/v1/snapshots', {
      cookie: false, auth: (await pairedRouter(app, 'other@example.com')).token, raw: Buffer.from([0xff]),
      headers: { 'Content-Type': 'application/json' },
    })).status, 400);
    for (const days of ['2', '31', '366']) assert.equal((await call(`/v1/history?days=${days}`)).status, 400);
    for (const days of ['1', '7', '30', '90', '365']) {
      assert.equal((await call(`/v1/history?days=${days}`)).status, 200);
    }
  } finally {
    await app.close();
  }
});

test('snapshots: retries and stale arrivals do not add counts', async () => {
  const { app, at, put, call } = await setup();
  try {
    await put({ at: at - 300, domains: { 'old.example': 9 } });
    const saved = await put();
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data, { ok: true });
    await put();
    await put({ at: at - 100, dropped: 9 });
    await put({ id: randomUUID(), since: at - 2 * day - 60, at: at - day - 60 });
    assert.deepEqual((await call('/v1/history')).data, {
      days: 7, windows: 2, total: 6, dropped: 2, domains: [{ name: 'a.example', queries: 6 }],
    });
    assert.equal((await call('/v1/history?days=1')).data.windows, 1);
    await put({
      domains: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i}.example`, i + 1])),
      id: randomUUID(),
    });
    const result = (await call('/v1/history?days=30')).data;
    assert.equal(result.domains.length, 50);
    assert.equal(result.domains[0].queries, 60);
    assert.equal(result.total, 1836);
  } finally {
    await app.close();
  }
});

test('snapshots: scope changes replace names and totals only on newer timestamps', async () => {
  const { app, at, put, call } = await setup();
  try {
    await put({ at: at - 2 });
    const totals = { scope: 'totals', domains: {}, total: 11, at: at - 1 };
    assert.equal((await put(totals)).status, 200);
    await put({ at: totals.at });
    const history = async () => (await call('/v1/history')).data;
    assert.deepEqual(await history(), { days: 7, windows: 1, total: 11, dropped: 1, domains: [] });
    assert.equal((await put({ scope: 'domains' })).status, 200);
    await put(totals);
    await put({ ...totals, id: randomUUID() });
    assert.deepEqual(await history(), {
      days: 7, windows: 2, total: 14, dropped: 2, domains: [{ name: 'a.example', queries: 3 }],
    });
  } finally {
    await app.close();
  }
});

test('snapshots: totals require an empty map and an explicit nonnegative safe integer', async () => {
  const { app, put } = await setup();
  try {
    const invalid = [
      { scope: 'other' }, { total: 2 }, { scope: 'domains', total: 2 }, { scope: 'totals', total: 2 },
      ...[undefined, -1, 1.5, '1', 2 ** 53].map(total => ({ scope: 'totals', domains: {}, total })),
    ];
    for (const body of invalid) assert.equal((await put(body)).status, 400, JSON.stringify(body));
  } finally {
    await app.close();
  }
});

test('snapshots: zero and positive totals roundtrip without names', async () => {
  for (const total of [0, 42]) {
    const { app, sample, put, call } = await setup();
    try {
      const at = app.now;
      const payload = {
        ...sample, since: at - 2 * day, at: at - day - 10, scope: 'totals', domains: {}, total,
      };
      assert.equal((await put(payload)).status, 200);
      assert.deepEqual((await call('/v1/history')).data, {
        days: 7, windows: 1, total, dropped: 1, domains: [],
      });
    } finally {
      await app.close();
    }
  }
});

test('snapshots: data is scoped per router', async () => {
  const { app, at, put, sample, call, router } = await setup();
  try {
    const other = await pairedRouter(app, 'other@example.com');
    await put({ id: sample.id, at });
    // Same window id from another router lands in its own rows.
    const second = await app.api.request('PUT', '/v1/snapshots', {
      cookie: false, auth: other.token, json: { ...sample, domains: { 'b.example': 5 } },
    });
    assert.equal(second.status, 200);
    assert.deepEqual((await call('/v1/history')).data, {
      days: 7, windows: 1, total: 3, dropped: 1, domains: [{ name: 'a.example', queries: 3 }],
    });
    assert.deepEqual((await call('/v1/history', other.token)).data, {
      days: 7, windows: 1, total: 5, dropped: 1, domains: [{ name: 'b.example', queries: 5 }],
    });
    const history = await app.api.apiGet('/v1/history', router.token);
    assert.equal(history.headers.get('cache-control'), 'no-store');
  } finally {
    await app.close();
  }
});

test('snapshots: dropped counts and uppercase ids are accepted', async () => {
  const { app, at, put } = await setup();
  try {
    const id = randomUUID().toUpperCase();
    assert.equal((await put({ id, at: at - 10, since: at - 20 })).status, 200);
    const row = app.ctx.db.prepare('SELECT id FROM snapshots').get();
    assert.equal(row.id, id.toLowerCase());
    assert.equal((await app.api.apiGet('/v1/status', 'nope')).status, 401);
  } finally {
    await app.close();
  }
});
