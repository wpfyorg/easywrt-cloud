import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startApp, pairedRouter, checkin, checkinBody } from './helpers.mjs';
import { validateAction } from '../api.mjs';
import { deliverPendingAlerts } from '../alerts.mjs';

test('check-in: accepts, rate limits to one per 30s, and clamps every field', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const first = await checkin(app, router.token, {
      version: 'v'.repeat(100), cpu: 150, mem: -20, temp: 999, rx_bps: -5, tx_bps: 1e15,
      clients: 999999, latency_ms: 999999, loss: 500, extra: 'ignored', wan: { up: false },
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.plan, 'premium');

    const row = app.ctx.db.prepare('SELECT * FROM samples WHERE router_id = ?').get(router.id);
    assert.equal(row.cpu, 100);
    assert.equal(row.mem, 0);
    assert.equal(row.temp, 150);
    assert.equal(row.rx_bps, 0);
    assert.equal(row.tx_bps, 1e12);
    assert.equal(row.clients, 100000);
    assert.equal(row.latency_ms, 60000);
    assert.equal(row.loss, 100);
    assert.equal(row.wan_up, 0);
    const info = app.ctx.db.prepare('SELECT version, last_seen FROM routers WHERE id = ?').get(router.id);
    assert.equal(info.version.length, 64);
    assert.equal(info.last_seen, app.now);

    const tooSoon = await checkin(app, router.token);
    assert.equal(tooSoon.status, 429);
    app.advance(30);
    assert.equal((await checkin(app, router.token)).status, 200);

    app.advance(30);
    const malformed = await app.api.request('POST', '/v1/checkin', {
      cookie: false, auth: router.token, raw: '{not json', headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(malformed.status, 400);
    app.advance(30);
    const arrayBody = await app.api.request('POST', '/v1/checkin', {
      cookie: false, auth: router.token, raw: '[]', headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(arrayBody.status, 400);
    app.advance(30);
    const huge = await app.api.request('POST', '/v1/checkin', {
      cookie: false, auth: router.token, json: checkinBody({ pad: 'x'.repeat(70000) }),
    });
    assert.equal(huge.status, 413);
  } finally {
    await app.close();
  }
});

test('check-in: first device report is a baseline, later new device queues an alert', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const mac = (n) => `AA:BB:CC:DD:EE:0${n}`;
    await checkin(app, router.token, { devices: [{ mac: mac(1), name: 'Phone', rx: 100, tx: 50 }] });
    let events = app.ctx.db.prepare('SELECT kind FROM alert_events').all();
    assert.equal(events.length, 0);

    app.advance(60);
    await checkin(app, router.token, {
      devices: [
        { mac: mac(1), name: 'Phone', rx: 200, tx: 100 },
        { mac: 'aa:bb:cc:dd:ee:02', name: 'Laptop<script>', rx: 5, tx: 6 },
        { mac: 'not-a-mac', name: 'Bad', rx: 1, tx: 1 },
      ],
    });
    events = app.ctx.db.prepare('SELECT * FROM alert_events').all();
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, 'new_device');
    assert.match(events[0].detail, /Laptop<script> \(aa:bb:cc:dd:ee:02\)/);
    const devices = app.ctx.db.prepare('SELECT * FROM devices WHERE router_id = ? ORDER BY mac').all(router.id);
    assert.equal(devices.length, 2);
    assert.equal(devices[0].name, 'Phone');
    const traffic = app.ctx.db.prepare('SELECT * FROM device_traffic WHERE router_id = ? AND mac = ?')
      .get(router.id, 'aa:bb:cc:dd:ee:01');
    assert.equal(traffic.rx_bytes, 300);
    assert.equal(traffic.tx_bytes, 150);

    // Same device seen again does not alert.
    app.advance(60);
    await checkin(app, router.token, { devices: [{ mac: mac(1), name: '', rx: 1, tx: 1 }] });
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM alert_events').get().n, 1);
  } finally {
    await app.close();
  }
});

test('action validation accepts only the fixed list with bounded arguments', () => {
  assert.deepEqual(validateAction('reboot', {}), { type: 'reboot', args: {} });
  assert.deepEqual(validateAction('wifi_restart', { x: 1 }), { type: 'wifi_restart', args: {} });
  assert.deepEqual(validateAction('speedtest', {}), { type: 'speedtest', args: {} });
  assert.deepEqual(validateAction('adguard_pause', { minutes: 5 }), { type: 'adguard_pause', args: { minutes: 5 } });
  assert.deepEqual(validateAction('adguard_pause', { minutes: 240, client: 'kids' }),
    { type: 'adguard_pause', args: { minutes: 240, client: 'kids' } });
  assert.deepEqual(validateAction('block_device', { mac: 'AA:BB:CC:DD:EE:FF' }),
    { type: 'block_device', args: { mac: 'aa:bb:cc:dd:ee:ff' } });
  for (const [type, input] of [
    ['factory_reset', {}], ['reboot', null], ['reboot', []],
    ['adguard_pause', {}], ['adguard_pause', { minutes: 4 }], ['adguard_pause', { minutes: 241 }],
    ['adguard_pause', { minutes: 10.5 }], ['adguard_pause', { minutes: '10' }],
    ['adguard_pause', { minutes: 10, client: 5 }], ['block_device', { mac: 'zz:bb:cc:dd:ee:ff' }],
    ['unblock_device', {}], ['', {}],
  ].filter(entry => entry.length === 2)) {
    assert.equal(validateAction(type, input), null, `${type} ${JSON.stringify(input)}`);
  }
});

