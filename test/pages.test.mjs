import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startApp, client, pairedRouter, pairRouter, signIn, checkin } from './helpers.mjs';
import { get, run } from '../db.mjs';

const EXPIRED_LINK = '/login?error=link';

function lastLink(app) {
  const url = new URL(/(http:\/\/\S+)/.exec(app.sent.mail.at(-1).text)[1]);
  return url.pathname + url.search;
}

async function loginWith(app, c, email, next) {
  const res = await c.post('/login', next ? { email, next } : { email });
  assert.equal(res.status, 200, `login for ${email}`);
  return c.get(lastLink(app));
}

const endTrial = app => app.ctx.db.prepare('UPDATE users SET trial_end = ?').run(app.now - 1);

test('site: every page serves the app shell with security headers and working assets', async () => {
  const app = await startApp();
  try {
    for (const path of ['/', '/pricing', '/community', '/self-host', '/security', '/faq', '/terms', '/privacy', '/login',
      '/pair?code=ABCD-EFGH', '/app/overview', '/app/routers', '/app/routers/12', '/app/account', '/pricing/']) {
      const res = await app.api.get(path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /^text\/html/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    const page = await app.api.get('/');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const csp = page.headers.get('content-security-policy');
    for (const rule of [/default-src 'self'/, /script-src 'self'(;|$)/, /style-src 'self'(;|$)/, /frame-ancestors 'none'/]) assert.match(csp, rule);
    assert.doesNotMatch(page.text, /<script(?![^>]*\ssrc=)/, 'no inline scripts');
    assert.doesNotMatch(page.text, /\son[a-z]+=/i, 'no inline event handlers');
    assert.doesNotMatch(page.text, /__VERSION__/);

    const assets = [...page.text.matchAll(/(?:src|href)="(\/public\/[^"]+)"/g)].map(match => match[1]);
    assert.ok(assets.length >= 5);
    for (const path of assets) assert.equal((await app.api.get(path)).status, 200, path);

    // Pictures and fonts named in scripts and styles exist too.
    const read = name => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
    const sources = ['js/core.js', 'js/console.js', 'js/app.js', 'js/auth.js', 'js/marketing.js'].map(read).join('\n');
    const pictures = new Set([...sources.matchAll(/\/public\/[\w./-]+\.(?:png|svg|woff2)/g)].map(match => match[0]));
    assert.ok(pictures.size > 0);
    for (const path of pictures) assert.equal((await app.api.get(path)).status, 200, path);

    const missing = await app.api.get('/no-such-page');
    assert.equal(missing.status, 404);
    for (const path of ['/public/../server.mjs', '/public/%2e%2e/server.mjs', '/public/.env', '/server.mjs', '/public/js/nope.js']) {
      const res = await app.api.get(path);
      assert.equal(res.status, 404, path);
      assert.doesNotMatch(res.text, /createHttpServer/);
    }
  } finally {
    await app.close();
  }
});

test('site: HEAD answers like GET without a body, and other methods are refused', async () => {
  const app = await startApp();
  try {
    const head = await app.api.request('HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    assert.equal((await app.api.request('HEAD', '/healthz')).status, 200);
    assert.equal((await app.api.request('POST', '/pricing', { json: {} })).status, 405);
    assert.equal((await app.api.request('DELETE', '/app-api/state')).status, 405);
  } finally {
    await app.close();
  }
});

test('site: addresses from before the console moved still work', async () => {
  const app = await startApp();
  try {
    for (const [from, to] of [['/routers', '/app/routers'], ['/routers/7', '/app/routers/7'], ['/alerts', '/app/alerts'],
      ['/billing', '/app/billing'], ['/account', '/app/account']]) {
      const res = await app.api.get(from);
      assert.equal(res.status, 301, from);
      assert.equal(res.headers.get('location'), to);
    }
  } finally {
    await app.close();
  }
});

test('api: changes need the page origin, a session and a sane body', async () => {
  const app = await startApp();
  try {
    for (const headers of [{}, { Origin: 'https://evil.example' }, { Origin: 'null' }]) {
      const res = await app.api.request('POST', '/app-api/login', { json: { email: 'a@example.com' }, headers });
      assert.equal(res.status, 403, JSON.stringify(headers));
    }
    assert.equal(app.sent.mail.length, 0);
    assert.deepEqual((await app.api.app('/state')).data, { ok: true, account: null });
    for (const path of ['/dns', '/pair?code=A', '/portal', '/routers/1/metrics']) {
      assert.equal((await app.api.app(path)).status, 401, path);
    }
    for (const path of ['/pair', '/routers/1/delete', '/alerts/rules', '/checkout', '/account/delete']) {
      assert.equal((await app.api.post(path, {})).status, 401, path);
    }
    assert.equal((await app.api.post('/login', { email: `${'a'.repeat(9000)}@example.com` })).status, 413);
    for (const raw of ['{', '[]', '"x"', 'null']) {
      const res = await app.api.request('POST', '/app-api/login', { raw, headers: { Origin: app.base } });
      assert.equal(res.status, 400, raw);
    }
    await signIn(app, 'owner@example.com');
    assert.equal((await app.api.app('/nope')).status, 404);
    assert.equal((await app.api.post('/state', {})).status, 404);
  } finally {
    await app.close();
  }
});

test('login: magic link is single use, keeps a safe next address and ends with sign-out', async () => {
  const app = await startApp();
  try {
    const invalid = await app.api.post('/login', { email: 'not-an-email' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, 'bad_email');
    assert.equal(app.sent.mail.length, 0);

    const verified = await loginWith(app, app.api, 'Owner@Example.com', '/app/billing');
    assert.equal(verified.status, 303);
    assert.equal(verified.headers.get('location'), '/app/billing');
    assert.equal(app.sent.mail[0].to, 'owner@example.com');
    const cookie = verified.headers.getSetCookie()[0];
    assert.match(cookie, /^sid=[0-9a-f]{64}; /);
    for (const flag of [/HttpOnly/, /Secure/, /SameSite=Lax/]) assert.match(cookie, flag);
    assert.equal((await app.api.get(lastLink(app))).headers.get('location'), EXPIRED_LINK, 'a link works once');

    for (const [i, next] of ['//evil.example/steal', 'https://evil.example', '/\\evil.example', '//evil.example/pair'].entries()) {
      const res = await loginWith(app, client(app.base), `evil${i}@example.com`, next);
      assert.equal(res.headers.get('location'), '/app/overview', next);
    }

    assert.equal((await app.api.app('/state')).data.account.email, 'owner@example.com');
    const sid = app.api.jar.get('sid');
    assert.equal((await app.api.post('/logout', {})).status, 200);
    assert.equal(app.api.jar.has('sid'), false);
    app.api.jar.set('sid', sid);
    assert.equal((await app.api.app('/state')).data.account, null, 'the old session is dead');
  } finally {
    await app.close();
  }
});

test('login: expired and forged links, deleted accounts and mail failures are reported', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    await c.post('/login', { email: 'slow@example.com' });
    app.advance(16 * 60);
    for (const path of [lastLink(app), '/login/verify', '/login/verify?token=deadbeef', `/login/verify?token=${'a'.repeat(64)}`]) {
      const res = await c.get(path);
      assert.equal(res.status, 303, path);
      assert.equal(res.headers.get('location'), EXPIRED_LINK);
      assert.equal(c.jar.has('sid'), false);
    }
    await signIn(app, 'gone@example.com');
    assert.equal((await app.api.post('/account/delete', {})).status, 200);
    assert.equal((await app.api.app('/state')).data.account, null);
    const sent = app.sent.mail.length;
    const relog = await c.post('/login', { email: 'gone@example.com' });
    assert.equal(relog.status, 403);
    assert.equal(relog.data.code, 'deleted');
    assert.equal(app.sent.mail.length, sent);
  } finally {
    await app.close();
  }
  const broken = await startApp({ mailFails: true });
  try {
    const res = await broken.api.post('/login', { email: 'user@example.com' });
    assert.equal(res.status, 503);
    assert.equal(res.data.code, 'mail');
    assert.equal(broken.ctx.db.prepare('SELECT count(*) AS n FROM login_tokens').get().n, 0);
  } finally {
    await broken.close();
  }
});

test('login: limits one email to 5 and one address to 20 requests per hour', async () => {
  const app = await startApp();
  try {
    const status = async email => (await app.api.post('/login', { email })).status;
    for (let i = 0; i < 5; i++) assert.equal(await status('burst@example.com'), 200);
    assert.equal(await status('burst@example.com'), 429);
    for (let i = 0; i < 14; i++) assert.equal(await status(`more${i}@example.com`), 200, `extra ${i}`);
    assert.equal(await status('second@example.com'), 429);
  } finally {
    await app.close();
  }
});

test('pairing: the code survives sign-in, and the chosen name reaches the router', async () => {
  const app = await startApp();
  try {
    const start = await pairRouter(app, null, { model: 'Xiaomi AX3000T' });
    const c = client(app.base);
    const verified = await loginWith(app, c, 'new@example.com', `/pair?code=${start.code}`);
    assert.equal(verified.headers.get('location'), `/pair?code=${start.code}`);
    assert.equal((await c.app(`/pair?code=${start.code}`)).data.model, 'Xiaomi AX3000T');
    assert.equal((await c.post('/pair', { code: start.code, name: 'Home' })).status, 200);
    const again = await c.post('/pair', { code: start.code });
    assert.equal(again.data.code, 'bad_code');
    const polled = await app.api.postJson('/v1/pair/poll', { poll: start.poll });
    assert.equal(polled.data.status, 'ok');
    const { data } = await c.app('/state');
    assert.deepEqual(data.routers.map(r => [r.name, r.model, r.online]), [['Home', 'Xiaomi AX3000T', false]]);
  } finally {
    await app.close();
  }
});

test('pairing: checking and approving codes share one limit', async () => {
  const app = await startApp();
  try {
    await signIn(app, 'owner@example.com');
    for (let i = 0; i < 15; i++) {
      assert.equal((await app.api.app('/pair?code=ZZZZ-ZZZZ')).status, 400);
      assert.equal((await app.api.post('/pair', { code: 'ZZZZ-ZZZZ' })).status, 400);
    }
    assert.equal((await app.api.app('/pair?code=ZZZZ-ZZZZ')).status, 429);
    assert.equal((await app.api.post('/pair', { code: 'ZZZZ-ZZZZ' })).status, 429);
  } finally {
    await app.close();
  }
});

test('console: state reports the latest reading, and a router can be renamed and removed', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token, { uptime: 4242, devices: [{ mac: 'AA:BB:CC:DD:EE:01', name: 'Phone', rx: 10, tx: 20 }] });
    const { data } = await app.api.app('/state');
    const [shown] = data.routers;
    assert.deepEqual([shown.online, shown.uptime, shown.cpu, shown.temp, shown.clients, shown.wan_up], [true, 4242, 12.5, 51, 3, true]);
    assert.equal(data.devices[0].name, 'Phone');
    assert.equal(data.plan.routers, 5);
    assert.equal(JSON.stringify(data).includes('hash'), false);
    app.advance(5 * 60);
    assert.equal((await app.api.app('/state')).data.routers[0].online, false);

    assert.equal((await app.api.post(`/routers/${router.id}/rename`, { name: '   ' })).data.code, 'bad_name');
    assert.equal((await app.api.post(`/routers/${router.id}/rename`, { name: 'R'.repeat(200) })).status, 200);
    assert.equal((await app.api.app('/state')).data.routers[0].name.length, 64);
    assert.equal((await app.api.post(`/routers/${router.id}/delete`, {})).status, 200);
    assert.deepEqual((await app.api.app('/state')).data.routers, []);
    assert.equal((await checkin(app, router.token)).status, 401);
  } finally {
    await app.close();
  }
});

