import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, pairedRouter, checkin, signIn, resetSent } from './helpers.mjs';
import { minuteTick, hourlyTick } from '../jobs.mjs';
import { deliverPendingAlerts, handleTelegramUpdate } from '../alerts.mjs';

function events(app, kind) {
  return app.ctx.db.prepare('SELECT * FROM alert_events WHERE kind = ? ORDER BY id').all(kind);
}

function addChannel(app, userId, kind, target, verified = 1) {
  app.ctx.db.prepare('INSERT INTO alert_channels (user_id, kind, target, verified) VALUES (?, ?, ?, ?)')
    .run(userId, kind, target, verified);
}

test('alerts: email always, Telegram and Discord for Premium, queued once per hour', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users').get();
    addChannel(app, user.id, 'telegram', '1001');
    addChannel(app, user.id, 'discord', 'https://discord.com/api/webhooks/1/token');
    addChannel(app, user.id, 'telegram', '9999', 0);
    resetSent(app);
    await checkin(app, router.token);
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 1);
    assert.match(app.sent.mail[0].subject, /offline/);
    assert.equal(app.sent.telegram.length, 1);
    assert.equal(app.sent.telegram[0].chatId, '1001');
    assert.equal(app.sent.discord.length, 1);
    assert.equal(app.sent.discord[0].url, 'https://discord.com/api/webhooks/1/token');
    assert.match(app.sent.telegram[0].text, /has not checked in for 5 minutes/);
  } finally {
    await app.close();
  }
});

test('alerts: Free accounts get email only and no Premium alert kinds', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users').get();
    addChannel(app, user.id, 'telegram', '1001');
    addChannel(app, user.id, 'discord', 'https://discord.com/api/webhooks/1/token');
    resetSent(app);
    app.advance(15 * 86400);
    await checkin(app, router.token, { wan: { up: true, last_outage: [app.now - 600, app.now - 300] } });
    assert.equal(events(app, 'wan_down').length, 0);
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 1);
    assert.match(app.sent.mail[0].subject, /offline/);
    assert.equal(app.sent.telegram.length, 0);
    assert.equal(app.sent.discord.length, 0);
    // Recovery is governed by the offline rule and still goes out by email.
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 2);
    assert.match(app.sent.mail[1].subject, /back online/);
    assert.equal(app.sent.telegram.length, 0);
  } finally {
    await app.close();
  }
});

test('alerts: disabled rules stop alerts, including recovery', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users').get();
    const page = await app.api.postForm('/alerts/rules', { wan_down: 'on', high_cpu: 'on' });
    assert.equal(page.status, 303);
    assert.match(page.headers.get('location'), /msg=rules/);
    const rows = app.ctx.db.prepare('SELECT kind, enabled FROM alert_rules WHERE user_id = ? ORDER BY kind').all(user.id);
    assert.equal(rows.find(r => r.kind === 'offline').enabled, 0);
    assert.equal(rows.find(r => r.kind === 'wan_down').enabled, 1);
    resetSent(app);
    await checkin(app, router.token);
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'offline').length, 0);
    assert.equal(app.sent.mail.length, 0);
  } finally {
    await app.close();
  }
});

test('alerts: WAN outage needs at least two minutes and the same outage is reported once', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token, { wan: { up: true, last_outage: [app.now - 600, app.now - 500] } });
    assert.equal(events(app, 'wan_down').length, 0);

    app.advance(60);
    const start = app.now - 300;
    const end = app.now - 120;
    await checkin(app, router.token, { wan: { up: true, last_outage: [start, end] } });
    let list = events(app, 'wan_down');
    assert.equal(list.length, 1);
    assert.equal(list[0].detail, `Internet was down for 3 minutes (ended ${new Date(end * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC).`);

    // Same outage reported again in a later check-in is not repeated.
    app.advance(120);
    await checkin(app, router.token, { wan: { up: true, last_outage: [start, end] } });
    assert.equal(events(app, 'wan_down').length, 1);

    // A different outage after more than an hour is reported.
    app.advance(4000);
    const s2 = app.now - 900;
    const e2 = app.now - 300;
    await checkin(app, router.token, { wan: { up: true, last_outage: [s2, e2] } });
    assert.equal(events(app, 'wan_down').length, 2);

    // Future or malformed windows are ignored.
    app.advance(120);
    await checkin(app, router.token, { wan: { up: true, last_outage: [app.now, app.now + 900] } });
    await checkin(app, router.token).catch(() => {});
    assert.equal(events(app, 'wan_down').length, 2);
  } finally {
    await app.close();
  }
});

