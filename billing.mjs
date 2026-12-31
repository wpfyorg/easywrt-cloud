import { createHmac, timingSafeEqual } from 'node:crypto';
import { get, run } from './db.mjs';
import { DAY, httpError } from './util.mjs';

export const LIFETIME_CAP = 100;
export const GRACE_DAYS = 14;

export const PLANS = {
  monthly: { env: 'DODO_PRODUCT_MONTHLY', label: 'Monthly', priceUsd: '$2 / month', priceInr: '₹149 / month', fallbackDays: 31 },
  yearly: { env: 'DODO_PRODUCT_YEARLY', label: 'Yearly', priceUsd: '$15 / year', priceInr: '₹999 / year', fallbackDays: 365 },
  lifetime: { env: 'DODO_PRODUCT_LIFETIME', label: 'Lifetime', priceUsd: '$39 once', priceInr: '₹2,999 once' },
};

export function productsFromEnv(env) {
  return {
    monthly: env.DODO_PRODUCT_MONTHLY || null,
    yearly: env.DODO_PRODUCT_YEARLY || null,
    lifetime: env.DODO_PRODUCT_LIFETIME || null,
  };
}

export function limitsFor(premium) {
  return premium
    ? { premium: true, routers: 5, backups: 30, historyDays: 365 }
    : { premium: false, routers: 1, backups: 1, historyDays: 7 };
}

export function getSubscription(db, userId) {
  return get(db, 'SELECT * FROM subscriptions WHERE user_id = ?', userId) || null;
}

export function isPremium(ctx, user, now, sub) {
  if (!user || user.deleted) return false;
  if (user.tester) return true;
  if (user.trial_end && user.trial_end > now) return true;
  if (sub === undefined) sub = getSubscription(ctx.db, user.id);
  if (!sub) return false;
  if (sub.plan === 'lifetime' && sub.status === 'active') return true;
  return (sub.status === 'active' || sub.status === 'cancelled') &&
    !!sub.period_end && sub.period_end > now;
}

// Last day the account had paid or trial access (used for the 14-day grace period).
export function premiumEndedAt(user, sub) {
  let end = user?.trial_end || 0;
  if (sub && sub.plan !== 'lifetime' && (sub.status === 'active' || sub.status === 'cancelled') && sub.period_end) {
    end = Math.max(end, sub.period_end);
  }
  // A failed payment ends Premium at once; keep its data for the same 14-day grace.
  if (sub && sub.plan !== 'lifetime' && sub.status === 'past_due') end = Math.max(end, sub.updated || 0);
  return end;
}

// Premium limits still apply to stored data for 14 days after Premium ends.
export function keepsPremiumData(ctx, user, now, sub) {
  if (isPremium(ctx, user, now, sub)) return true;
  const end = premiumEndedAt(user, sub);
  return end > 0 && end + GRACE_DAYS * DAY > now;
}

export function lifetimeSold(db) {
  return get(db, "SELECT count(*) AS n FROM subscriptions WHERE plan = 'lifetime'").n;
}

export function billingState(ctx, user, now) {
  const sub = getSubscription(ctx.db, user.id);
  const premium = isPremium(ctx, user, now, sub);
  const trialEnd = user.trial_end && user.trial_end > now ? user.trial_end : null;
  let label = 'Free';
  let detail = 'Offline email alerts and 7 days of history.';
  if (premium) {
    if (user.tester) {
      label = 'Community tester';
      detail = 'All Premium features, free for life.';
    } else if (sub?.plan === 'lifetime' && sub.status === 'active') {
      label = 'Lifetime';
      detail = 'All Premium features.';
    } else if (sub && sub.status === 'cancelled') {
      label = 'Premium';
      detail = `Cancelled. Access ends ${new Date(sub.period_end * 1000).toISOString().slice(0, 10)}.`;
    } else if (sub && sub.status === 'active' && sub.period_end > now) {
      label = 'Premium';
      detail = `Renews ${new Date(sub.period_end * 1000).toISOString().slice(0, 10)}.`;
    } else {
      label = 'Trial';
      detail = `Premium features until ${new Date(trialEnd * 1000).toISOString().slice(0, 10)}. No card needed.`;
    }
  } else if (sub?.status === 'past_due') {
    detail = 'Your last payment failed. Update your payment method in Dodo to restore Premium.';
  } else if (premiumEndedAt(user, sub) > 0) {
    const until = premiumEndedAt(user, sub) + GRACE_DAYS * DAY;
    if (until > now) detail = `Premium has ended. Your extra history and backups are kept until ${new Date(until * 1000).toISOString().slice(0, 10)}.`;
  }
  return { premium, label, detail, sub, trialEnd, pastDue: sub?.status === 'past_due' };
}

