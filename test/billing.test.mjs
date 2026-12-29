import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startApp, pairedRouter, pairRouter, pollPair, signIn, checkin, resetSent } from './helpers.mjs';
import { verifyDodoSignature, isPremium, getSubscription, LIFETIME_CAP } from '../billing.mjs';
import { dailyTick } from '../jobs.mjs';

const SECRET = 'whsec_' + Buffer.from('test-webhook-secret-32-bytes!!!!').toString('base64');

function sign(secret, id, ts, body) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
}

async function deliver(app, event, options = {}) {
  const secret = options.secret ?? SECRET;
  const id = options.id ?? 'msg_1';
  const ts = options.ts ?? app.now;
  const body = JSON.stringify(event);
  const signature = options.signature ?? `v1,${sign(secret, id, ts, body)}`;
  return app.api.request('POST', '/billing/webhook', {
    cookie: false,
    raw: options.raw ?? body,
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': signature,
    },
  });
}

function userOf(app, email = 'owner@example.com') {
  return app.ctx.db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

function setTrialPast(app, userId) {
  app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = ?').run(app.now - 1, userId);
}

test('trial: starts on first pairing approval, lasts 14 days, and unlocks Premium features', async () => {
  const app = await startApp();
  try {
    const started = await pairRouter(app, null);
    await signIn(app, 'owner@example.com');
    let user = userOf(app);
    assert.equal(user.trial_end, null, 'starting a pairing does not start the trial');
    const approved = await app.api.postForm('/pair', { code: started.code });
    assert.equal(approved.status, 303);
    user = userOf(app);
    assert.equal(user.trial_end, null, 'approval does not start the trial');
    const polled = await pollPair(app, started.poll);
    assert.equal(polled.status, 200);
    user = userOf(app);
    assert.equal(user.trial_end, app.now + 14 * 86400);
    assert.equal(isPremium(app.ctx, user, app.now), true);
    assert.equal(isPremium(app.ctx, user, user.trial_end - 1), true);
    assert.equal(isPremium(app.ctx, user, user.trial_end), false);

    app.setNow(user.trial_end);
    assert.equal(isPremium(app.ctx, user, app.now), false);
  } finally {
    await app.close();
  }
});

test('checkout: redirects to Dodo checkout, rejects unknown or unconfigured plans, enforces the lifetime cap', async () => {
  const app = await startApp({ products: { monthly: 'p_m', yearly: 'p_y', lifetime: 'p_l' } });
  try {
    await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    resetSent(app);
    const monthly = await app.api.postForm('/billing', { plan: 'monthly' });
    assert.equal(monthly.status, 303);
    assert.equal(monthly.headers.get('location'), 'https://checkout.dodo.test/pay');
    assert.equal(app.sent.dodo.length, 1);
    assert.deepEqual(app.sent.dodo[0], {
      plan: 'monthly', productId: 'p_m', email: 'owner@example.com', userId: user.id,
      returnUrl: `${app.base}/billing?paid=1`,
    });
    const yearly = await app.api.postForm('/billing', { plan: 'yearly' });
    assert.equal(yearly.status, 303);
    assert.equal(app.sent.dodo[1].productId, 'p_y');

    const unknown = await app.api.postForm('/billing', { plan: 'forever' });
    assert.equal(unknown.status, 503);
    assert.match(unknown.text, /Choose a plan/);
    assert.equal(app.sent.dodo.length, 2);

    // Lifetime cap: 100 sold blocks checkout and hides the buy button.
    for (let i = 0; i < LIFETIME_CAP; i++) {
      const info = app.ctx.db.prepare('INSERT INTO users (email, created) VALUES (?, ?)').run(`lifetime${i}@example.com`, app.now);
      app.ctx.db.prepare("INSERT INTO subscriptions (user_id, plan, status, updated) VALUES (?, 'lifetime', 'active', ?)").run(Number(info.lastInsertRowid), app.now);
    }
    const soldOut = await app.api.postForm('/billing', { plan: 'lifetime' });
    assert.equal(soldOut.status, 409);
    assert.match(soldOut.text, /Lifetime is sold out/);
    assert.equal(app.sent.dodo.length, 2);
    const page = await app.api.get('/billing');
    assert.doesNotMatch(page.text, /name="plan" value="lifetime"/);
    assert.match(page.text, /Lifetime is sold out/);
  } finally {
    await app.close();
  }
});

test('checkout: a lifetime account cannot start another checkout', async () => {
  const app = await startApp({ products: { monthly: 'p_m', yearly: 'p_y', lifetime: 'p_l' } });
  try {
    await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    app.ctx.db.prepare("INSERT INTO subscriptions (user_id, plan, status, updated) VALUES (?, 'lifetime', 'active', ?)")
      .run(user.id, app.now);
    resetSent(app);
    const res = await app.api.postForm('/billing', { plan: 'monthly' });
    assert.equal(res.status, 409);
    assert.match(res.text, /lifetime access/);
    assert.equal(app.sent.dodo.length, 0);
  } finally {
    await app.close();
  }
});

test('checkout: reports missing product configuration without calling Dodo', async () => {
  const app = await startApp({ products: { monthly: null, yearly: null, lifetime: null } });
  try {
    await pairedRouter(app, 'owner@example.com');
    resetSent(app);
    const res = await app.api.postForm('/billing', { plan: 'monthly' });
    assert.equal(res.status, 503);
    assert.match(res.text, /Could not start checkout/);
    assert.equal(app.sent.dodo.length, 0);
  } finally {
    await app.close();
  }
});

test('webhook signature: verifies Standard Webhooks HMAC, rejects tampering, stale timestamps and missing headers', async () => {
  const now = 1800000000;
  const body = Buffer.from('{"type":"subscription.active"}');
  const id = 'msg_123';
  const ts = now;
  const good = sign(SECRET, id, ts, '{"type":"subscription.active"}');
  const headers = { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${good}` };
  assert.equal(verifyDodoSignature(SECRET, headers, body, now), true);
  // Multiple signatures and unknown versions in the header.
  assert.equal(verifyDodoSignature(SECRET, { ...headers, 'webhook-signature': `v1,AAAA v2,zzz v1,${good}` }, body, now), true);
  // Raw secret (no whsec_ prefix) is accepted as base64 key.
  assert.equal(verifyDodoSignature(SECRET.slice(6), headers, body, now), true);
  assert.equal(verifyDodoSignature(SECRET, headers, Buffer.from('{"type":"subscription.active" }'), now), false);
  assert.equal(verifyDodoSignature('', headers, body, now), false);
  assert.equal(verifyDodoSignature(SECRET, { ...headers, 'webhook-signature': 'v1,AAAA' }, body, now), false);
  assert.equal(verifyDodoSignature(SECRET, { ...headers, 'webhook-signature': 'bad' }, body, now), false);
  assert.equal(verifyDodoSignature(SECRET, headers, body, now + 301), false);
  assert.equal(verifyDodoSignature(SECRET, headers, body, now - 301), false);
  assert.equal(verifyDodoSignature(SECRET, headers, body, now + 300), true);
  assert.equal(verifyDodoSignature(SECRET, { ...headers, 'webhook-timestamp': 'abc' }, body, now), false);
  assert.equal(verifyDodoSignature(SECRET, { 'webhook-id': id, 'webhook-timestamp': String(ts) }, body, now), false);
  assert.equal(verifyDodoSignature(SECRET, { 'webhook-timestamp': String(ts), 'webhook-signature': headers['webhook-signature'] }, body, now), false);
});

test('webhook: rejects bad signatures, accepts valid subscription and lifetime events', async () => {
  const app = await startApp({ env: { DODO_WEBHOOK_SECRET: SECRET } });
  try {
    await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    setTrialPast(app, user.id);
    resetSent(app);
    const event = {
      type: 'subscription.active',
      data: {
        id: 'sub_1', customer_id: 'cus_1', next_billing_date: new Date((app.now + 31 * 86400) * 1000).toISOString(),
        metadata: { user_id: String(user.id), plan: 'monthly' },
      },
    };

    const forged = await deliver(app, event, { signature: `v1,${sign(SECRET, 'msg_1', app.now, '{"other":true}')}` });
    assert.equal(forged.status, 401);
    assert.deepEqual(forged.data, { ok: false });
    assert.equal(getSubscription(app.ctx.db, user.id), null);
    assert.equal((await deliver(app, event, { ts: app.now - 1000 })).status, 401);
    assert.equal((await deliver(app, event, { secret: 'whsec_' + Buffer.from('wrong-secret-32-bytes!!!!!!!!!!').toString('base64') })).status, 401);

    const badJson = await app.api.request('POST', '/billing/webhook', {
      cookie: false, raw: 'not json',
      headers: {
        'Content-Type': 'application/json', 'webhook-id': 'msg_j', 'webhook-timestamp': String(app.now),
        'webhook-signature': `v1,${sign(SECRET, 'msg_j', app.now, 'not json')}`,
      },
    });
    assert.equal(badJson.status, 400);

    const ok = await deliver(app, event);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data, { ok: true });
    let sub = getSubscription(app.ctx.db, user.id);
    assert.equal(sub.plan, 'monthly');
    assert.equal(sub.status, 'active');
    assert.equal(sub.dodo_customer, 'cus_1');
    assert.equal(sub.dodo_subscription, 'sub_1');
    assert.equal(sub.period_end, app.now + 31 * 86400);
    assert.equal(isPremium(app.ctx, user, app.now), true);

    // Renewal pushes the period forward.
    const renewedAt = app.now + 10 * 86400;
    app.advance(10 * 86400);
    const renewed = await deliver(app, {
      type: 'subscription.renewed',
      data: { subscription_id: 'sub_1', current_period_end: renewedAt + 31 * 86400, metadata: { user_id: String(user.id) } },
    }, { id: 'msg_2' });
    assert.equal(renewed.status, 200);
    sub = getSubscription(app.ctx.db, user.id);
    assert.equal(sub.period_end, renewedAt + 31 * 86400);
    assert.equal(sub.dodo_customer, 'cus_1');

    // Cancellation keeps access until the period ends, then drops to Free.
    const cancelled = await deliver(app, {
      type: 'subscription.cancelled',
      data: { subscription_id: 'sub_1', metadata: { user_id: String(user.id) } },
    }, { id: 'msg_3' });
    assert.equal(cancelled.status, 200);
    sub = getSubscription(app.ctx.db, user.id);
    assert.equal(sub.status, 'cancelled');
    assert.equal(isPremium(app.ctx, user, sub.period_end - 1), true);
    assert.equal(isPremium(app.ctx, user, sub.period_end), false);

    // Lifetime purchase is permanent and ignores later subscription events.
    const otherRouter = await pairedRouter(app, 'owner@example.com');
    assert.ok(otherRouter.id);
    const lifetime = await deliver(app, {
      type: 'payment.succeeded',
      data: {
        payment_id: 'pay_1', customer_id: 'cus_2', product_id: 'p_lifetime',
        metadata: { user_id: String(user.id), plan: 'lifetime' },
      },
    }, { id: 'msg_4' });
    assert.equal(lifetime.status, 200);
    sub = getSubscription(app.ctx.db, user.id);
    assert.equal(sub.plan, 'lifetime');
    assert.equal(sub.status, 'active');
    assert.equal(isPremium(app.ctx, user, app.now + 20 * 365 * 86400), true);
    await deliver(app, { type: 'subscription.cancelled', data: { subscription_id: 'sub_1', metadata: { user_id: String(user.id) } } }, { id: 'msg_5' });
    assert.equal(getSubscription(app.ctx.db, user.id).plan, 'lifetime');
  } finally {
    await app.close();
  }
});

test('webhook: repeated failed payments do not move the past_due grace anchor', async () => {
  const app = await startApp({ env: { DODO_WEBHOOK_SECRET: SECRET } });
  try {
    await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    setTrialPast(app, user.id);
    await deliver(app, {
      type: 'subscription.active',
      data: { id: 'sub_r', customer_id: 'cus_r', metadata: { user_id: String(user.id) } },
    });
    await deliver(app, { type: 'payment.failed', data: { subscription_id: 'sub_r' } }, { id: 'msg_r1' });
    const first = getSubscription(app.ctx.db, user.id);
    assert.equal(first.status, 'past_due');
    assert.equal(first.updated, app.now);
    app.advance(10 * 86400);
    await deliver(app, { type: 'subscription.on_hold', data: { subscription_id: 'sub_r' } }, { id: 'msg_r2' });
    const later = getSubscription(app.ctx.db, user.id);
    assert.equal(later.status, 'past_due');
    assert.equal(later.updated, first.updated);
  } finally {
    await app.close();
  }
});

test('webhook: failed payment marks past_due, emails the user, and does not create subscriptions', async () => {
  const app = await startApp({ env: { DODO_WEBHOOK_SECRET: SECRET } });
  try {
    await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    setTrialPast(app, user.id);
    resetSent(app);

    // Failure before any subscription exists: email only, no row.
    const before = await deliver(app, {
      type: 'payment.failed',
      data: { customer: { email: 'owner@example.com' }, metadata: { user_id: String(user.id) } },
    });
    assert.equal(before.status, 200);
    assert.equal(getSubscription(app.ctx.db, user.id), null);
    assert.equal(app.sent.mail.length, 1);
    assert.match(app.sent.mail[0].subject, /payment failed/);

    await deliver(app, {
      type: 'subscription.active',
      data: { id: 'sub_9', customer_id: 'cus_9', metadata: { user_id: String(user.id) } },
    }, { id: 'msg_2' });
    assert.equal(getSubscription(app.ctx.db, user.id).status, 'active');
    assert.equal(getSubscription(app.ctx.db, user.id).period_end, app.now + 31 * 86400);

    // The trial is over, so a failed payment really drops the account to Free.
    setTrialPast(app, user.id);
    resetSent(app);
    const failed = await deliver(app, { type: 'payment.failed', data: { subscription_id: 'sub_9', customer_id: 'cus_9' } }, { id: 'msg_3' });
    assert.equal(failed.status, 200);
    const sub = getSubscription(app.ctx.db, user.id);
    assert.equal(sub.status, 'past_due');
    assert.equal(app.sent.mail.length, 1);
    assert.equal(isPremium(app.ctx, userOf(app), app.now), false);
    assert.equal(sub.plan, 'monthly');

    // hold events are also treated as a payment problem.
    resetSent(app);
    await deliver(app, { type: 'subscription.on_hold', data: { subscription_id: 'sub_9' } }, { id: 'msg_4' });
    assert.equal(app.sent.mail.length, 1);

    // Unknown and malformed events are acknowledged and ignored.
    assert.equal((await deliver(app, { type: 'customer.created', data: { metadata: { user_id: String(user.id) } } }, { id: 'msg_5' })).status, 200);
    assert.equal((await deliver(app, {}, { id: 'msg_6' })).status, 200);
    assert.equal((await deliver(app, { type: 'subscription.active', data: { metadata: { user_id: '999999' } } }, { id: 'msg_7' })).status, 200);
    assert.equal(getSubscription(app.ctx.db, user.id).status, 'past_due');
  } finally {
    await app.close();
  }
});

test('retention: grace keeps Premium storage for 14 days after a subscription ends', async () => {
  const app = await startApp({ env: { DODO_WEBHOOK_SECRET: SECRET } });
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    setTrialPast(app, user.id);
    app.advance(30 * 86400);
    app.setNow(app.now);
    // Active subscription ending now.
    await deliver(app, {
      type: 'subscription.active',
      data: { id: 'sub_g', metadata: { user_id: String(user.id) }, current_period_end: app.now + 86400 },
    });
    app.ctx.db.prepare('UPDATE subscriptions SET period_end = ? WHERE user_id = ?').run(app.now, user.id);
    app.ctx.db.prepare("INSERT INTO samples_hourly (router_id, hour, cpu_avg) VALUES (?, ?, 1)").run(router.id, app.now - 20 * 86400);

    // Day 13 after ending: still kept.
    dailyTick(app.ctx, app.now + 13 * 86400);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples_hourly WHERE router_id = ?').get(router.id).n, 1);
    // Day 15: trimmed to the Free window.
    dailyTick(app.ctx, app.now + 15 * 86400);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM samples_hourly WHERE router_id = ?').get(router.id).n, 0);
  } finally {
    await app.close();
  }
});

test('premium: inactive subscription inside the website check-in reports the plan to the router', async () => {
  const app = await startApp({ env: { DODO_WEBHOOK_SECRET: SECRET } });
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const user = userOf(app);
    assert.equal((await checkin(app, router.token)).data.plan, 'premium');
    setTrialPast(app, user.id);
    app.advance(60);
    assert.equal((await checkin(app, router.token)).data.plan, 'free');
    await deliver(app, { type: 'subscription.active', data: { id: 'sub_p', metadata: { user_id: String(user.id) } } });
    app.advance(60);
    assert.equal((await checkin(app, router.token)).data.plan, 'premium');
  } finally {
    await app.close();
  }
});