test('alerts: sustained CPU, memory, and temperature need ten minutes over the line', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    let now = app.now;
    // Eleven samples one minute apart covering a full ten minutes.
    for (let i = 0; i <= 10; i++) {
      app.setNow(now + i * 60);
      await checkin(app, router.token, { cpu: 95, mem: 40, temp: 50 });
    }
    assert.equal(events(app, 'high_cpu').length, 1);
    assert.equal(events(app, 'high_mem').length, 0);
    assert.equal(events(app, 'high_temp').length, 0);

    // A single dip below the threshold breaks the run.
    app.advance(60);
    await checkin(app, router.token, { cpu: 95, mem: 95, temp: 50 });
    app.advance(60);
    await checkin(app, router.token, { cpu: 95, mem: 50, temp: 95 });
    for (let i = 0; i < 11; i++) {
      app.advance(60);
      await checkin(app, router.token, { cpu: 95, mem: 95, temp: 95 });
    }
    assert.equal(events(app, 'high_mem').length, 1);
    assert.equal(events(app, 'high_temp').length, 1);

    // Already alerted kinds do not repeat within the hour.
    app.advance(60);
    await checkin(app, router.token, { cpu: 96, mem: 96, temp: 96 });
    assert.equal(events(app, 'high_cpu').length, 1);
    assert.equal(events(app, 'high_mem').length, 1);
    assert.equal(events(app, 'high_temp').length, 1);

    // Free accounts do not get these alerts.
    app.advance(15 * 86400);
    for (let i = 0; i <= 12; i++) {
      app.advance(60);
      await checkin(app, router.token, { cpu: 99, mem: 99, temp: 99 });
    }
    assert.equal(events(app, 'high_cpu').length, 1);
    assert.equal(events(app, 'high_mem').length, 1);
    assert.equal(events(app, 'high_temp').length, 1);
  } finally {
    await app.close();
  }
});

test('alerts: Discord webhook tests are rate limited per account', async () => {
  const app = await startApp();
  try {
    await pairedRouter(app, 'owner@example.com');
    resetSent(app);
    for (let i = 0; i < 10; i++) {
      const res = await app.api.postForm('/alerts/discord', { url: 'https://discord.com/api/webhooks/123/abc' });
      assert.match(res.headers.get('location'), /msg=discord/);
    }
    assert.equal(app.sent.discord.length, 10);
    const blocked = await app.api.postForm('/alerts/discord', { url: 'https://discord.com/api/webhooks/123/abc' });
    assert.match(blocked.headers.get('location'), /err=discord_limit/);
    assert.equal(app.sent.discord.length, 10);
  } finally {
    await app.close();
  }
});

test('alerts: unsent events older than 24 hours are dropped so newer ones are sent', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const db = app.ctx.db;
    db.prepare("INSERT INTO alert_events (router_id, kind, at, detail, sent) VALUES (?, 'offline', ?, 'old', 0)")
      .run(router.id, app.now - 25 * 3600);
    db.prepare("INSERT INTO alert_events (router_id, kind, at, detail, sent) VALUES (?, 'offline', ?, 'new', 0)")
      .run(router.id, app.now - 60);
    resetSent(app);
    await deliverPendingAlerts(app.ctx, app.now);
    const rows = db.prepare('SELECT detail, sent FROM alert_events ORDER BY id').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].detail, 'new');
    assert.equal(rows[0].sent, 1);
    assert.equal(app.sent.mail.length, 1);
  } finally {
    await app.close();
  }
});

test('alerts: backup missing fires once until a new backup arrives', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token);
    await app.api.putBinary('/v1/backups', Buffer.from('one'), router.token);
    app.advance(49 * 3600);
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 1);

    // An hour later the same stale backup does not alert again.
    app.advance(3600);
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 1);

    // A successful backup resets the alert; missing it for 48 hours alerts again.
    await app.api.putBinary('/v1/backups', Buffer.from('two'), router.token);
    app.advance(49 * 3600);
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 2);
  } finally {
    await app.close();
  }
});