test('metrics: ranges follow the plan and hourly traffic becomes Mbps once', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const metrics = async range => (await app.api.app(`/routers/${router.id}/metrics?range=${range}`)).data;
    // 45,000,000 bytes per hour = 100,000 bits per second = 0.1 Mbps.
    app.ctx.db.prepare('INSERT INTO samples_hourly (router_id, hour, rx_bytes, tx_bytes) VALUES (?, ?, ?, ?)')
      .run(router.id, Math.floor(app.now / 3600) * 3600, 45000000, 4500000);
    const week = await metrics('7d');
    assert.deepEqual([week.points[0].down, week.points[0].up], [0.1, 0.01]);
    assert.equal((await metrics('1y')).days, 365);
    assert.equal((await metrics('999d')).days, 1);
    await checkin(app, router.token, { rx_bps: 125000, tx_bps: 12500 });
    const day = await metrics('24h');
    assert.deepEqual([day.points[0].down, day.points[0].up, day.points[0].latency], [1, 0.1, 12]);
    endTrial(app);
    assert.equal((await metrics('1y')).days, 7);
  } finally {
    await app.close();
  }
});

test('dns: totals follow the selected range and router, capped by plan', async () => {
  const app = await startApp();
  try {
    const first = await pairedRouter(app, 'owner@example.com');
    const second = await pairedRouter(app, 'owner@example.com');
    const add = (router, n, days, domains, total) => {
      const at = app.now - days * 86400;
      app.ctx.db.prepare('INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped) VALUES (?, ?, ?, ?, ?, ?, 0)')
        .run(router.id, `00000000-0000-4000-8000-00000000000${n}`, at, at, domains, total);
    };
    add(first, 1, 5, '{"example.com":7}', 7);
    add(first, 2, 20, '{"example.com":3}', 3);
    add(second, 3, 2, '{"scope":"totals"}', 40);
    const dns = async query => (await app.api.app(`/dns?${query}`)).data;
    assert.equal((await dns('range=24h')).total, 0);
    const week = await dns('range=7d');
    assert.equal(week.total, 47);
    assert.deepEqual(week.domains.map(d => [d.name, d.queries]), [['example.com', 7]], 'totals-only uploads name no domains');
    assert.equal(week.series.reduce((sum, point) => sum + point.total, 0), 47);
    assert.equal((await dns(`range=30d&router=${first.id}`)).total, 10);
    endTrial(app);
    assert.equal((await dns(`range=30d&router=${first.id}`)).total, 7);
  } finally {
    await app.close();
  }
});

