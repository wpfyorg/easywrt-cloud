import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, pairRouter, pollPair, signIn, pairedRouter, checkin } from './helpers.mjs';
import { minuteTick } from '../jobs.mjs';

test('pair a fake router, check in, go offline, and queue an email alert', async () => {
  const app = await startApp();
  try {
    // 1. Router starts pairing.
    const started = await app.api.postJson('/v1/pair', { model: 'Xiaomi AX3000T', version: '1.0.0' });
    assert.equal(started.status, 200);
    assert.match(started.data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.match(started.data.poll, /^[0-9a-f]{64}$/);
    assert.equal(started.data.url, `${app.base}/pair?code=${started.data.code}`);
    assert.equal(started.data.expires, 600);

    // 2. Before approval the poll says pending.
    const pending = await pollPair(app, started.data.poll);
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.data, { status: 'pending' });

    // 3. Owner signs in with a magic link and sees the code.
    const next = await signIn(app, 'owner@example.com');
    assert.equal(next, '/routers');
    assert.equal(app.sent.mail.length, 1);
    assert.match(app.sent.mail[0].text, /\/login\/verify\?token=/);
    const pairPage = await app.api.get(`/pair?code=${started.data.code}`);
    assert.equal(pairPage.status, 200);
    assert.match(pairPage.text, new RegExp(started.data.code));

    // 4. Owner approves the router.
    const approved = await app.api.postForm('/pair', { code: started.data.code });
    assert.equal(approved.status, 303);

    // 5. Router polls once and receives its token.
    const polled = await pollPair(app, started.data.poll);
    assert.equal(polled.status, 200);
    assert.equal(polled.data.status, 'ok');
    assert.equal(polled.data.token, started.data.poll);
    assert.ok(Number.isInteger(polled.data.router_id));
    const token = polled.data.token;

    // A consumed pairing cannot be polled again.
    const again = await pollPair(app, token);
    assert.equal(again.status, 404);

    // 6. Router checks in.
    const first = await checkin(app, token);
    assert.equal(first.status, 200);
    assert.equal(first.data.plan, 'premium');
    assert.equal(first.data.next, 60);
    assert.deepEqual(first.data.actions, []);

    // 7. Router stops checking in. Five minutes later it is still fine, six minutes triggers.
    app.advance(6 * 60);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 2);
    const alert = app.sent.mail[1];
    assert.equal(alert.to, 'owner@example.com');
    assert.match(alert.subject, /Router 1 is offline/);
    assert.match(alert.text, /has not checked in for 5 minutes/);

    // The alert fires once, not every minute.
    app.advance(60);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 2);

    // 8. Router comes back: recovery alert follows.
    app.advance(60);
    const back = await checkin(app, token);
    assert.equal(back.status, 200);
    await minuteTick(app.ctx, app.now);
    assert.equal(app.sent.mail.length, 3);
    assert.match(app.sent.mail[2].subject, /Router 1 is back online/);
  } finally {
    await app.close();
  }
});

test('rejects unapproved, expired, and malformed pairing codes and tokens', async () => {
  const app = await startApp();
  try {
    await signIn(app, 'owner@example.com');
    const started = await pairRouter(app, null, { model: 'Test' });
    const badPage = await app.api.get('/pair?code=ZZZZ-ZZZZ');
    assert.match(badPage.text, /expired or not valid/);
    assert.doesNotMatch(badPage.text, /Approve<\/button>/);

    app.advance(10 * 60 + 1);
    const approve = await app.api.postForm('/pair', { code: started.code });
    assert.equal(approve.status, 400);
    assert.match(approve.text, /expired or not valid/);
    assert.doesNotMatch(approve.text, />Approve</);
    const polled = await pollPair(app, started.poll);
    assert.equal(polled.status, 404);
    assert.deepEqual(polled.data, { status: 'expired' });

    const noAuth = await app.api.request('POST', '/v1/checkin', { cookie: false, json: {} });
    assert.equal(noAuth.status, 401);
    const wrongToken = await checkin(app, 'a'.repeat(64));
    assert.equal(wrongToken.status, 401);
    const status = await app.api.apiGet('/v1/status', 'a'.repeat(64));
    assert.equal(status.status, 401);
  } finally {
    await app.close();
  }
});

test('pairing: unpolled approvals count toward the limit and poll re-checks it', async () => {
  const app = await startApp();
  try {
    await signIn(app, 'owner@example.com');
    const user = app.ctx.db.prepare('SELECT * FROM users WHERE email = ?').get('owner@example.com');
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 1, user.id);

    const first = await pairRouter(app, null);
    const approveFirst = await app.api.postForm('/pair', { code: first.code });
    assert.equal(approveFirst.status, 303);
    // The approved but unpolled pairing already uses the one free router slot.
    const second = await pairRouter(app, null);
    const approveSecond = await app.api.postForm('/pair', { code: second.code });
    assert.equal(approveSecond.status, 400);
    assert.match(approveSecond.text, /Your plan includes 1 router/);

    const polled = await pollPair(app, first.poll);
    assert.equal(polled.status, 200);
    assert.equal(polled.data.status, 'ok');

    // A pairing that slips through approval is refused and removed when polled.
    const raced = await pairRouter(app, null);
    app.ctx.db.prepare('UPDATE pairings SET user_id = ? WHERE code = ?').run(user.id, raced.code);
    const refused = await pollPair(app, raced.poll);
    assert.equal(refused.status, 403);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM pairings WHERE code = ?').get(raced.code).n, 0);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM routers').get().n, 1);
  } finally {
    await app.close();
  }
});

test('router token is not stored in plaintext and pairing enforces the router limit', async () => {
  const app = await startApp();
  try {
    const first = await pairedRouter(app, 'owner@example.com');
    const stored = app.ctx.db.prepare('SELECT token_hash FROM routers').all();
    assert.equal(stored.length, 1);
    assert.notEqual(stored[0].token_hash, first.token);
    assert.equal(stored[0].token_hash.length, 64);

    // After the trial ends, the free plan allows one router; a second pairing is refused.
    app.advance(15 * 86400);
    const second = await pairRouter(app, null, { model: 'Second' });
    const approve = await app.api.postForm('/pair', { code: second.code });
    assert.equal(approve.status, 400);
    assert.match(approve.text, /Your plan includes 1 router/);
    const polled = await app.api.postJson('/v1/pair/poll', { poll: second.poll });
    assert.equal(polled.status, 200);
    assert.deepEqual(polled.data, { status: 'pending' });
    const count = app.ctx.db.prepare('SELECT count(*) AS n FROM routers').get().n;
    assert.equal(count, 1);
  } finally {
    await app.close();
  }
});