test('alerts: sustained alerts tolerate jittered sample timestamps', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const base = app.now + 30;
    // Eleven check-ins with jittered gaps, spanning just over ten minutes.
    const offsets = [0, 57, 118, 176, 239, 301, 358, 421, 478, 542, 601];
    for (const offset of offsets) {
      app.setNow(base + offset);
      await checkin(app, router.token, { cpu: 95, mem: 40, temp: 50 });
    }
    assert.equal(events(app, 'high_cpu').length, 1);
  } finally {
    await app.close();
  }
});

test('alerts: backup missing fires when an online router with backups has none in 48 hours', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token);
    // Never backed up: no alert.
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 0);

    await app.api.putBinary('/v1/backups', Buffer.from('old'), router.token);
    // Fresh backup: no alert.
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 0);

    // Move the backup back 49 hours and keep the router online.
    app.advance(49 * 3600);
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(events(app, 'backup_missing').length, 1);

    // Offline routers are left to the offline rule.
    const silent = await pairedRouter(app, 'other@example.com');
    await checkin(app, silent.token);
    await app.api.putBinary('/v1/backups', Buffer.from('old'), silent.token);
    app.advance(49 * 3600);
    await checkin(app, router.token);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM alert_events WHERE kind = ? AND router_id = ?')
      .get('backup_missing', silent.id).n, 0);
  } finally {
    await app.close();
  }
});

test('channels: Telegram link, webhook verification, Discord test and removal', async () => {
  const app = await startApp({ env: { TELEGRAM_BOT_TOKEN: '12345:fake-token', TELEGRAM_BOT_USERNAME: '@EasyWRTAlertsBot' } });
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users').get();

    const start = await app.api.postForm('/alerts/telegram', {});
    assert.equal(start.status, 303);
    assert.match(start.headers.get('location'), /msg=telegram/);
    const pending = app.ctx.db.prepare("SELECT * FROM alert_channels WHERE kind = 'telegram'").get();
    assert.equal(pending.verified, 0);
    assert.match(pending.target, /^[0-9a-f]{64}$/);
    const alertsPage = await app.api.get('/alerts');
    assert.match(alertsPage.text, new RegExp(`https://t\\.me/EasyWRTAlertsBot\\?start=${pending.target}`));

    const secret = app.ctx.telegramWebhookSecret;
    assert.ok(secret);
    const bad = await app.api.postJson('/telegram/webhook/not-the-secret', {
      message: { text: `/start ${pending.target}`, chat: { id: 777 } },
    });
    assert.equal(bad.status, 404);
    const wrongText = await app.api.postJson(`/telegram/webhook/${secret}`, {
      message: { text: 'hello', chat: { id: 777 } },
    });
    assert.equal(wrongText.status, 200);
    assert.equal(app.ctx.db.prepare("SELECT verified FROM alert_channels WHERE kind = 'telegram'").get().verified, 0);

    const ok = await app.api.postJson(`/telegram/webhook/${secret}`, {
      message: { text: `/start ${pending.target}`, chat: { id: 777 } },
    });
    assert.equal(ok.status, 200);
    const verified = app.ctx.db.prepare("SELECT * FROM alert_channels WHERE kind = 'telegram'").get();
    assert.equal(verified.verified, 1);
    assert.equal(verified.target, '777');

    // Unknown token does nothing.
    handleTelegramUpdate(app.ctx, { message: { text: `/start ${'f'.repeat(64)}`, chat: { id: 5 } } });
    assert.equal(app.ctx.db.prepare("SELECT target FROM alert_channels WHERE kind = 'telegram'").get().target, '777');

    // Discord rejects non-webhook URLs and stores a tested webhook.
    for (const url of ['', 'http://discord.com/api/webhooks/1/t', 'https://evil.example/api/webhooks/1/t',
      'https://discord.com/channels/1']) {
      const res = await app.api.postForm('/alerts/discord', { url });
      assert.equal(res.status, 303);
      assert.match(res.headers.get('location'), /err=bad_discord/);
    }
    const good = await app.api.postForm('/alerts/discord', { url: 'https://discord.com/api/webhooks/123/abc' });
    assert.match(good.headers.get('location'), /msg=discord/);
    assert.equal(app.sent.discord.length, 1);
    assert.match(app.sent.discord[0].text, /test message/);
    const channel = app.ctx.db.prepare("SELECT * FROM alert_channels WHERE kind = 'discord'").get();
    assert.equal(channel.verified, 1);

    // Offline alert now reaches both channels.
    resetSent(app);
    await checkin(app, router.token);
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.telegram.length, 1);
    assert.equal(app.sent.telegram[0].chatId, '777');
    assert.equal(app.sent.discord.length, 1);

    // A failing Discord webhook is reported and not saved.
    app.ctx.discord = { send: async () => { throw new Error('bad webhook'); } };
    const failed = await app.api.postForm('/alerts/discord', { url: 'https://discord.com/api/webhooks/9/z' });
    assert.match(failed.headers.get('location'), /err=discord_failed/);

    // Removing a channel stops delivery.
    const removed = await app.api.postForm('/alerts/channel/delete', { kind: 'telegram' });
    assert.match(removed.headers.get('location'), /msg=removed/);
    assert.equal(app.ctx.db.prepare("SELECT count(*) AS n FROM alert_channels WHERE kind = 'telegram'").get().n, 0);
    assert.equal(app.ctx.db.prepare("SELECT count(*) AS n FROM alert_channels WHERE user_id = ?").get(user.id).n, 1);
  } finally {
    await app.close();
  }
});

