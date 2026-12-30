import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client, pairedRouter, pairRouter, signIn, checkin, resetSent } from './helpers.mjs';

async function loginWith(app, c, email, next) {
  const before = app.sent.mail.length;
  const form = next ? { email, next } : { email };
  const res = await c.postForm('/login', form);
  assert.equal(res.status, 200, `login form for ${email}`);
  const message = app.sent.mail[before];
  const link = /(http:\/\/\S+)/.exec(message.text)[1];
  const url = new URL(link);
  return { res, verify: await c.get(url.pathname + url.search) };
}

test('security: headers, auth redirects, CSRF origin, 404, privacy and terms', async () => {
  const app = await startApp();
  try {
    const login = await app.api.get('/login');
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(login.headers.get('referrer-policy'), 'no-referrer');
    const csp = login.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /form-action 'self' https:\/\/checkout\.dodopayments\.com https:\/\/test\.checkout\.dodopayments\.com/);
    assert.equal(login.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(login.text, /<script(?![^>]*\ssrc=)/, 'no inline scripts');
    assert.doesNotMatch(login.text, /\son[a-z]+=/i, 'no inline event handlers');
    assert.doesNotMatch(login.text, /\sstyle="/, 'no inline styles');

    for (const [path, next] of [['/routers', '/routers'], ['/alerts', '/alerts'], ['/billing', '/billing'], ['/account', '/account'], ['/routers/1', '/routers']]) {
      const res = await app.api.get(path);
      assert.equal(res.status, 303, path);
      assert.equal(res.headers.get('location'), `/login?next=${next}`);
    }
    const root = await app.api.get('/');
    assert.equal(root.status, 200);
    assert.match(root.text, /EasyWRT Cloud/);
    assert.match(root.text, /href="\/login"/);
    assert.match(root.text, /\$2 \/ month/);
    assert.match(root.text, /14-day Premium trial/);
    assert.match(root.text, /https:\/\/github\.com\/wpfyorg\/easywrt-cloud/);
    assert.match(root.text, /Oracle US East \(Ashburn\)/);

    // POST without a same-origin Origin header is rejected before any handler runs.
    const noOrigin = await app.api.request('POST', '/login', { form: { email: 'a@example.com' } });
    assert.equal(noOrigin.status, 403);
    const badOrigin = await app.api.request('POST', '/login', { form: { email: 'a@example.com' }, headers: { Origin: 'https://evil.example' } });
    assert.equal(badOrigin.status, 403);
    const nullOrigin = await app.api.request('POST', '/alerts/rules', { form: { offline: '1' }, headers: { Origin: 'null' } });
    assert.equal(nullOrigin.status, 403);
    assert.equal(app.sent.mail.length, 0);

    const missing = await app.api.get('/no-such-page');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /Page not found/);
    assert.equal((await app.api.get('/public/app.css')).status, 200);
    assert.equal((await app.api.get('/public/chart.js')).status, 200);
    assert.equal((await app.api.get('/public/../server.mjs')).status, 404);

    for (const path of ['/privacy', '/terms']) {
      const res = await app.api.get(path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
      assert.match(res.text, /EasyWRT Cloud/);
    }
    const privacy = await app.api.get('/privacy');
    assert.match(privacy.text, /Oracle Cloud US East \(Ashburn/);
    assert.match(privacy.text, /Dodo Payments/);
    assert.match(privacy.text, /Resend/);
    const terms = await app.api.get('/terms');
    assert.match(terms.text, /14-day Premium trial/);
    assert.match(terms.text, /first 100 buyers/);
    assert.match(terms.text, /AGPL-3.0/);

    // Oversized form bodies are cut off.
    const huge = await app.api.request('POST', '/login', {
      raw: `email=${'a'.repeat(9000)}%40example.com`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: app.base },
    });
    assert.equal(huge.status, 413);
  } finally {
    await app.close();
  }
});

test('login: magic link is single use, expires, sanitises next, and failures do not crash', async () => {
  const app = await startApp();
  try {
    const invalid = await app.api.postForm('/login', { email: 'not-an-email' });
    assert.equal(invalid.status, 400);
    assert.match(invalid.text, /Enter a valid email address/);
    assert.match(invalid.text, /value="not-an-email"/);
    assert.equal(app.sent.mail.length, 0);

    // Safe next is preserved; links pointing off-site fall back to /routers.
    let login = await loginWith(app, app.api, 'Owner@Example.com', '/billing');
    assert.equal(login.res.text.includes('Check your email'), true);
    assert.equal(login.verify.status, 303);
    assert.equal(login.verify.headers.get('location'), '/billing');
    assert.equal(app.sent.mail[0].to, 'owner@example.com');
    const setCookie = login.verify.headers.getSetCookie()[0];
    assert.match(setCookie, /^sid=[0-9a-f]{64}; /);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);

    // The same link cannot be used twice.
    const before2 = app.sent.mail.length;
    assert.equal((await app.api.postForm('/login', { email: 'owner@example.com' })).status, 200);
    const link2 = /(http:\/\/\S+)/.exec(app.sent.mail[before2].text)[1];
    const url2 = new URL(link2);
    assert.equal((await app.api.get(url2.pathname + url2.search)).status, 303);
    const denied = await app.api.get(url2.pathname + url2.search);
    assert.equal(denied.status, 400);
    assert.match(denied.text, /Sign-in link expired/);

    const other = client(app.base);
    const evil = await loginWith(app, other, 'evil@example.com', '//evil.example/steal');
    assert.equal(evil.verify.status, 303);
    assert.equal(evil.verify.headers.get('location'), '/routers');
    const other2 = client(app.base);
    const scheme = await loginWith(app, other2, 'evil2@example.com', 'https://evil.example');
    assert.equal(scheme.verify.headers.get('location'), '/routers');
    const other3 = client(app.base);
    const backslash = await loginWith(app, other3, 'evil3@example.com', '/\\evil.example');
    assert.equal(backslash.verify.headers.get('location'), '/routers');

    // Logout removes the session.
    const out = await app.api.postForm('/logout', {});
    assert.equal(out.status, 303);
    assert.equal(out.headers.get('location'), '/login');
    assert.equal((await app.api.get('/routers')).status, 303);
    assert.equal(app.api.jar.has('sid'), false);
  } finally {
    await app.close();
  }
});

