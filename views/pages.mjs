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

export function layout({ title, user, current = '', body }) {
  const nav = user ? `<nav aria-label="Main">
      ${[['routers', '/routers', 'Routers'], ['alerts', '/alerts', 'Alerts'], ['billing', '/billing', 'Billing'], ['account', '/account', 'Account']]
    .map(([key, href, label]) => `<a href="${href}"${current === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
      <form method="post" action="/logout" class="inline"><button type="submit" class="link">Sign out</button></form>
    </nav>` : `<nav aria-label="Main"><a href="/login">Sign in</a></nav>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · EasyWRT Cloud</title>
<link rel="stylesheet" href="/public/app.css">
</head>
<body>
<header class="site-header"><div class="wrap bar">
  <a class="brand" href="/">EasyWRT Cloud</a>
  ${nav}
</div></header>
<main class="wrap">
${body}
</main>
<footer class="site-footer"><div class="wrap">
  <a href="/privacy">Privacy</a>
  <a href="/terms">Terms</a>
  <a href="https://github.com/wpfyorg/easywrt-cloud">Source</a>
</div></footer>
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

export function pageHome({ user, plans, free, premium }) {
  const history = limits => limits.historyDays >= 365 ? '1 year' : `${limits.historyDays} days`;
  const body = `<h1>EasyWRT Cloud</h1>
<p>Optional hosting for routers running EasyWRT. The router keeps working without an account.</p>
<h2>What it does</h2>
<ul>
  <li>Router status and alerts by email, Telegram or Discord</li>
  <li>DNS and health history</li>
  <li>Encrypted configuration backups the server cannot read</li>
  <li>Remote actions: reboot, restart Wi-Fi, run a speed test and pause AdGuard</li>
</ul>
<h2>Plans</h2>
<table class="table">
  <thead><tr><th></th><th>Free</th><th>Premium</th></tr></thead>
  <tbody>
    <tr><td>History</td><td>${esc(history(free))}</td><td>${esc(history(premium))}</td></tr>
    <tr><td>Config backups</td><td>Latest ${esc(free.backups)}</td><td>${esc(premium.backups)} versions</td></tr>
    <tr><td>Alerts</td><td>Router offline, by email</td><td>All alerts and channels</td></tr>
    <tr><td>Remote actions</td><td>During the trial only</td><td>Yes</td></tr>
    <tr><td>Routers</td><td>${esc(free.routers)}</td><td>${esc(premium.routers)}</td></tr>
  </tbody>
</table>
<p>New accounts get a 14-day Premium trial. No card needed.</p>
<p>${esc(plans.monthly.priceUsd)}, ${esc(plans.yearly.priceUsd)} or ${esc(plans.lifetime.priceUsd)}. In India: ${esc(plans.monthly.priceInr)}, ${esc(plans.yearly.priceInr)} or ${esc(plans.lifetime.priceInr)}.</p>
<h2>How to connect</h2>
<ol>
  <li>Install EasyWRT on your router.</li>
  <li>Open Settings → Log Storage → Cloud → EasyWRT Cloud.</li>
  <li>Press Connect and approve the router here.</li>
</ol>
<h2>Open source</h2>
<p>EasyWRT Cloud is open source under AGPL-3.0 and can be self-hosted: <a href="https://github.com/wpfyorg/easywrt-cloud">github.com/wpfyorg/easywrt-cloud</a>. The router firmware is at <a href="https://github.com/wpfyorg/EasyWRT">github.com/wpfyorg/EasyWRT</a>. Everything on the router works without an account.</p>
<p>Data is stored in Oracle US East (Ashburn). See the <a href="/privacy">privacy policy</a> and <a href="/terms">terms of service</a>.</p>
<p><a class="button" href="/login">Sign in</a> <a class="button" href="/login">Create account</a></p>`;
  return layout({ title: 'Router monitoring', user, body });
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
  user, router, now, premium, range, rangeOptions, charts, devices, dns, backups, actions, error, notice,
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

  const body = `<p class="back"><a href="/routers">Routers</a></p>
<h1>${esc(router.name || `Router ${router.id}`)}</h1>
${notices(notice, error)}
<p class="meta">${esc(router.model || 'Unknown model')}${router.version ? ` · firmware ${esc(router.version)}` : ''} · paired ${esc(fmtDate(router.created, false))}</p>
<p>${online ? '<span class="status">Online</span>' : '<span class="status status-offline">Offline</span>'} · last seen ${esc(fmtAgo(now, router.last_seen))}</p>

<h2>History</h2>
<nav class="ranges" aria-label="History range">${ranges}</nav>
<div class="charts">${chartBlocks}</div>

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