test('jobs: hourly rollup aggregates complete hours once and prunes old raw samples', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const hour = Math.floor(app.now / 3600) * 3600;
    app.setNow(hour + 60);
    await checkin(app, router.token, { cpu: 10, mem: 20, temp: 30, rx_bps: 100, tx_bps: 50, clients: 4, latency_ms: 10, loss: 0, wan: { up: true } });
    app.setNow(hour + 120);
    await checkin(app, router.token, { cpu: 30, mem: 40, temp: 50, rx_bps: 300, tx_bps: 150, clients: 6, latency_ms: 20, loss: 2, wan: { up: false } });

    // Current hour is incomplete: no rollup yet.
    hourlyTick(app.ctx, hour + 1800);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples_hourly').get().n, 0);

    const later = hour + 3600 + 60;
    hourlyTick(app.ctx, later);
    const rows = app.ctx.db.prepare('SELECT * FROM samples_hourly').all();
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.router_id, router.id);
    assert.equal(row.hour, hour);
    assert.equal(row.cpu_avg, 20);
    assert.equal(row.cpu_max, 30);
    assert.equal(row.mem_max, 40);
    assert.equal(row.temp_max, 50);
    assert.equal(row.rx_bytes, 400 * 60);
    assert.equal(row.tx_bytes, 200 * 60);
    assert.equal(row.clients_max, 6);
    assert.equal(row.latency_avg, 15);
    assert.equal(row.loss_avg, 1);
    assert.equal(row.down_minutes, 1);

    // A second run does not create or rewrite rows; raw samples stay within 7 days.
    hourlyTick(app.ctx, later);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples_hourly').get().n, 1);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples').get().n, 2);
    hourlyTick(app.ctx, later + 8 * 86400);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples').get().n, 0);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples_hourly').get().n, 1);
  } finally {
    await app.close();
  }
});

test('jobs: hourly rollup rolls up stale raw samples before pruning them', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const oldHour = Math.floor((app.now - 10 * 86400) / 3600) * 3600;
    app.ctx.db.prepare(`INSERT INTO samples
        (router_id, at, cpu, mem, temp, rx_bps, tx_bps, clients, latency_ms, loss, wan_up)
      VALUES (?, ?, 50, 40, 30, 100, 50, 1, 10, 0, 1)`).run(router.id, oldHour + 60);
    hourlyTick(app.ctx, app.now);
    const rows = app.ctx.db.prepare('SELECT hour, cpu_avg FROM samples_hourly WHERE router_id = ?').all(router.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].hour, oldHour);
    assert.equal(rows[0].cpu_avg, 50);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples').get().n, 0);
  } finally {
    await app.close();
  }
});