test('login: expired link rejected, forged token rejected, mail failure reported', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    const before = app.sent.mail.length;
    assert.equal((await c.postForm('/login', { email: 'slow@example.com' })).status, 200);
    const link = /(http:\/\/\S+)/.exec(app.sent.mail[before].text)[1];
    const url = new URL(link);
    app.advance(16 * 60);
    const late = await c.get(url.pathname + url.search);
    assert.equal(late.status, 400);
    assert.match(late.text, /Sign-in link expired/);

    assert.equal((await c.get('/login/verify?token=deadbeef')).status, 400);
    assert.equal((await c.get('/login/verify')).status, 400);
    assert.equal((await c.get('/login/verify?token=' + 'a'.repeat(64))).status, 400);

    // A deleted account cannot be signed in.
    await signIn(app, 'gone@example.com');
    const me = app.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get('gone@example.com');
    assert.equal((await app.api.postForm('/account/delete', {})).status, 303);
    const before2 = app.sent.mail.length;
    const relog = await c.postForm('/login', { email: 'gone@example.com' });
    assert.equal(relog.status, 403);
    assert.match(relog.text, /scheduled for deletion/);
    assert.equal(app.sent.mail.length, before2);
    assert.ok(me.id > 0);
  } finally {
    await app.close();
  }

  const broken = await startApp({ mailFails: true });
  try {
    const res = await broken.api.postForm('/login', { email: 'user@example.com' });
    assert.equal(res.status, 503);
    assert.match(res.text, /Could not send the sign-in email/);
    assert.equal(broken.ctx.db.prepare('SELECT count(*) AS n FROM login_tokens').get().n, 0);
  } finally {
    await broken.close();
  }
});