export function parseEpoch(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value > 1e12 ? value / 1000 : value);
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
    const n = Number(value);
    if (Number.isFinite(n)) return Math.floor(n > 1e12 ? n / 1000 : n);
  }
  return null;
}

function text(value) {
  return typeof value === 'string' && value ? value : null;
}

function productPlan(ctx, productId) {
  if (!productId) return null;
  for (const key of ['monthly', 'yearly', 'lifetime']) {
    if (ctx.products?.[key] && ctx.products[key] === productId) return key;
  }
  return null;
}

// Dodo uses the Standard Webhooks scheme: HMAC-SHA256 over "<id>.<timestamp>.<raw body>",
// base64 encoded, with the base64-decoded secret after the "whsec_" prefix.
// Must be checked against Dodo's current webhook docs before going live.
export function verifyDodoSignature(secret, headers, rawBody, now = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || !secret) return false;
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatureHeader = headers['webhook-signature'];
  if (typeof id !== 'string' || !id || typeof timestamp !== 'string' || !timestamp ||
      typeof signatureHeader !== 'string' || !signatureHeader) return false;
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(now - ts) > 300) return false;
  const keyText = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  const key = Buffer.from(keyText, 'base64');
  if (!key.length) return false;
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(rawBody)
    .digest('base64');
  const expectedBuf = Buffer.from(expected);
  for (const part of signatureHeader.split(' ')) {
    const comma = part.indexOf(',');
    if (comma < 0) continue;
    if (part.slice(0, comma) !== 'v1') continue;
    const candidate = Buffer.from(part.slice(comma + 1));
    if (candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf)) {
      return true;
    }
  }
  return false;
}

function saveSubscription(db, userId, values, now) {
  run(db, `INSERT INTO subscriptions
      (user_id, plan, status, period_end, dodo_customer, dodo_subscription, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      plan = excluded.plan, status = excluded.status, period_end = excluded.period_end,
      dodo_customer = coalesce(excluded.dodo_customer, subscriptions.dodo_customer),
      dodo_subscription = coalesce(excluded.dodo_subscription, subscriptions.dodo_subscription),
      updated = excluded.updated`,
  userId, values.plan, values.status, values.period_end ?? null,
  values.dodo_customer ?? null, values.dodo_subscription ?? null, now);
}

export async function applyDodoEvent(ctx, event, now) {
  const db = ctx.db;
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
  const type = event.type.toLowerCase();
  const d = event.data && typeof event.data === 'object' ? event.data : {};
  const meta = d.metadata && typeof d.metadata === 'object' ? d.metadata : {};
  const customer = d.customer && typeof d.customer === 'object' ? d.customer : {};
  const customerId = text(d.customer_id) || text(customer.customer_id) || text(customer.id);
  const subscriptionId = text(d.subscription_id) ||
    (type.startsWith('subscription.') ? text(d.id) : null);
  let row = subscriptionId ? get(db, 'SELECT * FROM subscriptions WHERE dodo_subscription = ?', subscriptionId) : null;
  let userId = Number.parseInt(meta.user_id, 10);
  if (!Number.isInteger(userId) || userId <= 0) userId = row ? row.user_id : null;
  if (!userId && typeof customer.email === 'string') {
    const found = get(db, 'SELECT id FROM users WHERE email = ?', customer.email.toLowerCase());
    if (found) userId = found.id;
  }
  if (!userId) return;
  const user = get(db, 'SELECT * FROM users WHERE id = ?', userId);
  if (!user || user.deleted) return;

  const isSubEvent = type.startsWith('subscription.');
  const isFailed = type === 'payment.failed' || (isSubEvent && (type.includes('failed') || type.includes('past_due') || type.includes('on_hold')));
  const isCancelled = type === 'subscription.cancelled' || type === 'subscription.canceled';
  const isActive = type === 'subscription.active' || type === 'subscription.renewed';

  if (type === 'payment.succeeded') {
    const lifetime = meta.plan === 'lifetime' || productPlan(ctx, d.product_id) === 'lifetime' ||
      (Array.isArray(d.product_cart) && d.product_cart.some(item => productPlan(ctx, item?.product_id) === 'lifetime'));
    if (!lifetime) return;
    if (row?.plan === 'lifetime' && row.status === 'active') return;
    const existing = getSubscription(db, userId);
    saveSubscription(db, userId, {
      plan: 'lifetime', status: 'active', period_end: null,
      dodo_customer: customerId || existing?.dodo_customer || null,
      dodo_subscription: existing?.dodo_subscription || null,
    }, now);
    return;
  }

  if (!isSubEvent && !isFailed) return;
  if (row?.plan === 'lifetime' && row.status === 'active') return;

  if (isFailed) {
    if (row) {
      saveSubscription(db, userId, {
        plan: row.plan, status: 'past_due', period_end: row.period_end,
        dodo_customer: customerId || row.dodo_customer, dodo_subscription: subscriptionId || row.dodo_subscription,
      }, row.status === 'past_due' ? row.updated : now);
    }
    try {
      await ctx.mail.send({
        to: user.email,
        subject: 'EasyWRT Cloud payment failed',
        text: 'A payment for EasyWRT Cloud did not go through. Update your payment method in the billing portal to restore Premium.\n\n' +
          `${ctx.baseUrl}/app/billing`,
      });
    } catch { /* mail errors must not fail the webhook */ }
    return;
  }

  const periodFromEvent = parseEpoch(d.next_billing_date ?? d.current_period_end ?? d.billing_end ??
    d.period_end ?? d.expires_at);
  const existing = row || getSubscription(db, userId);
  if (existing?.plan === 'lifetime' && existing.status === 'active') return;
  const fromProduct = productPlan(ctx, d.product_id);
  const existingPlan = existing && (existing.plan === 'monthly' || existing.plan === 'yearly') ? existing.plan : null;
  const plan = fromProduct === 'monthly' || fromProduct === 'yearly' ? fromProduct : (existingPlan || 'monthly');

  if (isActive) {
    const periodEnd = periodFromEvent ||
      (existing?.period_end && existing.period_end > now ? existing.period_end : now + PLANS[plan].fallbackDays * DAY);
    saveSubscription(db, userId, {
      plan, status: 'active', period_end: periodEnd,
      dodo_customer: customerId || existing?.dodo_customer || null,
      dodo_subscription: subscriptionId || existing?.dodo_subscription || null,
    }, now);
  } else if (isCancelled) {
    saveSubscription(db, userId, {
      plan, status: 'cancelled',
      period_end: periodFromEvent || existing?.period_end || null,
      dodo_customer: customerId || existing?.dodo_customer || null,
      dodo_subscription: subscriptionId || existing?.dodo_subscription || null,
    }, now);
  }
}