test('actions: queued once, expire after ten minutes, and record results', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const page = await app.api.postForm(`/routers/${router.id}/actions`, { type: 'reboot' });
    assert.equal(page.status, 303);
    assert.match(page.headers.get('location'), /msg=action/);

    // An expired action is never delivered.
    const old = await app.api.postForm(`/routers/${router.id}/actions`, { type: 'speedtest' });
    assert.equal(old.status, 303);
    const rows = app.ctx.db.prepare('SELECT * FROM actions ORDER BY id').all();
    assert.equal(rows.length, 2);
    app.ctx.db.prepare('UPDATE actions SET expires = ? WHERE id = ?').run(app.now - 1, rows[1].id);

    const first = await checkin(app, router.token);
    assert.equal(first.status, 200);
    assert.equal(first.data.next, 60);
    assert.equal(first.data.actions.length, 1);
    assert.equal(first.data.actions[0].type, 'reboot');
    assert.deepEqual(first.data.actions[0].args, {});

    // Sent actions are not delivered twice.
    app.advance(60);
    const second = await checkin(app, router.token, {
      results: [{ id: first.data.actions[0].id, ok: true, detail: 'rebooting' }],
    });
    assert.deepEqual(second.data.actions, []);
    const done = app.ctx.db.prepare('SELECT * FROM actions WHERE id = ?').get(first.data.actions[0].id);
    assert.equal(done.status, 'done');
    assert.equal(done.result, 'rebooting');

    // Results for another router's action are ignored.
    const other = await pairedRouter(app, 'other@example.com');
    await app.api.postForm(`/routers/${other.id}/actions`, { type: 'wifi_restart' });
    const otherAction = app.ctx.db.prepare('SELECT id FROM actions WHERE router_id = ?').get(other.id);
    app.advance(60);
    await checkin(app, router.token, { results: [{ id: otherAction.id, ok: false, detail: 'fake' }] });
    assert.equal(app.ctx.db.prepare('SELECT status FROM actions WHERE id = ?').get(otherAction.id).status, 'pending');

    // Expiry removes pending/sent actions during the minute job.
    app.advance(11 * 60);
    const { minuteTick } = await import('../jobs.mjs');
    await minuteTick(app.ctx, app.now);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM actions WHERE status = ?').get('pending').n, 0);
  } finally {
    await app.close();
  }
});

test('actions: invalid requests redirect with an error and free accounts cannot queue', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    for (const form of [
      { type: 'factory_reset' }, { type: 'adguard_pause', minutes: '3' },
      { type: 'adguard_pause', minutes: 'abc' }, { type: 'block_device', mac: 'nope' },
    ]) {
      const res = await app.api.postForm(`/routers/${router.id}/actions`, form);
      assert.equal(res.status, 303);
      assert.match(res.headers.get('location'), /err=bad_action/, JSON.stringify(form));
    }
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM actions').get().n, 0);

    const pause = await app.api.postForm(`/routers/${router.id}/actions`, {
      type: 'adguard_pause', minutes: '30', client: 'kids-tablet',
    });
    assert.match(pause.headers.get('location'), /msg=action/);
    const row = app.ctx.db.prepare('SELECT * FROM actions').get();
    assert.deepEqual(JSON.parse(row.args), { minutes: 30, client: 'kids-tablet' });

    app.advance(15 * 86400);
    const denied = await app.api.postForm(`/routers/${router.id}/actions`, { type: 'reboot' });
    assert.match(denied.headers.get('location'), /err=premium/);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM actions').get().n, 1);
  } finally {
    await app.close();
  }
});