test('login: rate limits email to 5 and address to 20 per hour', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    for (let i = 0; i < 5; i++) {
      assert.equal((await c.postForm('/login', { email: 'burst@example.com' })).status, 200, `attempt ${i + 1}`);
    }
    const blocked = await c.postForm('/login', { email: 'burst@example.com' });
    assert.equal(blocked.status, 429);
    assert.match(blocked.text, /Too many sign-in attempts/);
    // Another email from the same address still works.
    assert.equal((await c.postForm('/login', { email: 'other@example.com' })).status, 200);
    // Fill the rest of the per-address allowance (5 burst + 1 blocked + 1 other already used = 7 of 20).
    for (let i = 0; i < 13; i++) {
      assert.equal((await c.postForm('/login', { email: `more${i}@example.com` })).status, 200, `extra ${i}`);
    }
    const ipBlocked = await c.postForm('/login', { email: 'second@example.com' });
    assert.equal(ipBlocked.status, 429);
  } finally {
    await app.close();
  }
});

test('pages: router list and detail escape untrusted names, charts render, ranges respect the plan', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com', { model: 'Xiaomi <b>AX3000T</b>' });
    const namePayload = '<script>alert("x")</script>';
    const renamed = await app.api.postForm(`/routers/${router.id}/rename`, { name: namePayload });
    assert.equal(renamed.status, 303);
    assert.equal(renamed.headers.get('location'), `/routers/${router.id}?msg=renamed`);

    const first = await checkin(app, router.token, {
      version: '24.10.1',
      devices: [{ mac: 'AA:BB:CC:DD:EE:01', name: '<img src=x onerror=alert(1)>', rx: 10, tx: 20 }],
    });
    assert.equal(first.status, 200);
    app.advance(60);
    assert.equal((await checkin(app, router.token, {
      devices: [{ mac: 'aa:bb:cc:dd:ee:01', name: '<img src=x onerror=alert(1)>', rx: 100, tx: 40 }],
    })).status, 200);

    const list = await app.api.get('/routers');
    assert.equal(list.status, 200);
    assert.equal(list.text.includes(namePayload), false, 'router name must be escaped');
    assert.match(list.text, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
    assert.match(list.text, /1 of 5 routers on your plan/);
    assert.match(list.text, /data-chart="\{&quot;type&quot;:&quot;spark&quot;/);
    assert.doesNotMatch(list.text, /\son[a-z]+=/i);

    const detail = await app.api.get(`/routers/${router.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.text.includes(namePayload), false);
    assert.equal(detail.text.includes('<img src=x'), false, 'device name must be escaped');
    assert.match(detail.text, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(detail.text, /&lt;b&gt;AX3000T&lt;\/b&gt;/);
    assert.match(detail.text, /data-chart="\{&quot;type&quot;:&quot;line&quot;,&quot;title&quot;:&quot;CPU and memory, last 24 hours&quot;/);
    assert.match(detail.text, /aria-current="true"[^>]*>24 hours/);
    // Free (trial expired) only gets 24h and 7d; longer ranges are locked.
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = (SELECT user_id FROM routers WHERE id = ?)').run(app.now - 1, router.id);
    const freeDetail = await app.api.get(`/routers/${router.id}?range=30d`);
    assert.equal(freeDetail.status, 200);
    assert.match(freeDetail.text, /aria-current="true"[^>]*>24 hours/);
    assert.match(freeDetail.text, /range locked[^>]*>30 days/);
    assert.match(freeDetail.text, /Remote actions are available on Premium/);
    assert.doesNotMatch(freeDetail.text, /name="type" value="reboot"/);
    // A full year is available during the trial.
    app.ctx.db.prepare('UPDATE users SET trial_end = ? WHERE id = (SELECT user_id FROM routers WHERE id = ?)').run(app.now + 86400 * 10, router.id);
    const premiumDetail = await app.api.get(`/routers/${router.id}?range=1y`);
    assert.equal(premiumDetail.status, 200);
    assert.match(premiumDetail.text, /aria-current="true"[^>]*>1 year/);
    assert.match(premiumDetail.text, /name="type" value="reboot"/);
    // Unknown range falls back to 24 hours.
    const fallback = await app.api.get(`/routers/${router.id}?range=999d`);
    assert.match(fallback.text, /aria-current="true"[^>]*>24 hours/);

    // Rename validation and disconnect.
    assert.equal((await app.api.postForm(`/routers/${router.id}/rename`, { name: '   ' })).headers.get('location'), `/routers/${router.id}?err=bad_name`);
    const longName = 'R'.repeat(200);
    await app.api.postForm(`/routers/${router.id}/rename`, { name: longName });
    assert.equal(app.ctx.db.prepare('SELECT name FROM routers WHERE id = ?').get(router.id).name.length, 64);
    const gone = await app.api.postForm(`/routers/${router.id}/delete`, {});
    assert.equal(gone.headers.get('location'), '/routers?msg=disconnected');
    assert.equal((await app.api.get(`/routers/${router.id}`)).status, 404);
    const empty = await app.api.get('/routers');
    assert.match(empty.text, /No routers paired yet/);
  } finally {
    await app.close();
  }
});

test('pages: DNS history follows the selected range capped by plan', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const at = app.now - 5 * 86400;
    app.ctx.db.prepare(`INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped)
      VALUES (?, '00000000-0000-4000-8000-000000000001', ?, ?, '{"example.com":7}', 7, 0)`)
      .run(router.id, at, at);
    const day = await app.api.get(`/routers/${router.id}?range=24h`);
    assert.match(day.text, /Last 1 days: 0 queries/);
    const week = await app.api.get(`/routers/${router.id}?range=7d`);
    assert.match(week.text, /Last 7 days: 7 queries/);
    const month = await app.api.get(`/routers/${router.id}?range=30d`);
    assert.match(month.text, /Last 30 days: 7 queries/);
    const year = await app.api.get(`/routers/${router.id}?range=1y`);
    assert.match(year.text, /Last 365 days: 7 queries/);
  } finally {
    await app.close();
  }
});

test('pages: hourly throughput is converted from bytes per hour to Mbps once', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    const hour = Math.floor(app.now / 3600) * 3600;
    // 45,000,000 bytes per hour = 100,000 bits per second = 0.1 Mbps.
    app.ctx.db.prepare('INSERT INTO samples_hourly (router_id, hour, rx_bytes, tx_bytes) VALUES (?, ?, ?, ?)')
      .run(router.id, hour, 45000000, 4500000);
    const detail = await app.api.get(`/routers/${router.id}?range=7d`);
    assert.equal(detail.status, 200);
    const charts = [...detail.text.matchAll(/data-chart="([^"]+)"/g)]
      .map(match => JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')));
    const throughput = charts.find(chart => chart.title === 'Throughput, last 7 days');
    assert.ok(throughput, 'throughput chart present');
    assert.equal(throughput.series[0].values[0], 0.1);
    assert.equal(throughput.series[1].values[0], 0.01);
  } finally {
    await app.close();
  }
});

test('pages: another account cannot see, rename, act on or delete your router', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'alice@example.com');
    const bob = client(app.base);
    await loginWith(app, bob, 'bob@example.com');
    assert.equal((await bob.get(`/routers/${a.id}`)).status, 404);
    assert.equal((await bob.postForm(`/routers/${a.id}/rename`, { name: 'Mine' })).status, 404);
    assert.equal((await bob.postForm(`/routers/${a.id}/delete`, {})).status, 404);
    assert.equal((await bob.postForm(`/routers/${a.id}/actions`, { type: 'reboot' })).status, 404);
    const bobList = await bob.get('/routers');
    assert.match(bobList.text, /0 of 1 routers on your plan/);
    assert.match(bobList.text, /No routers paired yet/);
    assert.ok(app.ctx.db.prepare('SELECT id FROM routers WHERE id = ?').get(a.id));
  } finally {
    await app.close();
  }
});

test('account: export includes user data without secrets, billing reflects plan state', async () => {
  const app = await startApp();
  try {
    const router = await pairedRouter(app, 'owner@example.com');
    await checkin(app, router.token, { devices: [{ mac: 'AA:BB:CC:DD:EE:05', name: 'Phone', rx: 5, tx: 2 }] });
    await app.api.postForm(`/routers/${router.id}/actions`, { type: 'reboot' });
    await app.api.postForm('/alerts/telegram', {});
    const tokenHash = app.ctx.db.prepare('SELECT token_hash FROM routers WHERE id = ?').get(router.id).token_hash;
    const sid = app.api.jar.get('sid');

    const account = await app.api.get('/account');
    assert.equal(account.status, 200);
    assert.match(account.text, /Signed in as <strong>owner@example.com<\/strong>/);
    assert.match(account.text, /data-confirm=/);

    const exp = await app.api.get('/account/export');
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get('content-type'), /application\/json/);
    assert.match(exp.headers.get('content-disposition'), /attachment; filename="easywrt-cloud-export.json"/);
    const data = JSON.parse(exp.text);
    assert.equal(data.user.email, 'owner@example.com');
    assert.equal(data.routers.length, 1);
    assert.equal(data.routers[0].id, router.id);
    assert.equal(data.devices.length, 1);
    assert.equal(data.devices[0].name, 'Phone');
    assert.equal(data.samples.length, 1);
    assert.equal(data.actions.length, 1);
    assert.equal(data.actions[0].type, 'reboot');
    assert.equal(data.alert_channels.length, 1);
    assert.equal(data.alert_channels[0].kind, 'telegram');
    assert.equal(exp.text.includes(tokenHash), false, 'router token hash must not be exported');
    assert.equal(exp.text.includes(router.token), false, 'router token must not be exported');
    assert.equal(exp.text.includes(sid), false, 'session id must not be exported');
    assert.equal(exp.text.includes('token_hash'), false);
    assert.equal(exp.text.includes('"hash"'), false);

    // Billing page: no configured products, trial state.
    const app2 = await startApp({ products: { monthly: null, yearly: null, lifetime: null } });
    try {
      await pairedRouter(app2, 'free@example.com');
      const page = await app2.api.get('/billing');
      assert.equal(page.status, 200);
      assert.match(page.text, /Current plan: <strong>Trial<\/strong>/);
      assert.match(page.text, /Payments are not set up on this server/);
      assert.doesNotMatch(page.text, /name="plan"/);
      assert.doesNotMatch(page.text, /Billing portal/);

      resetSent(app2);
      const portal = await app2.api.get('/billing?paid=1');
      assert.match(portal.text, /Dodo confirms the payment/);
    } finally {
      await app2.close();
    }

    // Configured products show all three plans.
    const app3 = await startApp();
    try {
      await pairedRouter(app3, 'paid@example.com');
      const page = await app3.api.get('/billing');
      assert.match(page.text, /name="plan" value="monthly"/);
      assert.match(page.text, /name="plan" value="yearly"/);
      assert.match(page.text, /name="plan" value="lifetime"/);
      assert.match(page.text, /\$2 \/ month/);
      assert.match(page.text, /\$15 \/ year/);
      assert.match(page.text, /\$39 once/);
    } finally {
      await app3.close();
    }
  } finally {
    await app.close();
  }
});

test('logs contain only method, path, status and duration', async () => {
  const lines = [];
  const app = await startApp({ overrides: { log: line => lines.push(line) } });
  try {
    await app.api.get('/login/verify?token=supersecrettokenvalue');
    await app.api.postForm('/login', { email: 'secret@example.com' });
    assert.ok(lines.length >= 2);
    for (const line of lines) {
      assert.match(line, /^(GET|POST) \/[^ ?]* \d{3} \d+ms$/);
      assert.equal(line.includes('supersecrettokenvalue'), false);
      assert.equal(line.includes('secret@example.com'), false);
    }
    assert.match(lines[0], /^GET \/login\/verify 400 \d+ms$/);
    assert.match(lines[1], /^POST \/login 200 \d+ms$/);
  } finally {
    await app.close();
  }
});

test('home page renders for signed-out visitors and redirects signed-in users to /routers', async () => {
  const app = await startApp();
  try {
    const home = await app.api.get('/');
    assert.equal(home.status, 200);
    assert.match(home.text, /Create account/);
    assert.match(home.text, /health and DNS history/);
    assert.match(home.text, /Backups the server cannot read/);
    assert.match(home.text, /Settings → Log Storage → Cloud → EasyWRT Cloud/);
    assert.match(home.text, /id="features"/);
    assert.match(home.text, /id="pricing"/);
    assert.match(home.text, /id="self-host"/);
    assert.match(home.text, /id="faq"/);
    assert.match(home.text, /\/public\/img\/router-detail\.png/);
    assert.match(home.text, /\$2 \/ month/);
    assert.match(home.text, /₹149 \/ month/);
    assert.match(home.text, /href="\/privacy"/);
    assert.match(home.text, /href="\/terms"/);
    await signIn(app, 'owner@example.com');
    const signedIn = await app.api.get('/');
    assert.equal(signedIn.status, 303);
    assert.equal(signedIn.headers.get('location'), '/routers');
  } finally {
    await app.close();
  }
});

test('external next values are rejected', async () => {
  const app = await startApp();
  try {
    for (const next of ['//evil.com', 'https://evil.com', '//evil.com/pair']) {
      const c = client(app.base);
      const res = await c.postForm('/login', { email: `u${Math.random().toString(36).slice(2)}@example.com`, next });
      assert.equal(res.status, 200);
      const link = /(http:\/\/\S+)/.exec(app.sent.mail.at(-1).text)[1];
      const url = new URL(link);
      const verified = await c.get(url.pathname + url.search);
      assert.equal(verified.status, 303);
      assert.equal(verified.headers.get('location'), '/routers', next);
    }
  } finally {
    await app.close();
  }
});

test('pairing flow: signed-out visitor signs in, approves and the router gets a token', async () => {
  const app = await startApp();
  try {
    const start = await pairRouter(app, null);
    const c = client(app.base);
    const page = await c.get(`/pair?code=${start.code}`);
    assert.equal(page.status, 200);
    assert.match(page.text, new RegExp(start.code));
    assert.match(page.text, /Sign in or create an account to connect your router/);
    assert.match(page.text, new RegExp(`name="next" value="/pair\\?code=${start.code}"`));
    const before = app.sent.mail.length;
    const sent = await c.postForm('/login', { email: 'new@example.com', next: `/pair?code=${start.code}` });
    assert.equal(sent.status, 200);
    assert.match(sent.text, /Check your email for a sign-in link/);
    assert.match(sent.text, /close this tab or keep it open/);
    const link = /(http:\/\/\S+)/.exec(app.sent.mail[before].text)[1];
    const url = new URL(link);
    const verified = await c.get(url.pathname + url.search);
    assert.equal(verified.status, 303);
    assert.equal(verified.headers.get('location'), `/pair?code=${start.code}`);
    const approve = await c.get(`/pair?code=${start.code}`);
    assert.match(approve.text, /Approve router/);
    assert.match(approve.text, new RegExp(`action="/pair\\?code=${start.code}"`));
    const approved = await c.postForm(`/pair?code=${start.code}`, {});
    assert.equal(approved.status, 303);
    assert.equal(approved.headers.get('location'), '/routers?msg=paired');
    const polled = await app.api.postJson('/v1/pair/poll', { poll: start.poll });
    assert.equal(polled.status, 200);
    assert.equal(polled.data.status, 'ok');
    assert.match(polled.data.token, /^[0-9a-f]{64}$/);

    // Signed-out POST /pair keeps the code through login.
    const c2 = client(app.base);
    const second = await pairRouter(app, null);
    const lost = await c2.postForm(`/pair?code=${second.code}`, {});
    assert.equal(lost.status, 303);
    assert.equal(lost.headers.get('location'), `/login?next=${encodeURIComponent(`/pair?code=${second.code}`)}`);
    const loginPage = await c2.get(lost.headers.get('location'));
    assert.match(loginPage.text, new RegExp(second.code));
    assert.match(loginPage.text, /Sign in or create an account to connect your router/);

    const bogus = await app.api.get('/pair?code=NOPE-NOPE');
    assert.equal(bogus.status, 200);
    assert.match(bogus.text, /expired or not valid/);
    assert.doesNotMatch(bogus.text, /Approve router/);
  } finally {
    await app.close();
  }
});