test('isolation: another account cannot see or change your data', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'alice@example.com');
    const at = app.now;
    app.ctx.db.prepare("INSERT INTO alert_events (router_id, kind, at, detail) VALUES (?, 'high_cpu', ?, 'x')").run(a.id, at);
    app.ctx.db.prepare(`INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped)
      VALUES (?, '00000000-0000-4000-8000-000000000001', ?, ?, '{"private.example":7}', 7, 0)`).run(a.id, at, at);
    app.ctx.db.prepare('INSERT INTO backups (router_id, at, size, sha256) VALUES (?, ?, 10, ?)').run(a.id, at, 'x');
    const bob = client(app.base);
    await loginWith(app, bob, 'bob@example.com');
    assert.equal((await bob.app(`/routers/${a.id}/metrics`)).status, 404);
    for (const [action, body] of [['rename', { name: 'Mine' }], ['delete', {}], ['actions', { type: 'reboot' }], ['reporting', { paused: true }]]) {
      assert.equal((await bob.post(`/routers/${a.id}/${action}`, body)).status, 404, action);
    }
    const state = (await bob.app('/state')).data;
    for (const key of ['routers', 'devices', 'backups', 'alerts', 'actions']) assert.deepEqual(state[key], [], key);
    for (const query of ['range=7d', `range=7d&router=${a.id}`]) assert.equal((await bob.app(`/dns?${query}`)).data.total, 0);
    const event = app.ctx.db.prepare('SELECT id FROM alert_events').get().id;
    await bob.post('/alerts/resolve', { id: event });
    await bob.post('/alerts/resolve', { all: true });
    assert.equal(app.ctx.db.prepare('SELECT resolved FROM alert_events').get().resolved, null);
    assert.deepEqual(JSON.parse((await bob.get('/account/export')).text).routers, []);
    const alice = (await app.api.app('/state')).data;
    assert.deepEqual([alice.routers.length, alice.alerts.length, alice.backups.length], [1, 1, 1]);
  } finally {
    await app.close();
  }
});

