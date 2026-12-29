import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { startApp, signIn, pairedRouter, checkin } from './helpers.mjs';
import { keepsPremiumData } from '../billing.mjs';

test('logs never include the Telegram webhook secret or query strings', async () => {
  const lines = [];
  const app = await startApp({
    env: { TELEGRAM_BOT_TOKEN: '12345:fake-token' },
    overrides: { log: line => lines.push(line) },
  });
  try {
    const secret = app.ctx.telegramWebhookSecret;
    const res = await app.api.request('POST', `/telegram/webhook/${secret}?token=leak`, {
      cookie: false, json: { update_id: 1 },
    });
    assert.equal(res.status, 200);
    const logged = lines.join('\n');
    assert.doesNotMatch(logged, new RegExp(secret));
    assert.doesNotMatch(logged, /leak/);
    assert.match(logged, /POST \/telegram\/webhook\/\[redacted\] 200 \d+ms/);
  } finally {
    await app.close();
  }
});

test('deleted accounts lose access through router tokens too', async () => {
  const app = await startApp();
  try {
    await signIn(app, 'owner@example.com');
    const router = await pairedRouter(app, 'owner@example.com');
    const del = await app.api.postForm('/account/delete', {});
    assert.equal(del.status, 303);
    assert.equal((await checkin(app, router.token)).status, 401);
    assert.equal((await app.api.apiGet('/v1/status', router.token)).status, 401);
  } finally {
    await app.close();
  }
});

test('a failed payment keeps data through the 14-day grace period', () => {
  const now = 1800000000;
  const user = { trial_end: null };
  const sub = { plan: 'monthly', status: 'past_due', updated: now - 5 * 86400, period_end: now + 20 * 86400 };
  assert.equal(keepsPremiumData({ db: null }, user, now, sub), true);
  assert.equal(keepsPremiumData({ db: null }, user, now + 10 * 86400, sub), false);
});

test('malformed request targets return 400 without crashing the server', async () => {
  const app = await startApp();
  try {
    const response = await new Promise((resolve, reject) => {
      const socket = connect(app.server.address().port, '127.0.0.1', () => {
        socket.write('GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      socket.on('data', chunk => { data += chunk; });
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    assert.match(response, /^HTTP\/1\.1 400/);
    assert.equal((await app.api.get('/healthz')).status, 200);
  } finally {
    await app.close();
  }
});
