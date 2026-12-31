import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../db.mjs';
import { isPremium } from '../billing.mjs';
import { minuteTick } from '../jobs.mjs';
import { startApp, pairedRouter, signIn, checkin } from './helpers.mjs';

const UUID = '00000000-0000-4000-8000-000000000001';
const count = (app, table) => app.ctx.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

test('community testing: signing in grants Premium that outlasts the testing period', async () => {
  const app = await startApp({ env: { COMMUNITY_TESTING: '1' } });
  try {
    await pairedRouter(app, 'tester@example.com');
    const { account, plan } = (await app.api.app('/state')).data;
    assert.equal(account.tester, true);
    assert.deepEqual([plan.label, plan.routers, plan.trial_end], ['Community tester', 5, null]);
    assert.equal((await app.api.post('/checkout', { plan: 'lifetime' })).data.code, 'lifetime');
    assert.equal(app.sent.dodo.length, 0);

    app.ctx.communityTesting = false;
    app.advance(5 * 365 * 86400);
    const user = app.ctx.db.prepare('SELECT * FROM users').get();
    assert.equal(isPremium(app.ctx, user, app.now), true);
    app.api.jar.clear();
    await signIn(app, 'tester@example.com');
    assert.equal((await app.api.app('/state')).data.account.tester, true);
    app.api.jar.clear();
    await signIn(app, 'late@example.com');
    assert.equal((await app.api.app('/state')).data.account.tester, false);
  } finally {
    await app.close();
  }
});

test('database: a file from the first release gains the new columns and keeps its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ewc-old-'));
  const file = join(dir, 'cloud.db');
  openDb(dir).close();
  const old = new DatabaseSync(file);
  for (const [table, column] of [['users', 'tester'], ['pairings', 'name'], ['routers', 'paused'], ['routers', 'uptime'], ['alert_events', 'resolved']]) {
    old.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  old.exec("INSERT INTO users (email, created) VALUES ('first@example.com', 1)");
  old.exec("INSERT INTO routers (user_id, token_hash, created) VALUES (1, 'h', 1)");
  old.close();
  for (let i = 0; i < 2; i++) {
    const db = openDb(dir);
    assert.deepEqual({ ...db.prepare('SELECT email, tester FROM users').get() }, { email: 'first@example.com', tester: 0 });
    assert.deepEqual({ ...db.prepare('SELECT paused, uptime FROM routers').get() }, { paused: 0, uptime: null });
    db.close();
  }
});

test('alerts: can be resolved by hand, and offline alerts resolve when the router returns', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token);
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    const open = async () => (await app.api.app('/state')).data.alerts.filter(a => !a.resolved);
    assert.deepEqual((await open()).map(a => a.kind), ['offline']);
    await checkin(app, router.token);
    assert.deepEqual(await open(), []);

    for (const kind of ['high_cpu', 'high_temp']) {
      app.ctx.db.prepare("INSERT INTO alert_events (router_id, kind, at, detail) VALUES (?, ?, ?, 'x')").run(router.id, kind, app.now);
    }
    const [first] = await open();
    assert.equal((await app.api.post('/alerts/resolve', {})).status, 400);
    await app.api.post('/alerts/resolve', { id: first.id });
    assert.equal((await open()).length, 1);
    await app.api.post('/alerts/resolve', { all: true });
    assert.equal((await open()).length, 0);
  } finally {
    await app.close();
  }
});

test('alerts: rules change one at a time and reject anything unknown', async () => {
  const app = await startApp();
  try {
    await signIn(app, 'owner@example.com');
    const before = (await app.api.app('/state')).data.rules;
    for (const body of [{}, { nope: true }, { offline: 'on' }, { offline: false, nope: true }]) {
      assert.equal((await app.api.post('/alerts/rules', body)).data.code, 'bad_rule', JSON.stringify(body));
    }
    await app.api.post('/alerts/rules', { offline: false });
    assert.deepEqual((await app.api.app('/state')).data.rules, { ...before, offline: false });
  } finally {
    await app.close();
  }
});

test('paused reporting drops readings but keeps check-ins and actions', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const pause = paused => app.api.post(`/routers/${router.id}/reporting`, { paused });
    assert.equal((await pause('yes')).status, 400);
    assert.equal((await pause(true)).status, 200);
    await app.api.post(`/routers/${router.id}/actions`, { type: 'backup' });
    const reply = await checkin(app, router.token, { devices: [{ mac: 'AA:BB:CC:DD:EE:01', name: 'Phone', rx: 1, tx: 1 }] });
    assert.deepEqual(reply.data.actions.map(a => a.type), ['backup']);
    const put = (path, json) => app.api.request('PUT', path, { cookie: false, auth: router.token, json });
    const snapshot = { id: UUID, since: app.now - 60, at: app.now, domains: { 'example.com': 2 }, dropped: 0 };
    const usage = { period: '2027-01-01', segment: UUID, at: app.now, rx: 5, tx: 6 };
    assert.equal((await put('/v1/snapshots', snapshot)).status, 200);
    assert.equal((await put('/v1/usage', usage)).status, 200);
    for (const table of ['samples', 'devices', 'snapshots', 'usage']) assert.equal(count(app, table), 0, table);
    const [shown] = (await app.api.app('/state')).data.routers;
    assert.deepEqual([shown.online, shown.paused], [true, true]);
    await pause(false);
    app.advance(60);
    await checkin(app, router.token);
    assert.equal((await put('/v1/snapshots', snapshot)).status, 200);
    assert.deepEqual([count(app, 'samples'), count(app, 'snapshots')], [1, 1]);
  } finally {
    await app.close();
  }
});

test('usage: segments add up, stale uploads lose, and bad input is refused', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const other = await pairedRouter(app, 'owner@example.com');
    const put = (body, auth = router.token) => app.api.request('PUT', '/v1/usage', { cookie: false, auth, json: body });
    const get = (query, auth = router.token) => app.api.apiGet(`/v1/usage?${query}`, auth);
    const base = { period: '2027-01-01', segment: UUID, at: app.now, rx: 100, tx: 10 };
    const second = UUID.replace(/1$/, '2');
    assert.equal((await put(base)).status, 200);
    assert.equal((await put({ ...base, at: app.now - 60, rx: 1 })).status, 200);
    assert.equal((await put({ ...base, segment: second, rx: 50, tx: 5 })).status, 200);
    assert.deepEqual((await get('period=2027-01-01')).data, { period: '2027-01-01', segments: 2, rx: 150, tx: 15 });
    assert.deepEqual((await get(`period=2027-01-01&exclude=${second}`)).data, { period: '2027-01-01', segments: 1, rx: 100, tx: 10 });
    assert.equal((await get('period=2027-01-01', other.token)).data.segments, 0);
    for (const bad of [{ ...base, rx: -1 }, { ...base, rx: 1.5 }, { ...base, period: 'x' }, { ...base, segment: 'x' },
      { ...base, at: app.now + 301 }, { ...base, at: app.now - 41 * 86400 }, { ...base, extra: 1 }, {}]) {
      assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await get('period=x')).status, 400);
    assert.equal((await put(base, 'f'.repeat(64))).status, 401);
    await app.api.post(`/routers/${router.id}/delete`, {});
    assert.equal(count(app, 'usage'), 0);
  } finally {
    await app.close();
  }
});