test('account: export includes user data without secrets', async () => {
  const app = await startApp();
  try {
    assert.equal((await app.api.get('/account/export')).headers.get('location'), '/login?next=/app/account');
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token, { devices: [{ mac: 'AA:BB:CC:DD:EE:05', name: 'Phone', rx: 5, tx: 2 }] });
    await app.api.post(`/routers/${router.id}/actions`, { type: 'reboot' });
    await app.api.post('/alerts/telegram', {});
    const tokenHash = app.ctx.db.prepare('SELECT token_hash FROM routers').get().token_hash;
    const exp = await app.api.get('/account/export');
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get('content-disposition'), /attachment; filename="easywrt-cloud-export.json"/);
    const data = JSON.parse(exp.text);
    assert.equal(data.user.email, 'owner@example.com');
    assert.equal(data.devices[0].name, 'Phone');
    assert.equal(data.samples.length, 1);
    assert.equal(data.actions[0].type, 'reboot');
    assert.equal(data.alert_channels[0].kind, 'telegram');
    for (const secret of [tokenHash, router.token, app.api.jar.get('sid'), 'token_hash', '"hash"']) {
      assert.equal(exp.text.includes(secret), false);
    }
  } finally {
    await app.close();
  }
});

test('billing: a portal that gives no link is an error, not an empty redirect', async () => {
  for (const portal of [async () => null, async () => { throw new Error('down'); }]) {
    const app = await startApp({ dodo: { checkout: async () => null, portal } });
    try {
      await pairedRouter(app, 'portal@example.com');
      const { id } = get(app.ctx.db, 'SELECT id FROM users WHERE email = ?', 'portal@example.com');
      run(app.ctx.db, `INSERT INTO subscriptions (user_id, plan, status, dodo_customer, updated) VALUES (?, 'monthly', 'active', 'cus_1', 0)`, id);
      const res = await app.api.app('/portal');
      assert.equal(res.status, 503);
      assert.equal(res.data.url, undefined);
    } finally {
      await app.close();
    }
  }
});