test('backups: upload, list, download, validate and scope by router', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const other = await pairedRouter(app, 'other@example.com');
    const payload = Buffer.from('EASYWRT-BACKUP-0001-binary');
    const put = await app.api.putBinary('/v1/backups', payload, router.token);
    assert.equal(put.status, 200);
    assert.ok(Number.isInteger(put.data.id));
    const id = put.data.id;

    const file = join(app.dataDir, 'backups', String(router.id), `${id}.ewb`);
    assert.equal(existsSync(file), true);

    const list = await app.api.apiGet('/v1/backups', router.token);
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].id, id);
    assert.equal(list.data[0].size, payload.length);
    assert.equal(list.data[0].at, app.now);
    assert.deepEqual(Object.keys(list.data[0]).sort(), ['at', 'id', 'size']);

    const download = await app.api.apiGet(`/v1/backups/${id}`, router.token);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/octet-stream');
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(download.text, 'utf8'), payload);

    // Another router can neither see nor fetch it.
    assert.equal((await app.api.apiGet(`/v1/backups/${id}`, other.token)).status, 404);
    assert.deepEqual((await app.api.apiGet('/v1/backups', other.token)).data, []);
    assert.equal((await app.api.apiGet(`/v1/backups/${id}`, 'c'.repeat(64))).status, 401);
    assert.equal((await app.api.apiGet('/v1/backups', 'c'.repeat(64))).status, 401);

    // Content type, emptiness, size and auth checks.
    const wrongType = await app.api.request('PUT', '/v1/backups', {
      cookie: false, auth: router.token, raw: payload, headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(wrongType.status, 415);
    const empty = await app.api.putBinary('/v1/backups', Buffer.alloc(0), router.token);
    assert.equal(empty.status, 400);
    const big = await app.api.putBinary('/v1/backups', Buffer.alloc(2 * 1024 * 1024 + 1, 1), router.token);
    assert.equal(big.status, 413);
    const noAuth = await app.api.request('PUT', '/v1/backups', {
      cookie: false, raw: payload, headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(noAuth.status, 401);
    assert.equal((await app.api.apiGet('/v1/backups/999999', router.token)).status, 404);
    assert.equal((await app.api.apiGet('/v1/backups/abc', router.token)).status, 404);
  } finally {
    await app.close();
  }
});

test('backups: retention follows the plan limit', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    // During the trial the account is Premium: keep 30, trim the oldest file.
    for (let i = 0; i < 31; i++) {
      assert.equal((await app.api.putBinary('/v1/backups', Buffer.from(`v${i}`), router.token)).status, 200);
    }
    let rows = app.ctx.db.prepare('SELECT id FROM backups WHERE router_id = ? ORDER BY id').all(router.id);
    assert.equal(rows.length, 30);
    assert.equal(rows[0].id, 2);
    assert.equal(existsSync(join(app.dataDir, 'backups', String(router.id), '1.ewb')), false);
    assert.equal(existsSync(join(app.dataDir, 'backups', String(router.id), '2.ewb')), true);

    // After the trial and grace the Free limit of one applies.
    app.advance(30 * 86400);
    for (let i = 0; i < 2; i++) {
      assert.equal((await app.api.putBinary('/v1/backups', Buffer.from(`free-${i}`), router.token)).status, 200);
    }
    rows = app.ctx.db.prepare('SELECT id FROM backups WHERE router_id = ?').all(router.id);
    assert.equal(rows.length, 1);
    const list = await app.api.apiGet('/v1/backups', router.token);
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].size, 'free-1'.length);
  } finally {
    await app.close();
  }
});

test('backups: the 14-day grace period keeps the Premium backup limit', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users').get();
    // Trial ended 3 days ago: Premium is over, but the grace period still applies.
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 3 * 86400, user.id);
    for (let i = 0; i < 3; i++) {
      assert.equal((await app.api.putBinary('/v1/backups', Buffer.from(`g${i}`), router.token)).status, 200);
    }
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM backups WHERE router_id = ?').get(router.id).n, 3);
  } finally {
    await app.close();
  }
});

test('pairing and pairing poll enforce body size and start rate limit', async () => {
  const app = await startApp();
  try {
    const huge = await app.api.request('POST', '/v1/pair', {
      cookie: false, raw: JSON.stringify({ model: 'x'.repeat(5000) }), headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(huge.status, 413);
    // The oversized attempt still counts toward the ten starts per hour.
    for (let i = 0; i < 9; i++) {
      const res = await app.api.postJson('/v1/pair', { model: `m${i}` });
      assert.equal(res.status, 200);
    }
    const limited = await app.api.postJson('/v1/pair', { model: 'm10' });
    assert.equal(limited.status, 429);
    assert.deepEqual(limited.data, { ok: false });
    assert.equal((await app.api.postJson('/v1/pair/poll', { poll: 'bad' })).status, 400);
    assert.equal((await app.api.postJson('/v1/pair/poll', { poll: 'a'.repeat(64) })).status, 404);
  } finally {
    await app.close();
  }
});

test('offline alert is queued and stays queued when mail fails', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    app.ctx.mail = { send: async () => { throw new Error('mail down'); } };
    await checkin(app, router.token);
    app.advance(6 * 60);
    const { minuteTick } = await import('../jobs.mjs');
    await minuteTick(app.ctx, app.now);
    const event = app.ctx.db.prepare("SELECT * FROM alert_events WHERE kind = 'offline'").get();
    assert.ok(event);
    assert.equal(event.sent, 0);
    await deliverPendingAlerts(app.ctx, app.now);
    assert.equal(app.ctx.db.prepare('SELECT sent FROM alert_events WHERE id = ?').get(event.id).sent, 0);
  } finally {
    await app.close();
  }
});