test('jobs: daily retention trims Free data, keeps Premium during the 14-day grace, and purges deleted accounts', async () => {
  const app = await startApp();
  try {
    const { dailyTick } = await import('../jobs.mjs');
    const router = await pairedRouter(app, 'owner@example.com');
    app.api.jar.clear();
    const other = await pairedRouter(app, 'other@example.com');
    const user = app.ctx.db.prepare("SELECT * FROM users WHERE email = 'owner@example.com'").get();
    const sub = app.ctx.db;
    const otherUser = sub.prepare("SELECT * FROM users WHERE email = 'other@example.com'").get();

    // Upload while both trials are active: owner gets 5 backups.
    for (let i = 0; i < 5; i++) await app.api.putBinary('/v1/backups', Buffer.from(`o${i}`), router.token);
    for (let i = 0; i < 3; i++) await app.api.putBinary('/v1/backups', Buffer.from(`t${i}`), other.token);

    // Make "other" a free account long past its trial; "owner" is 3 days past trial (grace).
    const trialEnd = app.now - 3 * 86400;
    sub.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(trialEnd, user.id);
    sub.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 30 * 86400, otherUser.id);

    const old = app.now - 20 * 86400;
    for (const id of [router.id, other.id]) {
      sub.prepare('INSERT INTO samples_hourly (router_id, hour, cpu_avg) VALUES (?, ?, 1)').run(id, old);
      sub.prepare("INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped) VALUES (?, ?, ?, ?, '{}', 0, 0)")
        .run(id, `00000000-0000-4000-8000-00000000000${id}`, old, old);
      sub.prepare("INSERT INTO device_traffic (router_id, mac, hour, rx_bytes, tx_bytes) VALUES (?, 'aa:bb:cc:dd:ee:01', ?, 1, 1)").run(id, old);
      sub.prepare("INSERT INTO devices (router_id, mac, name, first_seen, last_seen) VALUES (?, 'aa:bb:cc:dd:ee:01', 'Old', ?, ?)").run(id, old, old);
    }

    // Sent alert event older than a year goes; unsent stays.
    sub.prepare("INSERT INTO alert_events (router_id, kind, at, detail, sent) VALUES (?, 'high_cpu', ?, 'x', 1)").run(router.id, app.now - 400 * 86400);
    sub.prepare("INSERT INTO alert_events (router_id, kind, at, detail, sent) VALUES (?, 'high_cpu', ?, 'y', 0)").run(router.id, app.now - 400 * 86400);

    dailyTick(app.ctx, app.now);
    const count = (sql, ...args) => sub.prepare(sql).get(...args).n;
    // Owner in grace keeps 20-day old data and all 5 backups.
    assert.equal(count('SELECT count(*) AS n FROM samples_hourly WHERE router_id = ?', router.id), 1);
    assert.equal(count('SELECT count(*) AS n FROM snapshots WHERE router_id = ?', router.id), 1);
    assert.equal(count('SELECT count(*) AS n FROM device_traffic WHERE router_id = ?', router.id), 1);
    assert.equal(count('SELECT count(*) AS n FROM devices WHERE router_id = ?', router.id), 1);
    assert.equal(count('SELECT count(*) AS n FROM backups WHERE router_id = ?', router.id), 5);
    // Free account is trimmed to 7 days and 1 backup.
    assert.equal(count('SELECT count(*) AS n FROM samples_hourly WHERE router_id = ?', other.id), 0);
    assert.equal(count('SELECT count(*) AS n FROM snapshots WHERE router_id = ?', other.id), 0);
    assert.equal(count('SELECT count(*) AS n FROM device_traffic WHERE router_id = ?', other.id), 0);
    assert.equal(count('SELECT count(*) AS n FROM devices WHERE router_id = ?', other.id), 0);
    assert.equal(count('SELECT count(*) AS n FROM backups WHERE router_id = ?', other.id), 1);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM alert_events WHERE sent = 1').get().n, 0);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM alert_events WHERE sent = 0').get().n, 1);

    // After the grace period ends, the owner is trimmed too.
    dailyTick(app.ctx, trialEnd + 15 * 86400);
    assert.equal(count('SELECT count(*) AS n FROM samples_hourly WHERE router_id = ?', router.id), 0);
    assert.equal(count('SELECT count(*) AS n FROM backups WHERE router_id = ?', router.id), 1);

    // Deleted accounts are purged with their routers and files.
    await signIn(app, 'other@example.com');
    const del = await app.api.postForm('/account/delete', {});
    assert.match(del.headers.get('location'), /msg=account_deleted/);
    assert.ok(sub.prepare('SELECT deleted FROM users WHERE email = ?').get('other@example.com').deleted > 0);
    // The next daily run purges the marked account.
    dailyTick(app.ctx, app.now);
    assert.equal(sub.prepare('SELECT count(*) AS n FROM users WHERE email = ?').get('other@example.com').n, 0);
    assert.equal(sub.prepare('SELECT count(*) AS n FROM routers WHERE id = ?').get(other.id).n, 0);
    assert.equal(sub.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(otherUser.id).n, 0);
    assert.equal(sub.prepare('SELECT count(*) AS n FROM backups WHERE router_id = ?').get(other.id).n, 0);
  } finally {
    await app.close();
  }
});
