import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createHttpServer } from '../server.mjs';
import { openMemoryDb } from '../db.mjs';

export const T0 = 1800000000;

export async function startApp(options = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'ewc-test-'));
  let now = options.now ?? T0;
  const sent = { mail: [], telegram: [], discord: [], dodo: [] };
  const ctx = createApp({
    env: options.env ?? {},
    db: openMemoryDb(),
    dataDir,
    baseUrl: 'http://cloud.test',
    products: options.products ?? { monthly: 'p_monthly', yearly: 'p_yearly', lifetime: 'p_lifetime' },
    now: () => now,
    log: () => {},
    mail: {
      send: async (message) => {
        if (options.mailFails) throw new Error('mail down');
        sent.mail.push(message);
      },
    },
    telegram: {
      send: async (chatId, text) => { sent.telegram.push({ chatId, text }); },
    },
    discord: {
      send: async (url, text) => { sent.discord.push({ url, text }); },
    },
    dodo: options.dodo ?? {
      checkout: async (args) => {
        sent.dodo.push(args);
        return { url: 'https://checkout.dodo.test/pay' };
      },
      portal: async () => 'https://portal.dodo.test/session',
    },
    ...(options.overrides ?? {}),
  });
  const server = createHttpServer(ctx);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  ctx.baseUrl = base;
  const api = client(base);
  return {
    ctx, server, base, api, sent, dataDir,
    get now() { return now; },
    setNow(value) { now = value; },
    advance(seconds) { now += seconds; },
    async close() {
      await new Promise(resolve => server.close(resolve));
      try { ctx.db.close(); } catch { /* closed */ }
    },
  };
}

export function client(base) {
  const jar = new Map();
  async function request(method, path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    if (options.cookie !== false && jar.size) {
      headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (options.auth) headers.Authorization = `Bearer ${options.auth}`;
    let payload;
    if (options.raw !== undefined) {
      payload = options.raw;
    } else if (options.form !== undefined) {
      payload = new URLSearchParams(options.form).toString();
      headers['Content-Type'] ??= 'application/x-www-form-urlencoded';
    } else if (options.json !== undefined) {
      payload = JSON.stringify(options.json);
      headers['Content-Type'] ??= 'application/json';
    }
    const response = await fetch(base + path, { method, headers, body: payload, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const index = pair.indexOf('=');
      const key = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value) jar.set(key, value); else jar.delete(key);
    }
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: response.status, headers: response.headers, text, data };
  }
  return {
    jar,
    request,
    get: (path, options) => request('GET', path, options),
    api: (path, options) => request('GET', path, { ...options, cookie: false }),
    apiGet: (path, auth) => request('GET', path, { cookie: false, auth }),
    postJson: (path, body, options = {}) => request('POST', path, { ...options, json: body, cookie: false }),
    putBinary: (path, body, auth, options = {}) => request('PUT', path, {
      ...options, cookie: false, raw: body, auth,
      headers: { 'Content-Type': 'application/octet-stream', ...(options.headers ?? {}) },
    }),
    // Calls the console API the way the browser app does: JSON with the page's Origin.
    app: (path, options) => request('GET', `/app-api${path}`, options),
    post: (path, body, options = {}) => request('POST', `/app-api${path}`, {
      ...options, json: body, headers: { Origin: base, ...(options.headers ?? {}) },
    }),
  };
}

export async function signIn(app, email, next) {
  const mailStart = app.sent.mail.length;
  const form = { email };
  if (next) form.next = next;
  const response = await app.api.post('/login', form);
  if (response.status !== 200) throw new Error(`login failed: ${response.status}`);
  const message = app.sent.mail[mailStart];
  const link = /(http:\/\/\S+)/.exec(message.text)[1];
  const url = new URL(link);
  const verified = await app.api.get(url.pathname + url.search);
  if (verified.status !== 303 && verified.status !== 302) throw new Error(`verify failed: ${verified.status}`);
  return verified.headers.get('location');
}

export async function pairRouter(app, email, options = {}) {
  const start = await app.api.postJson('/v1/pair', { model: options.model ?? 'Xiaomi AX3000T', version: '1.0.0' });
  if (start.status !== 200) throw new Error(`pair start failed: ${start.status}`);
  if (email) {
    if (!app.api.jar.has('sid')) await signIn(app, email);
    const approve = await app.api.post('/pair', { code: start.data.code });
    if (approve.status !== 200) throw new Error(`pair approve failed: ${approve.status}`);
  }
  return start.data;
}

export async function pollPair(app, poll) {
  return app.api.postJson('/v1/pair/poll', { poll });
}

export async function pairedRouter(app, email, options = {}) {
  const started = await pairRouter(app, email, options);
  const polled = await pollPair(app, started.poll);
  if (polled.status !== 200 || polled.data.status !== 'ok') throw new Error(`pair poll failed: ${polled.status}`);
  return { token: polled.data.token, id: polled.data.router_id, code: started.code };
}

export function resetSent(app) {
  app.sent.mail.length = 0;
  app.sent.telegram.length = 0;
  app.sent.discord.length = 0;
  app.sent.dodo.length = 0;
}

export function checkinBody(overrides = {}) {
  return {
    model: 'Xiaomi AX3000T',
    version: '24.10.1',
    cpu: 12.5,
    mem: 40,
    temp: 51,
    rx_bps: 1000,
    tx_bps: 500,
    clients: 3,
    latency_ms: 12,
    loss: 0,
    wan: { up: true },
    ...overrides,
  };
}

export async function checkin(app, token, overrides = {}) {
  return app.api.request('POST', '/v1/checkin', {
    cookie: false, auth: token, json: checkinBody(overrides),
  });
}

export function webhookSign(secret, id, timestamp, body) {
  return import('node:crypto').then(({ createHmac }) => {
    return createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64'))
      .update(`${id}.${timestamp}.${body}`)
      .digest('base64');
  });
}
