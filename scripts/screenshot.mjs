// Seeds a sample account and captures screenshots of the cloud pages with headless Chrome.
// Usage: node scripts/screenshot.mjs
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createHttpServer } from '../server.mjs';
import { run } from '../db.mjs';
import { newToken, hashToken, HOUR, DAY } from '../util.mjs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = new URL('../public/img/', import.meta.url).pathname;
const dataDir = mkdtempSync(join(tmpdir(), 'ewc-shot-'));
const now = Math.floor(Date.now() / 1000);
const ctx = createApp({ env: { DATA_DIR: dataDir }, log: () => {} });
const db = ctx.db;

run(db, 'INSERT INTO users (id, email, created, trial_end) VALUES (1, ?, ?, ?)', 'owner@example.com', now - 30 * DAY, now + 10 * DAY);
run(db, `INSERT INTO subscriptions (user_id, plan, status, period_end, updated) VALUES (1, 'lifetime', 'active', NULL, ?)`, now);
run(db, `INSERT INTO routers (id, user_id, token_hash, name, model, version, created, last_seen)
  VALUES (1, 1, ?, 'Home Router', 'Xiaomi AX3000T', '24.10.2', ?, ?)`, hashToken(newToken()), now - 30 * DAY, now - 20);

const noise = n => { const x = Math.sin(n) * 43758.5453; return x - Math.floor(x); };
// One day of samples every 2 minutes, with an evening peak, noise and one short outage.
for (let at = now - DAY + 120; at <= now; at += 120) {
  const hour = new Date(at * 1000).getUTCHours();
  const evening = Math.max(0, Math.sin(((hour - 10) / 24) * Math.PI * 2));
  const down = at > now - 5 * HOUR && at < now - 5 * HOUR + 480;
  const n = noise(at), n2 = noise(at * 1.7);
  const rx = down ? 0 : Math.round(2.4e6 + evening * 2.1e7 + (n - 0.5) * 4e6);
  const tx = down ? 0 : Math.round(3.5e5 + evening * 2.2e6 + (n2 - 0.5) * 5e5);
  run(db, `INSERT INTO samples (router_id, at, cpu, mem, temp, rx_bps, tx_bps, clients, latency_ms, loss, wan_up)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  at, 5 + evening * 15 + n * 9, 41 + n2 * 3, 47 + evening * 6 + n * 2, rx, tx,
  down ? 0 : 9 + Math.round(evening * 4), down ? 0 : 12 + evening * 6 + n * 9, down ? 100 : n2 * 0.5, down ? 0 : 1);
}

// Hourly rollups for 7 days.
for (let hour = Math.floor((now - 7 * DAY) / HOUR) * HOUR; hour <= now; hour += HOUR) {
  const day = new Date(hour * 1000).getUTCHours();
  const evening = Math.max(0, Math.sin(((day - 10) / 24) * Math.PI * 2));
  const n = noise(hour), n2 = noise(hour * 1.3);
  run(db, `INSERT INTO samples_hourly (router_id, hour, cpu_avg, cpu_max, mem_max, temp_max, rx_bytes, tx_bytes,
    clients_max, latency_avg, loss_avg, down_minutes) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  hour, 5 + evening * 12 + n * 4, 18 + evening * 24 + n2 * 6, 43 + n * 2, 48 + evening * 6 + n2 * 2,
  Math.round((3.4e6 + evening * 2.1e7 + (n - 0.5) * 6e6) * 3600),
  Math.round((3.5e5 + evening * 2.2e6 + (n2 - 0.5) * 8e5) * 3600),
  11 + Math.round(evening * 3), 12 + evening * 6 + n * 6, 0.2, 0);
}

const devices = [
  ['02:00:5e:10:00:01', 'Living room TV', 42e9, 2.1e9],
  ['02:00:5e:10:00:02', 'Work laptop', 18e9, 3.4e9],
  ['02:00:5e:10:00:03', 'Kitchen tablet', 6.2e9, 0.4e9],
  ['02:00:5e:10:00:04', 'Bedroom speaker', 3.1e9, 0.2e9],
  ['02:00:5e:10:00:05', 'Guest phone', 1.8e9, 0.3e9],
];
for (const [mac, name, rx, tx] of devices) {
  run(db, 'INSERT INTO devices (router_id, mac, name, first_seen, last_seen) VALUES (1, ?, ?, ?, ?)',
    mac, name, now - 20 * DAY, now - 60);
  run(db, 'INSERT INTO device_traffic (router_id, mac, hour, rx_bytes, tx_bytes) VALUES (1, ?, ?, ?, ?)',
    mac, Math.floor((now - HOUR) / HOUR) * HOUR, Math.round(rx / 24), Math.round(tx / 24));
}

const domains = { 'github.com': 1420, 'youtube.com': 1180, 'google.com': 940, 'whatsapp.net': 620,
  'reddit.com': 310, 'openwrt.org': 180, 'wikipedia.org': 140 };
for (let i = 0; i < 8; i++) {
  const at = now - i * 3 * HOUR - 300;
  run(db, `INSERT INTO snapshots (router_id, id, since, at, domains, total, dropped) VALUES (1, ?, ?, ?, ?, ?, ?)`,
    `snap-${i}`, at - 3 * HOUR, at, JSON.stringify(domains), 4790, 212);
}

for (let i = 0; i < 5; i++) {
  run(db, 'INSERT INTO backups (router_id, at, size, sha256) VALUES (1, ?, ?, ?)',
    now - i * DAY - 4 * HOUR, 48213 + i * 310, 'a'.repeat(64));
}

run(db, `INSERT INTO actions (router_id, type, args, created, expires, status, result)
  VALUES (1, 'speedtest', '{}', ?, ?, 'done', 'Download 482 Mbps, upload 61 Mbps')`, now - 2 * HOUR, now - 2 * HOUR + 600);
run(db, `INSERT INTO actions (router_id, type, args, created, expires, status, result)
  VALUES (1, 'wifi_restart', '{}', ?, ?, 'done', 'Wi-Fi restarted')`, now - DAY, now - DAY + 600);

const server = createHttpServer(ctx);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
ctx.baseUrl = `http://localhost:${port}`;

async function capture(page, file, size = '1280,900') {
  const token = `${newToken()}.${Buffer.from(page).toString('base64url')}`;
  run(db, 'INSERT INTO login_tokens (hash, user_id, expires) VALUES (?, 1, ?)', hashToken(token), now + 300);
  const profile = mkdtempSync(join(tmpdir(), 'ewc-chrome-'));
  const out = join(OUT, file);
  rmSync(out, { force: true });
  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--virtual-time-budget=3000', `--user-data-dir=${profile}`, `--window-size=${size}`,
    `--screenshot=${out}`, `http://localhost:${port}/login/verify?token=${token}`,
  ], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      if (existsSync(out) && statSync(out).size > 1000) break;
    }
    if (!existsSync(out)) throw new Error(`Chrome did not write ${file}`);
  } finally {
    child.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  }
  console.log(`public/img/${file}`);
}

try {
  await capture('/routers/1', 'router-detail.png');
  await capture('/routers/1?range=7d', 'router-history.png');
  await capture('/routers', 'routers.png');
} finally {
  await new Promise(resolve => server.close(resolve));
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
}