export async function createCheckoutUrl(ctx, user, plan) {
  const def = PLANS[plan];
  if (!def) throw httpError(400, 'Unknown plan');
  if (plan === 'lifetime' && lifetimeSold(ctx.db) >= LIFETIME_CAP) throw httpError(409, 'Lifetime is sold out');
  const productId = ctx.products?.[plan];
  if (!productId) throw httpError(503, 'Plan is not configured');
  const result = await ctx.dodo.checkout({
    plan, productId, email: user.email, userId: user.id,
    returnUrl: `${ctx.baseUrl}/app/billing?paid=1`,
  });
  if (!result || typeof result.url !== 'string') throw httpError(502, 'Checkout failed');
  return result.url;
}

// Default HTTP clients. Network calls only happen when configured and used.
export function makeMail({ resendKey, mailFrom }) {
  return {
    async send({ to, subject, text: body }) {
      if (!resendKey || !mailFrom) throw new Error('Mail is not configured');
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: mailFrom, to: [to], subject, text: body }),
      });
      if (!response.ok) throw new Error('Mail send failed');
    },
  };
}

export function makeTelegram({ token }) {
  return {
    async send(chatId, body) {
      if (!token) throw new Error('Telegram is not configured');
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: body, disable_web_page_preview: true }),
      });
      if (!response.ok) throw new Error('Telegram send failed');
    },
  };
}

export function makeDiscord() {
  return {
    async send(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: body, allowed_mentions: { parse: [] } }),
      });
      if (!response.ok) throw new Error('Discord send failed');
    },
  };
}

export function makeDodo({ apiKey }) {
  const base = apiKey && apiKey.startsWith('dodo_test_')
    ? 'https://test.dodopayments.com'
    : 'https://live.dodopayments.com';
  const headers = () => ({ Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' });
  return {
    async checkout({ plan, productId, email, userId, returnUrl }) {
      if (!apiKey) throw new Error('Dodo is not configured');
      const response = await fetch(`${base}/checkouts`, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: headers(),
        body: JSON.stringify({
          product_cart: [{ product_id: productId, quantity: 1 }],
          customer: { email },
          metadata: { user_id: String(userId), plan },
          return_url: returnUrl,
        }),
      });
      if (!response.ok) throw new Error('Dodo checkout failed');
      const data = await response.json();
      if (typeof data.checkout_url !== 'string') throw new Error('Dodo checkout missing url');
      return { url: data.checkout_url };
    },
    async portal(customerId) {
      if (!apiKey || !customerId) return null;
      const response = await fetch(`${base}/customers/${encodeURIComponent(customerId)}/customer-portal`, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: headers(),
      });
      if (!response.ok) return null;
      const data = await response.json();
      return typeof data.link === 'string' ? data.link : null;
    },
  };
}
