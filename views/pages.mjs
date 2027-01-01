import { esc, fmtAgo, fmtBytes, fmtDate } from '../util.mjs';

export const RULE_LABELS = {
  offline: 'Router offline and back online',
  wan_down: 'Internet was down',
  new_device: 'New device joined',
  high_cpu: 'High CPU',
  high_mem: 'High memory',
  high_temp: 'High temperature',
  backup_missing: 'Backup missing',
};

const ACTION_STATUS = {
  pending: 'Waiting for router', sent: 'Sent to router', done: 'Done', failed: 'Failed', expired: 'Expired',
};

function chartFigure(chart) {
  return `<figure class="chart" data-chart="${esc(JSON.stringify(chart))}" role="img" aria-label="${esc(chart.title)}"></figure>`;
}

export function layout({ title, user, current = '', landing = false, body }) {
  const brand = `<a class="brand" href="/"><img src="/public/logo.svg" alt="" width="24" height="24"><span>EasyWRT Cloud</span></a>`;
  const anchors = [['#features', 'Features'], ['#pricing', 'Pricing'], ['#self-host', 'Self-host'], ['#faq', 'FAQ']];
  const siteLinks = `${anchors.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')}
      <a href="https://github.com/wpfyorg/easywrt-cloud">GitHub</a>
      <a href="/login">Sign in</a>
      <a class="button" href="/login">Create account</a>`;
  let nav;
  if (user) {
    nav = `<nav class="site-nav" aria-label="Main">
      ${[['routers', '/routers', 'Routers'], ['alerts', '/alerts', 'Alerts'], ['billing', '/billing', 'Billing'], ['account', '/account', 'Account']]
    .map(([key, href, label]) => `<a href="${href}"${current === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
      <form method="post" action="/logout" class="inline"><button type="submit" class="link">Sign out</button></form>
    </nav>`;
  } else if (landing) {
    nav = `<nav class="site-nav desktop-nav" aria-label="Main">${siteLinks}</nav>
    <details class="menu mobile-nav"><summary>Menu</summary><nav aria-label="Menu">${siteLinks}</nav></details>`;
  } else {
    nav = `<nav class="site-nav" aria-label="Main"><a href="/login">Sign in</a><a class="button" href="/login">Create account</a></nav>`;
  }
  const footer = `<footer class="site-footer"><div class="wrap">
  <div class="footer-grid">
    <div class="footer-about">
      <a class="brand" href="/"><img src="/public/logo.svg" alt="" width="24" height="24"><span>EasyWRT Cloud</span></a>
      <p>Optional monitoring, alerts and encrypted backups for routers running EasyWRT.</p>
    </div>
    <div><h3>Product</h3><ul>
      <li><a href="/#features">Features</a></li>
      <li><a href="/#pricing">Pricing</a></li>
      <li><a href="/#self-host">Self-host</a></li>
      <li><a href="/#faq">FAQ</a></li>
    </ul></div>
    <div><h3>Source</h3><ul>
      <li><a href="https://github.com/wpfyorg/EasyWRT">EasyWRT</a></li>
      <li><a href="https://github.com/wpfyorg/easywrt-cloud">EasyWRT Cloud</a></li>
      <li><a href="https://github.com/wpfyorg/easywrt-cloud/blob/main/LICENSE">AGPL-3.0 license</a></li>
    </ul></div>
    <div><h3>Legal</h3><ul>
      <li><a href="/privacy">Privacy</a></li>
      <li><a href="/terms">Terms</a></li>
    </ul></div>
  </div>
  <div class="footer-bottom">
    <span>Data is stored in Oracle US East (Ashburn).</span>
    <span>EasyWRT Cloud is optional. Everything on the router works without an account.</span>
  </div>
</div></footer>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · EasyWRT Cloud</title>
<link rel="stylesheet" href="/public/app.css">
<link rel="icon" href="/public/logo.svg" type="image/svg+xml">
</head>
<body>
<header class="site-header"><div class="wrap bar">
  ${brand}
  ${nav}
</div></header>
<main class="wrap${landing ? ' landing' : ''}">
${body}
</main>
${footer}
<script src="/public/chart.js" defer></script>
</body>
</html>`;
}

function notices(notice, error) {
  return `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}`;
}

export function pageLogin({ next, sent, seq, notice, error, pairCode }) {
  const nextField = next ? `<input type="hidden" name="next" value="${esc(next)}">` : '';
  let code = pairCode || null;
  if (!code && typeof next === 'string' && next.startsWith('/pair?code=')) {
    try { code = decodeURIComponent(next.slice('/pair?code='.length)); } catch { code = null; }
  }
  const pair = code ? `<p>Sign in or create an account to connect your router.</p>
<p class="pair-code">${esc(code)}</p>` : '';
  const body = `<h1>Sign in or create an account</h1>
${notices(notice, error)}
${pair}
${sent ? '<p class="notice" role="status">Check your email for a sign-in link. It works once and expires in 15 minutes. You can close this tab or keep it open.</p>' : ''}
<form method="post" action="/login" class="stack narrow">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254"${seq ? ` value="${esc(seq)}"` : ''}>
  ${nextField}
  <button type="submit">Send sign-in link</button>
</form>
<p class="muted">No password. The link signs you in, and creates an account if you are new.</p>`;
  return layout({ title: 'Sign in or create an account', body });
}

export function pageHome({ user, plans, free, premium, lifetimeCap }) {
  const history = limits => limits.historyDays >= 365 ? '1 year' : `${limits.historyDays} days`;
  const backupWord = n => n === 1 ? 'Latest 1 backup' : `Latest ${esc(n)} backups`;
  const trial = `<p class="muted trial">New accounts get a 14-day Premium trial when the first router connects. No card needed. When Premium ends, the account returns to Free limits after a 14-day grace period.</p>`;

  const alertsDiagram = `<svg class="diagram" viewBox="0 0 480 210" role="img" aria-label="A router that stops checking in triggers an alert sent by email, Telegram or Discord.">
  <rect class="dg-box" x="8" y="70" width="130" height="70" rx="6"/>
  <text class="dg-title" x="73" y="98" text-anchor="middle">Home router</text>
  <text class="dg-sub" x="73" y="118" text-anchor="middle">misses check-ins</text>
  <path class="dg-line" d="M138 105 H188" marker-end="url(#arrow-a)"/>
  <text class="dg-sub" x="163" y="94" text-anchor="middle">1 min</text>
  <rect class="dg-box" x="188" y="70" width="130" height="70" rx="6"/>
  <text class="dg-title" x="253" y="98" text-anchor="middle">EasyWRT Cloud</text>
  <text class="dg-sub" x="253" y="118" text-anchor="middle">checks the rule</text>
  <path class="dg-line" d="M318 105 H368" marker-end="url(#arrow-a)"/>
  <rect class="dg-box" x="368" y="18" width="104" height="38" rx="6"/>
  <text class="dg-title" x="420" y="42" text-anchor="middle">Email</text>
  <rect class="dg-box" x="368" y="86" width="104" height="38" rx="6"/>
  <text class="dg-title" x="420" y="110" text-anchor="middle">Telegram</text>
  <rect class="dg-box" x="368" y="154" width="104" height="38" rx="6"/>
  <text class="dg-title" x="420" y="178" text-anchor="middle">Discord</text>
  <defs><marker id="arrow-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="dg-arrow" d="M0 0 L10 5 L0 10 z"/></marker></defs>
</svg>`;

  const backupDiagram = `<svg class="diagram" viewBox="0 0 480 200" role="img" aria-label="Router settings are encrypted on the router with your passphrase, uploaded as an encrypted file, and stored by the server which cannot read it.">
  <rect class="dg-box" x="8" y="42" width="150" height="106" rx="6"/>
  <text class="dg-title" x="83" y="68" text-anchor="middle">On the router</text>
  <text class="dg-sub" x="83" y="88" text-anchor="middle">router config</text>
  <text class="dg-sub" x="83" y="104" text-anchor="middle">encrypted with</text>
  <text class="dg-sub" x="83" y="120" text-anchor="middle">your passphrase</text>
  <path class="dg-line" d="M158 95 H196" marker-end="url(#arrow-b)"/>
  <text class="dg-sub" x="177" y="84" text-anchor="middle">HTTPS</text>
  <rect class="dg-box" x="196" y="42" width="120" height="106" rx="6"/>
  <text class="dg-title" x="256" y="88" text-anchor="middle">Encrypted file</text>
  <text class="dg-sub" x="256" y="107" text-anchor="middle">.ewb</text>
  <path class="dg-line" d="M316 95 H364" marker-end="url(#arrow-b)"/>
  <rect class="dg-box" x="364" y="42" width="108" height="106" rx="6"/>
  <text class="dg-title" x="418" y="78" text-anchor="middle">Cloud storage</text>
  <text class="dg-sub" x="418" y="97" text-anchor="middle">stores the file</text>
  <text class="dg-sub" x="418" y="113" text-anchor="middle">cannot read it</text>
  <defs><marker id="arrow-b" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="dg-arrow" d="M0 0 L10 5 L0 10 z"/></marker></defs>
</svg>`;

  const flowDiagram = `<svg class="diagram wide" viewBox="0 0 760 200" role="img" aria-label="The router sends an outbound HTTPS check-in every minute to EasyWRT Cloud. The cloud stores history and backups and sends alerts; the router collects pending actions at its next check-in.">
  <rect class="dg-box" x="8" y="55" width="160" height="90" rx="6"/>
  <text class="dg-title" x="88" y="88" text-anchor="middle">Home router</text>
  <text class="dg-sub" x="88" y="108" text-anchor="middle">EasyWRT</text>
  <text class="dg-sub" x="88" y="126" text-anchor="middle">outbound HTTPS only</text>
  <path class="dg-line" d="M168 82 H286" marker-end="url(#arrow-c)"/>
  <text class="dg-sub" x="227" y="72" text-anchor="middle">check-in every minute</text>
  <path class="dg-line" d="M286 120 H168" marker-end="url(#arrow-c)"/>
  <text class="dg-sub" x="227" y="138" text-anchor="middle">pending actions</text>
  <rect class="dg-box" x="286" y="55" width="160" height="90" rx="6"/>
  <text class="dg-title" x="366" y="88" text-anchor="middle">EasyWRT Cloud</text>
  <text class="dg-sub" x="366" y="108" text-anchor="middle">history, backups, rules</text>
  <text class="dg-sub" x="366" y="126" text-anchor="middle">SQLite on one server</text>
  <path class="dg-line" d="M446 82 H556" marker-end="url(#arrow-c)"/>
  <path class="dg-line" d="M446 120 H556" marker-end="url(#arrow-c)"/>
  <rect class="dg-box" x="556" y="18" width="196" height="46" rx="6"/>
  <text class="dg-title" x="654" y="46" text-anchor="middle">Email, Telegram, Discord</text>
  <rect class="dg-box" x="556" y="82" width="196" height="46" rx="6"/>
  <text class="dg-title" x="654" y="110" text-anchor="middle">Browser dashboard</text>
  <rect class="dg-box" x="556" y="146" width="196" height="46" rx="6"/>
  <text class="dg-title" x="654" y="174" text-anchor="middle">Encrypted backup download</text>
  <defs><marker id="arrow-c" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="dg-arrow" d="M0 0 L10 5 L0 10 z"/></marker></defs>
</svg>`;

  const body = `<section class="hero">
  <h1>See how your home router is doing, from anywhere.</h1>
  <p class="hero-sub">EasyWRT Cloud checks in with your router every minute, keeps its health and DNS history, sends alerts when something breaks, and stores encrypted backups of its settings.</p>
  <div class="actions">
    <a class="button" href="/login">Create account</a>
    <a class="button secondary" href="https://github.com/wpfyorg/easywrt-cloud">View source</a>
  </div>
  <figure class="shot hero-shot">
    <img src="/public/img/router-detail.png" width="1280" height="900" alt="EasyWRT Cloud router page for a home router: online status, throughput, latency, client and temperature charts, top devices, DNS history, backups and remote actions.">
  </figure>
</section>

<section class="facts" aria-label="At a glance">
  <ul class="fact-row">
    <li><strong>Open source</strong><span>Server code is AGPL-3.0.</span></li>
    <li><strong>No ports to open</strong><span>The router only makes outbound HTTPS requests.</span></li>
    <li><strong>Encrypted backups</strong><span>Encrypted on the router. The server cannot read them.</span></li>
    <li><strong>Free plan</strong><span>7 days of history and offline email alerts.</span></li>
  </ul>
</section>

<section class="section" id="features">
  <h2 class="section-title">What it does</h2>
  <p class="section-intro">EasyWRT Cloud is optional. Everything on the router works without an account.</p>
  <div class="feature-list">
    <article class="feature">
      <div class="feature-copy">
        <h3>Alerts that say what changed</h3>
        <p>Router offline, internet down, a new device joined, or CPU, memory or temperature went too high. EasyWRT Cloud checks the rules and sends the alert by email, Telegram or Discord.</p>
        <p class="muted">It also tells you when a backup is missing.</p>
      </div>
      <div class="feature-art">${alertsDiagram}</div>
    </article>

    <article class="feature">
      <div class="feature-copy">
        <h3>History you can look back on</h3>
        <p>Every check-in adds CPU, memory, temperature, throughput, connected clients, latency and WAN state. Free keeps ${esc(history(free))} of history; Premium keeps ${esc(history(premium))}.</p>
        <p>DNS history keeps query totals. Domain names are stored only if you turn on domain uploads on the router.</p>
      </div>
      <figure class="shot feature-shot">
        <img src="/public/img/router-history.png" width="1280" height="900" loading="lazy" alt="EasyWRT Cloud router page with 7 days of throughput, CPU, memory, temperature, latency and client charts.">
      </figure>
    </article>

    <article class="feature">
      <div class="feature-copy">
        <h3>Backups the server cannot read</h3>
        <p>Your router config is encrypted on the router with your passphrase before it is uploaded. The server stores the encrypted file and cannot open it.</p>
        <p class="muted">Keep your passphrase safe: a lost passphrase cannot be recovered. Backups need OpenWrt 23.05 or newer.</p>
      </div>
      <div class="feature-art">${backupDiagram}</div>
    </article>

    <article class="feature">
      <div class="feature-copy">
        <h3>Small fixes without logging in to the router</h3>
        <p>Ask the router to reboot, restart Wi-Fi, run a speed test or pause AdGuard filtering. The router picks up the request at its next check-in and runs only actions from a fixed list. Requests expire after 10 minutes.</p>
        <ul class="action-list">
          <li>Reboot</li>
          <li>Restart Wi-Fi</li>
          <li>Run speed test</li>
          <li>Pause AdGuard filtering</li>
        </ul>
        <p class="muted">Included in Premium and during the trial.</p>
      </div>
    </article>
  </div>
</section>

<section class="section" id="how">
  <h2 class="section-title">How it works</h2>
  <div class="diagram-wrap">${flowDiagram}</div>
  <ol class="steps">
    <li>
      <h3>Install EasyWRT and connect</h3>
      <p>On the router, open Settings → Log Storage → Cloud → EasyWRT Cloud and press Connect. The router shows a code. Sign in or create an account, then approve the router.</p>
    </li>
    <li>
      <h3>The router checks in every minute</h3>
      <p>It sends one outbound HTTPS request with health readings and picks up any pending action. No ports are opened and there is no tunnel.</p>
    </li>
    <li>
      <h3>Watch, get alerts, restore a backup</h3>
      <p>Open the dashboard in any browser, get notified when something changes, and download a backup when you need to restore the config.</p>
    </li>
  </ol>
  <div class="sent-grid">
    <div>
      <h3>What is sent</h3>
      <ul>
        <li>CPU, memory, temperature, throughput, client count, latency and WAN state</li>
        <li>DNS query totals, or domain names only if you turn that on</li>
        <li>The encrypted backup file</li>
        <li>Device names, MAC addresses and traffic totals when device reporting is on</li>
      </ul>
    </div>
    <div>
      <h3>What is never sent</h3>
      <ul>
        <li>Your backup passphrase or readable backup contents</li>
        <li>Your router admin password</li>
        <li>Browsing history, unless you opt in to domain uploads</li>
        <li>Any way for the server to connect to your router</li>
      </ul>
    </div>
  </div>
</section>

<section class="section" id="router">
  <h2 class="section-title">EasyWRT itself is free</h2>
  <p class="section-intro">EasyWRT is a GPL web interface for OpenWrt: dashboard, clients, Wi-Fi, AdGuard Home, policy routing and more. Every router feature works without a Cloud account. Cloud is an optional extra you turn on in Settings → Log Storage → Cloud.</p>
  <div class="shots-two">
    <figure class="shot">
      <img src="/public/img/easywrt-dashboard.png" loading="lazy" alt="EasyWRT dashboard showing live throughput, router health and AdGuard Home counts.">
    </figure>
    <figure class="shot">
      <img src="/public/img/easywrt-clients.png" loading="lazy" alt="EasyWRT clients page listing connected devices with connection type, signal and traffic.">
    </figure>
  </div>
  <p class="router-link"><a href="https://github.com/wpfyorg/EasyWRT">EasyWRT on GitHub</a></p>
</section>

<section class="section" id="self-host">
  <h2 class="section-title">Self-host or let us run it</h2>
  <p class="section-intro">The server is open source under AGPL-3.0. You can run it yourself with Node 22 and SQLite, or use the hosted service.</p>
  <div class="table-scroll">
  <table class="table compare">
    <thead><tr><th></th><th>Self-hosted</th><th>Hosted</th></tr></thead>
    <tbody>
      <tr><td>Cost</td><td>Free</td><td>Free plan, or Premium from ${esc(plans.monthly.priceUsd)}</td></tr>
      <tr><td>Who runs the server</td><td>You, on your own server</td><td>We do</td></tr>
      <tr><td>Where data is stored</td><td>Wherever you host it</td><td>Oracle US East (Ashburn)</td></tr>
      <tr><td>Limits</td><td>None. You set retention and storage</td><td>Free: ${esc(history(free))} history, latest ${esc(free.backups)} backup, ${esc(free.routers)} router. Premium: ${esc(history(premium))}, ${esc(premium.backups)} backups, ${esc(premium.routers)} routers, all alerts and remote actions</td></tr>
      <tr><td>Updates</td><td>You pull and restart</td><td>Included</td></tr>
      <tr><td>Setup</td><td>Node 22, SQLite and the steps in the README</td><td>Create an account and approve the router</td></tr>
    </tbody>
  </table>
  </div>
  <p class="muted">The Cloudflare Worker and Turso options in EasyWRT remain as self-host choices too.</p>
</section>

<section class="section" id="pricing">
  <h2 class="section-title">Pricing</h2>
  <div class="plans">
    <div class="plan">
      <h3>Free</h3>
      <p class="plan-price">$0</p>
      <ul class="plan-list">
        <li>${esc(history(free))} of health and DNS history</li>
        <li>${backupWord(free.backups)}</li>
        <li>Router offline alerts by email</li>
        <li>${esc(free.routers)} router</li>
      </ul>
      <a class="button secondary" href="/login">Create account</a>
    </div>
    <div class="plan plan-featured">
      <h3>Premium</h3>
      <p class="plan-price">${esc(plans.monthly.priceUsd)}</p>
      <p class="plan-alt">${esc(plans.yearly.priceUsd)} · ${esc(plans.lifetime.priceUsd)} for lifetime (first ${esc(lifetimeCap)})</p>
      <p class="plan-alt">In India: ${esc(plans.monthly.priceInr)} · ${esc(plans.yearly.priceInr)} · ${esc(plans.lifetime.priceInr)}</p>
      <ul class="plan-list">
        <li>${esc(history(premium))} of health and DNS history</li>
        <li>${backupWord(premium.backups)}</li>
        <li>All alerts by email, Telegram and Discord</li>
        <li>Remote actions: reboot, restart Wi-Fi, speed test, pause AdGuard</li>
        <li>${esc(premium.routers)} routers</li>
      </ul>
      <a class="button" href="/login">Start free trial</a>
    </div>
  </div>
  ${trial}
</section>

<section class="section" id="faq">
  <h2 class="section-title">Questions</h2>
  <div class="faq">
    <details>
      <summary>Do I need an account to use EasyWRT?</summary>
      <p>No. EasyWRT is free and every router feature works without an account. EasyWRT Cloud is optional.</p>
    </details>
    <details>
      <summary>What data is sent to EasyWRT Cloud?</summary>
      <p>The router sends CPU, memory, temperature, throughput, connected client count, latency, WAN state and DNS query totals. Domain names are sent only if you turn on domain uploads on the router. Device names and MAC addresses are sent when device reporting is on. Backups are sent as encrypted files.</p>
    </details>
    <details>
      <summary>Can you read my backups?</summary>
      <p>No. Backups are encrypted on the router with your passphrase before upload. The server stores the encrypted file and has no way to decrypt it.</p>
    </details>
    <details>
      <summary>What happens if I lose my passphrase?</summary>
      <p>The backup cannot be recovered. Nobody, including us, can decrypt it without the passphrase. Keep it somewhere safe.</p>
    </details>
    <details>
      <summary>Which OpenWrt versions are supported?</summary>
      <p>EasyWRT runs on OpenWrt. Encrypted backups need OpenWrt 23.05 or newer.</p>
    </details>
    <details>
      <summary>Can I self-host EasyWRT Cloud?</summary>
      <p>Yes. The server is AGPL-3.0, runs on Node 22 with SQLite, and the README has the steps. The Cloudflare Worker and Turso options in EasyWRT are still available as self-host choices.</p>
    </details>
    <details>
      <summary>Where is my data stored?</summary>
      <p>On the hosted service, data is stored in Oracle Cloud US East (Ashburn). Self-hosted data stays wherever you run the server. See the <a href="/privacy">privacy policy</a>.</p>
    </details>
    <details>
      <summary>How do I cancel or delete my data?</summary>
      <p>Cancel a subscription from the billing portal. Export your data as JSON or delete your account on the Account page; deleting removes your routers, history, backups and alert settings. Disconnecting a single router deletes its data too.</p>
    </details>
  </div>
</section>

<section class="section final-cta">
  <h2>Start with a free account</h2>
  <p>Connect a router, watch it for a few days, and decide if Premium is worth it. The free plan stays free.</p>
  <div class="actions">
    <a class="button" href="/login">Create account</a>
    <a class="button secondary" href="/login">Sign in</a>
  </div>
</section>`;
  return layout({ title: 'Router monitoring, alerts and encrypted backups', user, landing: true, body });
}

export function pageMessage({ title, text, user }) {
  const body = `<h1>${esc(title)}</h1><p>${esc(text)}</p>${user ? '' : '<p><a href="/login">Sign in</a></p>'}`;
  return layout({ title, user, body });
}

export function pagePair({ user, code, next, notice, error, invalid }) {
  const action = code ? `/pair?code=${encodeURIComponent(code)}` : '/pair';
  let body;
  if (!user) {
    body = `<h1>Pair a router</h1>
${notices(notice, error)}
${code ? `<p class="pair-code">${esc(code)}</p>` : ''}
${invalid ? `<p class="error" role="alert">${esc(invalid)}</p>` : ''}
<p>Sign in or create an account to connect your router.</p>
<form method="post" action="/login" class="stack narrow">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
  <input type="hidden" name="next" value="${esc(next)}">
  <button type="submit">Send sign-in link</button>
</form>`;
  } else if (code) {
    body = `<h1>Approve router</h1>
${notices(notice, error)}
${invalid ? `<p class="error" role="alert">${esc(invalid)}</p>`
    : `<p>Check that this code matches the one on your router.</p>
<p class="pair-code">${esc(code)}</p>
<form method="post" action="${esc(action)}" class="stack narrow">
  <button type="submit">Approve</button>
</form>`}`;
  } else {
    body = `<h1>Pair a router</h1>
${notices(notice, error)}
<p>Enter the code shown on your router.</p>
<form method="get" action="/pair" class="stack narrow">
  <label for="code">Pairing code</label>
  <input id="code" name="code" required maxlength="16" autocomplete="off" placeholder="K7QM-29XD">
  <button type="submit">Continue</button>
</form>`;
  }
  return layout({ title: 'Pair a router', user, body });
}

export function pageRouters({ user, routers, now, limits, notice, error }) {
  const items = routers.map(router => {
    const online = router.last_seen && now - router.last_seen < 300;
    const spark = router.spark
      ? `<figure class="spark" data-chart="${esc(JSON.stringify(router.spark))}" role="img" aria-label="Throughput, last 24 hours"></figure>`
      : '<span class="muted">No traffic data</span>';
    return `<li class="router-row">
  <div>
    <a class="router-name" href="/routers/${router.id}">${esc(router.name || `Router ${router.id}`)}</a>
    <div class="meta">${esc(router.model || 'Unknown model')}${router.version ? ` · firmware ${esc(router.version)}` : ''} · last seen ${esc(fmtAgo(now, router.last_seen))}</div>
  </div>
  <div class="router-state">${online ? '<span class="status">Online</span>' : '<span class="status status-offline">Offline</span>'}</div>
  <div class="router-spark">${spark}</div>
</li>`;
  }).join('\n');
  const body = `<div class="page-head">
  <h1>Routers</h1>
  <a class="button" href="/pair">Pair a router</a>
</div>
${notices(notice, error)}
<p class="muted">${routers.length} of ${limits.routers} routers on your plan.</p>
${routers.length ? `<ul class="router-list">${items}</ul>` : `<div class="empty">
  <p>No routers paired yet.</p>
  <p>In EasyWRT on the router, open Settings → Log Storage → Cloud, choose EasyWRT Cloud and select Connect. Then approve the router here with the code it shows.</p>
</div>`}`;
  return layout({ title: 'Routers', user, current: 'routers', body });
}

export function pageRouterDetail({
  user, router, now, premium, range, rangeOptions, charts, devices, dns, backups, actions, history, otherRouters, error, notice,
}) {
  const online = router.last_seen && now - router.last_seen < 300;
  const ranges = rangeOptions.map(option => option.allowed
    ? (option.value === range
      ? `<span class="range current" aria-current="true">${esc(option.label)}</span>`
      : `<a class="range" href="/routers/${router.id}?range=${option.value}">${esc(option.label)}</a>`)
    : `<span class="range locked" title="Available on Premium">${esc(option.label)} <span class="muted">Premium</span></span>`).join('');

  const chartBlocks = charts.map(item => `<div class="chart-block">
  <h3>${esc(item.title)}</h3>
  ${item.chart ? chartFigure(item.chart) : '<p class="muted">No data yet.</p>'}
</div>`).join('\n');

  const deviceRows = devices.map(device => `<tr>
  <td>${esc(device.name || 'Unknown device')}</td>
  <td><code>${esc(device.mac)}</code></td>
  <td>${esc(fmtBytes(device.rx))}</td>
  <td>${esc(fmtBytes(device.tx))}</td>
</tr>`).join('');

  const dnsRows = dns.domains.slice(0, 20).map(domain => `<tr>
  <td>${esc(domain.name)}</td><td>${esc(domain.queries)}</td>
</tr>`).join('');

  const backupRows = backups.map(backup => `<tr>
  <td>${esc(fmtDate(backup.at))}</td><td>${esc(fmtBytes(backup.size))}</td>
</tr>`).join('');

  const actionRows = actions.map(action => `<tr>
  <td>${esc(fmtDate(action.created))}</td>
  <td>${esc(action.type)}</td>
  <td>${esc(ACTION_STATUS[action.status] || action.status)}</td>
  <td>${esc(action.result || '')}</td>
</tr>`).join('');

  const actionForm = (type, label, confirmText, extra = '') => `<form method="post" action="/routers/${router.id}/actions" data-confirm="${esc(confirmText)}" class="action-form">
  <input type="hidden" name="type" value="${type}">
  ${extra}
  <button type="submit">${esc(label)}</button>
</form>`;

  const actionsSection = premium ? `<p class="muted">The router runs an action at its next check-in. Actions expire after 10 minutes.</p>
<div class="action-grid">
  ${actionForm('reboot', 'Reboot', 'Reboot this router?')}
  ${actionForm('wifi_restart', 'Restart Wi-Fi', 'Restart Wi-Fi on this router?')}
  ${actionForm('speedtest', 'Run speed test', 'Start a speed test on this router?')}
  ${actionForm('adguard_pause', 'Pause AdGuard', 'Pause AdGuard Home on this router?',
    `<label>Minutes <input type="number" name="minutes" min="5" max="240" value="15" required></label>
     <label>Client (optional) <input type="text" name="client" maxlength="64"></label>`)}
  ${actionForm('block_device', 'Block device', 'Block this device?',
    '<label>MAC address <input type="text" name="mac" required maxlength="17" placeholder="aa:bb:cc:dd:ee:ff"></label>')}
  ${actionForm('unblock_device', 'Unblock device', 'Unblock this device?',
    '<label>MAC address <input type="text" name="mac" required maxlength="17" placeholder="aa:bb:cc:dd:ee:ff"></label>')}
</div>
${actionRows ? `<table class="table">
  <thead><tr><th>Requested</th><th>Action</th><th>Status</th><th>Result</th></tr></thead>
  <tbody>${actionRows}</tbody>
</table>` : ''}` : `<p class="muted">Remote actions are available on Premium.</p>`;

  const historyLine = `<p class="meta">History storage: ${history.enabled ? 'On' : 'Off'} · ${esc(fmtBytes(history.used))} of ${esc(fmtBytes(history.max))} · last update ${history.updated ? esc(fmtDate(history.updated)) : 'never'}</p>`;
  const targetOptions = otherRouters.map(other => `<option value="${other.id}">${esc(other.name || `Router ${other.id}`)}</option>`).join('');
  const historyControls = history.count > 0 ? `<div class="settings">
  ${otherRouters.length ? `<form method="post" action="/routers/${router.id}/history/move" class="inline-form" data-confirm="Move saved history to the selected router? This router will no longer have it.">
    <label for="history-target">Move saved history to another router</label>
    <select id="history-target" name="target">${targetOptions}</select>
    <button type="submit">Move saved history</button>
  </form>` : '<p class="muted">Pair another router to move saved history to it.</p>'}
  <form method="post" action="/routers/${router.id}/history/delete" data-confirm="Delete all saved history for this router? This cannot be undone.">
    <button type="submit" class="danger">Delete saved history</button>
  </form>
</div>` : '';

  const body = `<p class="back"><a href="/routers">Routers</a></p>
<h1>${esc(router.name || `Router ${router.id}`)}</h1>
${notices(notice, error)}
<p class="meta">${esc(router.model || 'Unknown model')}${router.version ? ` · firmware ${esc(router.version)}` : ''} · paired ${esc(fmtDate(router.created, false))}</p>
<p>${online ? '<span class="status">Online</span>' : '<span class="status status-offline">Offline</span>'} · last seen ${esc(fmtAgo(now, router.last_seen))}</p>

<h2>History</h2>
<nav class="ranges" aria-label="History range">${ranges}</nav>
<div class="charts">${chartBlocks}</div>

<h2>History storage</h2>
${historyLine}
${historyControls}

<h2>Actions</h2>
${actionsSection}

<h2>Top devices</h2>
${deviceRows ? `<table class="table">
  <thead><tr><th>Device</th><th>MAC</th><th>Download</th><th>Upload</th></tr></thead>
  <tbody>${deviceRows}</tbody>
</table>` : '<p class="muted">No device reports yet. Device names and traffic come from nlbwmon when it is installed.</p>'}

<h2>DNS history</h2>
<p class="muted">Last ${dns.days} days: ${esc(dns.total)} queries in ${esc(dns.windows)} windows${dns.dropped ? `, ${esc(dns.dropped)} dropped` : ''}.</p>
${dnsRows ? `<table class="table">
  <thead><tr><th>Domain</th><th>Queries</th></tr></thead>
  <tbody>${dnsRows}</tbody>
</table>` : '<p class="muted">No domain names stored. Domain uploads are opt-in on the router; totals only are kept otherwise.</p>'}

<h2>Backups</h2>
<p class="muted">Backups are encrypted on the router. The server cannot read them.</p>
${backupRows ? `<table class="table">
  <thead><tr><th>Created</th><th>Size</th></tr></thead>
  <tbody>${backupRows}</tbody>
</table>` : '<p class="muted">No backups yet.</p>'}

<h2>Settings</h2>
<div class="settings">
  <form method="post" action="/routers/${router.id}/rename" class="inline-form">
    <label for="name">Router name</label>
    <input id="name" name="name" type="text" required maxlength="64" value="${esc(router.name || '')}">
    <button type="submit">Rename</button>
  </form>
  <form method="post" action="/routers/${router.id}/delete" data-confirm="Disconnect this router? Its history, backups and alerts will be deleted.">
    <button type="submit" class="danger">Disconnect</button>
  </form>
</div>`;
  return layout({ title: router.name || `Router ${router.id}`, user, current: 'routers', body });
}

export function pageAlerts({
  user, premium, telegramLink, telegramConnected, discordConnected, canTelegram, rules, notice, error,
}) {
  const telegram = telegramConnected
    ? `<p><span class="status">Connected</span></p>
<form method="post" action="/alerts/channel/delete"><input type="hidden" name="kind" value="telegram"><button type="submit" class="link">Remove Telegram</button></form>`
    : !canTelegram
      ? '<p class="muted">Telegram is not configured on this server.</p>'
      : telegramLink
        ? `<p>Open this link in Telegram to connect your chat:</p>
<p><a href="${esc(telegramLink)}">${esc(telegramLink)}</a></p>
<form method="post" action="/alerts/telegram"><button type="submit">New Telegram link</button></form>`
        : '<form method="post" action="/alerts/telegram"><button type="submit">Connect Telegram</button></form>';

  const discord = discordConnected
    ? `<p><span class="status">Connected</span></p>
<form method="post" action="/alerts/channel/delete"><input type="hidden" name="kind" value="discord"><button type="submit" class="link">Remove Discord</button></form>`
    : `<form method="post" action="/alerts/discord" class="stack narrow">
  <label for="discord-url">Discord webhook URL</label>
  <input id="discord-url" name="url" type="url" required maxlength="300" placeholder="https://discord.com/api/webhooks/...">
  <button type="submit">Send test message</button>
</form>
<p class="muted">We send a test message before saving the webhook.</p>`;

  const ruleInputs = Object.entries(RULE_LABELS).map(([kind, label]) => `<div class="check-row">
  <input id="rule-${kind}" type="checkbox" name="${kind}" value="1"${rules[kind] !== false ? ' checked' : ''}>
  <label for="rule-${kind}">${esc(label)}${kind === 'offline' ? '' : ' <span class="muted">Premium</span>'}</label>
</div>`).join('\n');

  const body = `<h1>Alerts</h1>
${notices(notice, error)}
${premium ? '' : '<p class="notice">Free includes router offline alerts by email. Premium adds the alerts below and Telegram and Discord delivery.</p>'}

<h2>Channels</h2>
<div class="channel">
  <h3>Email</h3>
  <p>${esc(user.email)} — offline alerts${premium ? ' and all other alerts' : ''}.</p>
</div>
<div class="channel">
  <h3>Telegram</h3>
  ${telegram}
</div>
<div class="channel">
  <h3>Discord</h3>
  ${discord}
</div>

<h2>Alert rules</h2>
<form method="post" action="/alerts/rules" class="stack">
  ${ruleInputs}
  <button type="submit">Save rules</button>
</form>`;
  return layout({ title: 'Alerts', user, current: 'alerts', body });
}

export function pageBilling({ user, state, products, lifetimeLeft, portalUrl, configured, notice, error }) {
  const upgrade = [];
  if (state.premium && state.sub?.plan === 'lifetime') {
    upgrade.push('<p>You have lifetime access. No further payments.</p>');
  } else if (!configured) {
    upgrade.push('<p class="muted">Payments are not set up on this server.</p>');
  } else {
    for (const [key, label, price] of [
      ['monthly', 'Monthly', '$2 / month (₹149 / month)'],
      ['yearly', 'Yearly', '$15 / year (₹999 / year)'],
    ]) {
      if (products[key]) {
        upgrade.push(`<form method="post" action="/billing" class="price-row">
  <input type="hidden" name="plan" value="${key}">
  <span class="price-name">${label}</span>
  <span class="price">${price}</span>
  <button type="submit">Choose ${label.toLowerCase()}</button>
</form>`);
      }
    }
    if (lifetimeLeft > 0 && products.lifetime) {
      upgrade.push(`<form method="post" action="/billing" class="price-row">
  <input type="hidden" name="plan" value="lifetime">
  <span class="price-name">Lifetime</span>
  <span class="price">$39 once (₹2,999 once)</span>
  <button type="submit">Choose lifetime</button>
</form>`);
    } else if (products.lifetime) {
      upgrade.push('<p class="muted">Lifetime is sold out.</p>');
    }
  }
  const portal = portalUrl
    ? `<h2>Billing portal</h2>
<p><a href="${esc(portalUrl)}">Manage billing in Dodo</a></p>
<p class="muted">Cancel, change your payment method and download invoices in Dodo.</p>`
    : '';
  const body = `<h1>Billing</h1>
${notices(notice, error)}
<p>Current plan: <strong>${esc(state.label)}</strong></p>
<p>${esc(state.detail)}</p>
<h2>Upgrade</h2>
${upgrade.join('\n') || '<p class="muted">No plans available right now.</p>'}
${portal}`;
  return layout({ title: 'Billing', user, current: 'billing', body });
}

export function pageAccount({ user, notice, error }) {
  const body = `<h1>Account</h1>
${notices(notice, error)}
<p>Signed in as <strong>${esc(user.email)}</strong></p>

<h2>Export data</h2>
<p>Download your account data as JSON.</p>
<p><a class="button" href="/account/export">Download data</a></p>

<h2>Delete account</h2>
<p>Deleting your account disconnects all routers and removes their history, backups and alert settings. This cannot be undone.</p>
<form method="post" action="/account/delete" data-confirm="Delete your account and all its data?">
  <button type="submit" class="danger">Delete account</button>
</form>`;
  return layout({ title: 'Account', user, current: 'account', body });
}

export function pagePrivacy(user) {
  const body = `<h1>Privacy policy</h1>
<p class="muted">Last updated 29 December 2026.</p>
<p>EasyWRT Cloud is an optional hosted service for routers running EasyWRT. The server code is open source and can be self-hosted.</p>
<h2>What we store</h2>
<ul>
  <li>Your email address, used to sign in and to send alerts.</li>
  <li>Router details: name, model, firmware version, pairing time and last check-in time.</li>
  <li>Health measurements sent by the router: CPU, memory, temperature, throughput, connected client count, WAN status, latency and loss.</li>
  <li>Device names, MAC addresses and traffic totals when device reporting is enabled on the router.</li>
  <li>DNS query totals. Domain names are stored only if you turn on domain uploads on the router.</li>
  <li>Encrypted configuration backups uploaded by the router. The passphrase stays on the router; we cannot read the backups.</li>
  <li>Encrypted history files uploaded by the router when history storage is turned on; we cannot read them.</li>
  <li>Alert channels you connect (Telegram chat ID or Discord webhook URL) and alert history.</li>
  <li>Subscription and payment status from Dodo Payments. Card details never reach our server.</li>
</ul>
<h2>Who processes it</h2>
<p>Data is stored in Oracle Cloud US East (Ashburn, us-ashburn-1). Email is delivered through Resend. Payments are handled by Dodo Payments as merchant of record. Alerts are delivered through Telegram or Discord when you connect them.</p>
<h2>How long we keep it</h2>
<p>Raw check-ins are kept for 7 days. Rolled-up history and DNS totals are kept for 7 days on Free and 365 days on Premium. Backups are kept as the latest 1 on Free and the latest 30 on Premium. After Premium ends, extra data is kept for 14 days and then deleted. Accounts marked for deletion are removed by the daily cleanup job.</p>
<h2>Your choices</h2>
<p>You can export all stored data as JSON or delete your account on the Account page. You can disconnect a router at any time, which removes its history, backups and alerts. Check-ins and each upload type can be turned off on the router.</p>
<h2>Contact</h2>
<p>For privacy questions, open an issue at <a href="https://github.com/wpfyorg/easywrt-cloud">github.com/wpfyorg/easywrt-cloud</a>.</p>`;
  return layout({ title: 'Privacy policy', user, body });
}

export function pageTerms(user) {
  const body = `<h1>Terms of service</h1>
<p class="muted">Last updated 29 December 2026.</p>
<p>EasyWRT Cloud is an optional hosted service for routers running EasyWRT. By creating an account you agree to these terms. The software is open source under AGPL-3.0, and you may self-host it instead.</p>
<h2>The service</h2>
<p>The service stores router health history, DNS totals or domain names you choose to upload, encrypted backups and alerts, and can queue a fixed set of remote actions to your router. The router keeps working without an account. We aim to keep the service available but provide it as is, without warranty. Do not rely on it as your only backup or monitoring.</p>
<h2>Accounts and acceptable use</h2>
<p>Keep your email account and router pairing codes secure. Do not use the service to upload unlawful content, attack other systems, or interfere with the service. We may suspend accounts that do.</p>
<h2>Plans and payment</h2>
<p>New accounts start with a 14-day Premium trial. Paid plans are Monthly, Yearly and Lifetime, priced in US dollars and Indian rupees and billed through Dodo Payments as merchant of record. Prices are shown on the Billing page. Subscriptions renew until cancelled. Lifetime is a one-time purchase capped at the first 100 buyers. When Premium ends, the account returns to Free limits after a 14-day grace period and data beyond Free limits is deleted.</p>
<h2>Cancellation and refunds</h2>
<p>Cancel a subscription through the Dodo billing portal; access continues until the end of the paid period. Refund requests are handled under Dodo Payments' policies.</p>
<h2>Data and deletion</h2>
<p>You can export or delete your data on the Account page. See the <a href="/privacy">privacy policy</a> for what is stored and where.</p>
<h2>Changes</h2>
<p>We may update these terms. Material changes will be noted on this page with a new date.</p>`;
  return layout({ title: 'Terms of service', user, body });
}

export function pageNotFound(user) {
  const body = '<h1>Page not found</h1><p><a href="/">Go to EasyWRT Cloud</a></p>';
  return layout({ title: 'Not found', user, body });
}