test('billing: only configured plans can be bought', async () => {
  const off = await startApp({ products: { monthly: null, yearly: null, lifetime: null } });
  const on = await startApp();
  try {
    await pairedRouter(off, 'free@example.com');
    const { plan } = (await off.api.app('/state')).data;
    assert.deepEqual([plan.label, plan.checkout, plan.portal], ['Trial', [], false]);
    assert.equal((await off.api.post('/checkout', { plan: 'monthly' })).status, 503);
    assert.equal(off.sent.dodo.length, 0);
    assert.equal((await off.api.app('/portal')).status, 404);
    await pairedRouter(on, 'paid@example.com');
    assert.deepEqual((await on.api.app('/state')).data.plan.checkout, ['monthly', 'yearly', 'lifetime']);
  } finally {
    await off.close();
    await on.close();
  }
});

test('logs contain only method, path, status and duration', async () => {
  const lines = [];
  const app = await startApp({ overrides: { log: line => lines.push(line) } });
  try {
    await app.api.get('/login/verify?token=supersecrettokenvalue');
    await app.api.post('/login', { email: 'secret@example.com' });
    assert.match(lines[0], /^GET \/login\/verify 303 \d+ms$/);
    assert.match(lines[1], /^POST \/app-api\/login 200 \d+ms$/);
    for (const line of lines) assert.doesNotMatch(line, /supersecret|secret@/);
  } finally {
    await app.close();
  }
});
