/* EasyWRT Cloud — signed-in console. Every number here comes from the server. */
/* eslint-disable no-undef, no-unused-vars */

function workspaceName() {
  return `${state.account.name.split(/\s+/)[0]}’s workspace`;
}

function pageHead({ eyebrow = '', title = '', sub = '', actions = '' } = {}) {
  return `<div class="page-head">
    <div class="page-head-main">
      ${eyebrow ? `<p class="eyebrow eyebrow--light">${esc(eyebrow)}</p>` : ''}
      <h1>${title}</h1>
      ${sub ? `<p class="page-sub">${sub}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`;
}

function panel(title, desc, body, side = '', id = '') {
  return `<section class="panel"${id ? ` id="${id}"` : ''}><div class="panel-head"><div><h2 class="panel-title">${title}</h2>${desc ? `<p class="panel-desc">${desc}</p>` : ''}</div>${side}</div>${body}</section>`;
}

function empty(iconName, title, text, action = '') {
  return `<div class="empty">${icon(iconName)}<h2>${title}</h2><p>${text}</p>${action}</div>`;
}

// Planned features, tracked in the repository's issues.
function soonRow(iconName, title, desc) {
  return `<div class="rule-row"><span class="rule-glyph">${icon(iconName)}</span><div class="rule-main"><div class="rule-title">${title} <span class="status-pill status-pill--neutral">Coming soon</span></div><div class="rule-desc">${desc}</div></div></div>`;
}

function routerStatusPill(r) {
  if (r.paused) return `<span class="status-pill status-pill--neutral">${icon('pause')} Paused</span>`;
  if (r.online) return '<span class="status-pill"><span class="status-dot"></span> Online</span>';
  return `<span class="status-pill status-pill--off"><span class="status-dot status-dot--off"></span> ${r.lastCheckin ? 'Offline' : 'Waiting for first check-in'}</span>`;
}

const PAIR_BUTTON = () => `<a class="btn btn-primary" href="/pair">${icon('plus')} Pair a router</a>`;

const CONSOLE_NAV = [
  { path: '/app/overview', label: 'Overview', icon: 'grid' },
  { path: '/app/routers', label: 'Routers', icon: 'router' },
  { path: '/app/logs/dns', label: 'DNS history', icon: 'list' },
  { path: '/app/alerts', label: 'Alerts', icon: 'alert-triangle' },
  { path: '/app/backups', label: 'Backups', icon: 'archive' },
  { path: '/app/billing', label: 'Billing & plan', icon: 'credit-card' },
  { path: '/app/account', label: 'Account', icon: 'user' }
];

function planNote() {
  const { plan, account } = state;
  if (account.tester) return 'Community tester · free for life';
  if (plan.trialEnd) return `Trial until ${fmtDate(plan.trialEnd)}`;
  return plan.detail;
}

function meter(used, max, label) {
  const pct = clamp(Math.round((used / Math.max(1, max)) * 100));
  return `<div class="meter meter--mint" role="img" aria-label="${esc(label)}"><span style="width:${pct}%"></span></div>`;
}

function consoleSidebar(path) {
  const { account, plan } = state;
  const used = state.routers.length;
  const alerts = openAlerts().length;
  const links = CONSOLE_NAV.map((item) => {
    const active = path === item.path || (item.path === '/app/routers' && path.startsWith('/app/routers/'));
    const badge = item.path === '/app/alerts' && alerts ? `<span class="badge badge--alert" aria-label="${alerts} open alerts">${alerts}</span>` : '';
    return `<a class="side-link${active ? ' is-active' : ''}" href="${item.path}"${active ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${esc(item.label)}</span>${badge}</a>`;
  });
  return `<aside class="app-side" id="app-side" aria-label="Workspace navigation">
    <div class="side-brand">${brand('/')}</div>
    <div class="workspace-chip">
      <span class="workspace-tile" aria-hidden="true">${esc(initials(account.name))}</span>
      <span class="workspace-text"><strong class="workspace-name">${esc(workspaceName())}</strong><span class="workspace-role">${plural(used, 'router')}</span></span>
    </div>
    <nav class="side-nav" aria-label="Console pages">
      <p class="side-section-label">Workspace</p>
      ${links.slice(0, 5).join('')}
      <p class="side-section-label">Settings &amp; help</p>
      ${links.slice(5).join('')}
      <a class="side-link" href="/community">${icon('message')}<span>Community &amp; testing</span></a>
    </nav>
    <div class="side-spacer"></div>
    <div class="side-usage">
      <div class="usage-head"><strong>${esc(plan.name)}</strong><span>${esc(plan.label)}</span></div>
      <div class="usage-row"><span>Routers</span><b>${used} / ${plan.routers} used</b></div>
      ${meter(used, plan.routers, `${used} of ${plan.routers} router slots used`)}
      <p class="usage-meta">${esc(planNote())}</p>
    </div>
    <div class="side-user">
      <span class="avatar" aria-hidden="true">${esc(initials(account.name))}</span>
      <div class="side-user-text"><strong>${esc(account.name)}</strong><span>${esc(account.email)}</span></div>
      <button type="button" class="od-icon side-signout" data-action="sign-out" aria-label="Sign out" title="Sign out">${icon('logout')}</button>
    </div>
  </aside>`;
}

function appBar() {
  const alerts = openAlerts().length;
  return `<header class="app-bar">
    <button type="button" class="app-menu-btn od-icon" data-action="toggle-nav" aria-label="Open navigation" aria-controls="app-side" aria-expanded="${UI.navOpen}">${icon('menu')}</button>
    <div class="app-crumb">${icon('cloud')}<span>${esc(workspaceName())}</span><span aria-hidden="true">/</span><strong>${esc(UI.pageTitle)}</strong></div>
    <div class="app-bar-actions">
      <button type="button" class="app-search" data-action="open-search" aria-label="Search workspace (opens search)">${icon('search')}<span>Search workspace</span><kbd>Ctrl K</kbd></button>
      <a class="app-bell" href="/app/alerts" aria-label="${alerts ? `${plural(alerts, 'open alert')}` : 'No open alerts'}">${icon('bell')}${alerts ? `<span class="alert-count-dot">${alerts}</span>` : ''}</a>
    </div>
  </header>`;
}

function consoleRoute(path, params) {
  switch (path) {
    case '/app/overview': return ['Overview', renderOverview()];
    case '/app/routers': return ['Routers', renderRouters()];
    case '/app/logs/dns': return ['DNS history', renderDns(params)];
    case '/app/backups': return ['Backups', renderBackups()];
    case '/app/alerts': return ['Alerts', renderAlerts(params)];
    case '/app/billing': return ['Billing & plan', renderBilling(params)];
    case '/app/account': return ['Account', renderAccount()];
    default: {
      const router = routerById(/^\/app\/routers\/(\d+)$/.exec(path)?.[1]);
      return router ? [router.name, renderRouterDetail(router)] : ['Not found', renderConsoleMissing()];
    }
  }
}

function renderConsoleMissing() {
  return pageHead({ title: 'Nothing at this address.' })
    + `<div class="panel">${empty('info', 'Page not found', 'The router may have been removed, or the link is old.', '<a class="btn btn-primary" href="/app/overview">Go to overview</a>')}</div>`;
}

function renderApp(path, params) {
  const [title, html] = consoleRoute(path, params);
  UI.pageTitle = title;
  return `<div class="app-shell${UI.navOpen ? ' app-nav-open' : ''}">
    ${consoleSidebar(path)}
    <button type="button" class="app-backdrop" data-action="toggle-nav" aria-label="Close navigation"></button>
    <div class="app-frame">
      ${appBar()}
      <main id="main" class="app-content" tabindex="-1"><div class="console-page">${html}</div></main>
    </div>
  </div>`;
}

/* ---------------- Shared pieces ---------------- */
const RANGE_LABELS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '1y': '1 year' };

function rangeButtons(target) {
  const allowed = state.plan.historyDays > 7 ? ['24h', '7d', '30d', '1y'] : ['24h', '7d'];
  return `<div class="range-group" role="group" aria-label="Period">
    ${allowed.map((value) => `<button type="button" class="range-btn${UI[target] === value ? ' is-active' : ''}" data-action="set-range" data-target="${target}" data-range="${value}" aria-pressed="${UI[target] === value}">${RANGE_LABELS[value]}</button>`).join('')}
  </div>`;
}

function viewState(view) {
  if (view.error) return empty('alert-triangle', 'Could not load this', esc(view.error));
  return empty('clock', 'Loading', 'Fetching the latest readings.');
}

function kpiCard({ label, value, unit = '', note = '', iconName = 'grid' }) {
  return `<article class="kpi">
    <div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon kpi-icon--mint">${icon(iconName)}</span></div>
    <div class="kpi-value">${value}${unit ? `<span class="unit">${unit}</span>` : ''}</div>
    ${note ? `<p class="kpi-note">${note}</p>` : ''}
  </article>`;
}

function dnsPath(range, router = '') { return `/dns?range=${range}${router ? `&router=${router}` : ''}`; }

/* ---------------- Overview ---------------- */
function fleetRow(r) {
  const on = routerOnline(r);
  const health = r.paused ? 'Paused' : on ? (r.cpu === null ? 'Online' : `${Math.round(r.cpu)}% CPU`) : 'Offline';
  return `<a class="fleet-item" href="/app/routers/${r.id}">
    <span class="fleet-main">
      <span class="fleet-name"><span class="status-dot${on ? '' : ' status-dot--off'}"></span>${esc(r.name)}</span>
      <span class="fleet-meta">${esc(r.model || 'Unknown model')} · ${on && r.uptimeSec ? `up ${fmtUptime(r.uptimeSec)}` : `last check-in ${relTime(r.lastCheckin)}`}</span>
    </span>
    <span class="fleet-side"><span class="fleet-health${on ? '' : ' fleet-health--off'}">${health}</span><span class="fleet-chev">${icon('chevron-right')}</span></span>
  </a>`;
}

function renderOverview() {
  const { routers, plan, backups } = state;
  const head = pageHead({ eyebrow: 'Overview', title: 'Here’s what your routers have been up to.', actions: PAIR_BUTTON() });
  if (!routers.length) {
    return head + `<div class="panel">${empty('router', 'No routers yet', 'On the router, open Settings → Log Storage → Cloud → EasyWRT Cloud and press Connect. It shows a code to enter here.', PAIR_BUTTON())}</div>`;
  }
  const online = routers.filter(routerOnline);
  const paused = routers.filter((r) => r.paused).length;
  const offline = routers.length - online.length - paused;
  const view = viewData(dnsPath(UI.overviewRange));
  const alerts = openAlerts();
  const clients = online.reduce((sum, r) => sum + (r.clients || 0), 0);
  const kpis = `<div class="kpi-grid">
    ${kpiCard({ label: 'Routers online', iconName: 'router', value: online.length, unit: `of ${routers.length}`, note: offline ? `${plural(offline, 'router')} offline` : paused ? `${plural(paused, 'router')} paused` : 'Every router is checking in.' })}
    ${kpiCard({ label: 'Connected clients', iconName: 'devices', value: clients, note: 'From the latest check-in of each online router.' })}
    ${kpiCard({ label: 'DNS lookups', iconName: 'list', value: view.data ? fmtCount(view.data.total) : '—', note: `Last ${RANGE_LABELS[UI.overviewRange]}` })}
    ${kpiCard({ label: 'Last backup', iconName: 'archive', value: backups[0] ? relTime(backups[0].createdAt) : '—', note: backups[0] ? `${esc(routerName(backups[0].routerId))} · ${fmtSize(backups[0].size)}` : 'No backups yet.' })}
  </div>`;
  const chart = view.data?.total
    ? timeChart({ points: view.data.series, key: 'total', from: view.data.series[0].t - (view.data.days === 1 ? 1800 : 43200), to: Date.now() / 1000, bars: true, ariaLabel: 'DNS lookups over time' })
    : view.data ? empty('list', 'No DNS history in this period', 'Totals appear after the router’s first DNS upload, every 30 minutes by default.') : viewState(view);
  return head + kpis + `<div class="overview-grid"><div class="stack">
      ${panel('DNS lookups', 'Counted by your routers and charted when they were uploaded.', chart, rangeButtons('overviewRange'))}
      ${panel('Router health', '', `<div class="fleet-list">${routers.map(fleetRow).join('')}</div>`, `<a class="text-link" href="/app/routers">All routers ${icon('arrow-right')}</a>`)}
    </div><div class="stack">
      ${panel('Open alerts', '', alerts.length ? `<div class="alert-list">${alerts.slice(0, 3).map((a) => alertItem(a, false)).join('')}</div>` : empty('check-circle', 'All clear', 'No open alerts on your routers.'), `<a class="text-link" href="/app/alerts">${alerts.length ? 'View all' : 'Alert rules'} ${icon('arrow-right')}</a>`)}
      <section class="panel"><div class="plan-mini">
        <div class="plan-mini-head"><div><p class="eyebrow eyebrow--light">Your plan</p><h2 class="plan-mini-name">${esc(plan.name)}</h2></div><span class="status-pill">${esc(plan.label)}</span></div>
        <p class="kpi-note">${esc(plan.detail)}</p>
        <div class="usage-line"><span>${routers.length} of ${plan.routers} routers</span><span>${plural(plan.backups, 'backup')} per router</span></div>
        ${meter(routers.length, plan.routers, `${routers.length} of ${plan.routers} router slots used`)}
        <a class="text-link" href="/app/billing">See plan ${icon('arrow-right')}</a>
      </div></section>
    </div></div>`;
}

/* ---------------- Routers ---------------- */
function metricBlock(r, key, label, iconName, unit) {
  const value = routerOnline(r) && r[key] !== null ? Math.round(r[key]) : null;
  return `<div class="metric">
    <div class="metric-label">${icon(iconName)} ${label}</div>
    <div class="metric-value">${value === null ? '—' : `${value}${unit}`}</div>
    ${value === null ? '' : `<div class="meter meter--${key === 'cpu' ? 'amber' : 'mint'}" role="img" aria-label="${label} ${value}${unit}"><span style="width:${clamp(value)}%"></span></div>`}
  </div>`;
}

const wanText = (r) => (routerOnline(r) && r.wan_up !== null ? (r.wan_up ? 'Up' : 'Down') : '—');

function renderRouters() {
  const { routers, plan } = state;
  const full = routers.length >= plan.routers;
  const head = pageHead({
    eyebrow: 'Routers', title: 'Every router, one workspace.',
    sub: 'Routers start every connection over outbound HTTPS and check in once a minute.',
    actions: full ? '' : PAIR_BUTTON()
  });
  if (!routers.length) return head + `<div class="panel">${empty('router', 'No routers paired yet', 'On the router, open Settings → Log Storage → Cloud → EasyWRT Cloud and press Connect.', PAIR_BUTTON())}</div>`;
  const note = full ? `<div class="notice notice--warn" role="status">${icon('info')} You’re using all ${plan.routers} router ${plan.routers === 1 ? 'slot' : 'slots'} on ${esc(plan.name)}. Remove a router to add another.</div>` : '';
  return head + note + `<div class="router-grid">${routers.map((r) => `<article class="router-card">
    <div class="router-card-top"><div><h2 class="router-name"><a href="/app/routers/${r.id}">${esc(r.name)}</a></h2><p class="router-model">${esc(r.model || 'Unknown model')}</p></div>${routerStatusPill(r)}</div>
    <div class="router-metrics">${metricBlock(r, 'cpu', 'CPU load', 'cpu', '%')}${metricBlock(r, 'mem', 'Memory', 'server', '%')}${metricBlock(r, 'temp', 'Temperature', 'thermometer', '°C')}</div>
    <div class="router-health-row"><div><span class="metric-label">Uptime</span><strong>${routerOnline(r) ? fmtUptime(r.uptimeSec) : '—'}</strong></div><div><span class="metric-label">Internet</span><strong>${wanText(r)}</strong></div></div>
    <div class="router-card-foot"><span class="router-checkin">${icon('clock')} ${relTime(r.lastCheckin)}</span><span class="row-actions"><a class="od-icon" href="/app/routers/${r.id}" aria-label="Open ${esc(r.name)}" title="Open router">${icon('chevron-right')}</a></span></div>
  </article>`).join('')}</div>`;
}

/* ---------------- Router detail ---------------- */
const ACTIONS = {
  speedtest: { title: 'Run a speed test', button: 'Run speed test', icon: 'activity', confirm: 'The test uses your internet connection for up to a minute. The result is saved on the router, under Settings → Internet.' },
  backup: { title: 'Back up now', button: 'Back up now', icon: 'archive', confirm: 'The router encrypts its configuration with your passphrase and uploads it. Set the passphrase on the router first.' },
  wifi_restart: { title: 'Restart Wi-Fi', button: 'Restart Wi-Fi', icon: 'refresh', confirm: 'Wireless devices disconnect for a few seconds.' },
  adguard_pause: { title: 'Pause AdGuard for 30 minutes', button: 'Pause AdGuard', icon: 'shield', confirm: 'DNS filtering turns off for every device and comes back on after 30 minutes.', args: { minutes: 30 } },
  reboot: { title: 'Reboot the router', button: 'Reboot', icon: 'rotate-ccw', confirm: 'Internet access stops for every device until the router is back.', danger: true }
};
const ACTION_STATUS = {
  pending: ['info', 'Waiting for router'], sent: ['info', 'Sent'], done: ['', 'Done'], failed: ['off', 'Failed'], expired: ['neutral', 'Expired']
};

function actionRow(a) {
  const [tone, label] = ACTION_STATUS[a.status] || ['neutral', a.status];
  const detail = a.detail || (a.status === 'expired' ? 'The router did not check in within 10 minutes.' : '');
  return `<div class="action-row">
    <span class="action-glyph">${icon(ACTIONS[a.kind]?.icon || 'activity')}</span>
    <div class="action-main"><div class="action-title">${esc(ACTIONS[a.kind]?.title || a.kind)} <span class="status-pill${tone ? ` status-pill--${tone}` : ''}">${esc(label)}</span></div><div class="action-desc">${esc(detail)}</div></div>
    <span class="alert-time">${relTime(a.requestedAt)}</span>
  </div>`;
}

const METRICS = [
  ['cpu', 'CPU load', '%', '#2f7dff'], ['mem', 'Memory', '%', '#2bb98f'], ['temp', 'Temperature', '°C', '#e39a33'],
  ['down', 'Download', ' Mbps', '#2f7dff'], ['up', 'Upload', ' Mbps', '#2bb98f'], ['latency', 'Latency', ' ms', '#e39a33'], ['clients', 'Connected clients', '', '#2f7dff']
];

function renderRouterDetail(router) {
  const { plan } = state;
  const view = viewData(`/routers/${router.id}/metrics?range=${UI.metricRange}`);
  const data = view.data;
  const actions = state.actions.filter((a) => a.routerId === router.id).slice(0, 6);
  const backup = state.backups.find((b) => b.routerId === router.id);
  const [key, label, unit, color] = METRICS.find(([k]) => k === UI.metric) || METRICS[0];
  const chart = data && timeChart({ points: data.points, key, from: data.from, to: data.to, unit, color, ariaLabel: `${label} for ${router.name}` });
  const devices = data?.devices || [];
  const head = `<a class="detail-back" href="/app/routers">${icon('arrow-left')} Routers</a>
    ${pageHead({
      title: `<span class="detail-title-name">${esc(router.name)}</span> ${routerStatusPill(router)}`,
      sub: esc(router.model || 'Unknown model'),
      actions: `<button type="button" class="btn btn-outline-dark" data-action="open-rename" data-id="${router.id}">${icon('edit')} Rename</button>
        <button type="button" class="btn btn-outline-dark" data-action="router-pause" data-id="${router.id}">${icon(router.paused ? 'play' : 'pause')} ${router.paused ? 'Resume reporting' : 'Pause reporting'}</button>`
    })}`;
  const pausedNote = router.paused ? `<div class="notice notice--info" role="status">${icon('info')} Reporting is paused. The router still checks in, but its readings, devices and DNS history are discarded.</div>` : '';
  const tabs = `<nav class="tabs" aria-label="Router views">
    <a class="tab" href="/app/routers/${router.id}" aria-current="page" aria-selected="true">Overview</a>
    <a class="tab" href="/app/logs/dns?router=${router.id}">DNS history</a>
    <a class="tab" href="/app/alerts?router=${router.id}">Alerts</a>
  </nav>`;
  const stats = `<div class="detail-stats">
    <div class="detail-stat"><span class="label">Uptime</span><span class="value">${routerOnline(router) ? fmtUptime(router.uptimeSec) : '—'}</span></div>
    <div class="detail-stat"><span class="label">Last check-in</span><span class="value">${relTime(router.lastCheckin)}</span></div>
    <div class="detail-stat"><span class="label">Internet</span><span class="value">${wanText(router)}</span></div>
    <div class="detail-stat"><span class="label">Clients</span><span class="value">${routerOnline(router) ? router.clients ?? '—' : '—'}</span></div>
  </div>`;
  const metricTabs = `<div class="range-group metric-picker" role="group" aria-label="Reading">${METRICS.map(([k, name]) => `<button type="button" class="range-btn${k === key ? ' is-active' : ''}" data-action="set-metric" data-metric="${k}" aria-pressed="${k === key}">${name}</button>`).join('')}</div>`;
  const deviceTable = `<div class="table-wrap"><table class="data"><thead><tr><th>Device</th><th>MAC address</th><th>Traffic</th><th>Last seen</th></tr></thead><tbody>${devices.map((d) => `<tr><td><strong>${esc(d.name || 'Unnamed device')}</strong></td><td class="mono">${esc(d.mac)}</td><td>${fmtSize(d.rx + d.tx)}</td><td>${relTime(d.last_seen * 1000)}</td></tr>`).join('')}</tbody></table></div>`;
  const remote = plan.premium
    ? `<div class="quick-actions">${Object.entries(ACTIONS).map(([type, a]) => `<button type="button" class="btn ${a.danger ? 'btn-danger-outline' : 'btn-outline-dark'} btn-sm" data-action="open-remote" data-type="${type}" data-id="${router.id}">${icon(a.icon)} ${a.button}</button>`).join('')}</div>`
    : `<p class="panel-desc">Remote actions are part of Premium. <a class="text-link" href="/app/billing">See plans</a></p>`;
  const history = router.history || { enabled: false, days: 30, epoch: 0, count: 0, used: 0, updated: null, max: 24 * 1024 * 1024 };
  const otherRouters = state.routers.filter((r) => r.id !== router.id);
  const historyStatus = `<p class="panel-sub" id="history-status">History storage: <strong>${history.enabled ? 'On' : 'Off'}</strong> · ${fmtSize(history.used)} of ${fmtSize(history.max)} used · ${history.updated ? `last update ${fmtDateTime(history.updated * 1000)}` : 'no updates yet'}</p>`;
  const historyControls = (history.count > 0 || history.enabled) ? `<div class="data-actions">
    ${history.count > 0 ? (otherRouters.length
      ? `<div class="data-action-row"><div class="data-action-main"><strong>Move saved history</strong><span>Moves the saved pieces to another router and turns history storage off on this one.</span></div><div class="data-action-buttons"><label class="sr-only" for="history-target">Move to router</label><select class="select" id="history-target">${otherRouters.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select><button type="button" class="btn btn-outline-dark btn-sm" data-action="open-move-history" data-id="${router.id}">${icon('arrow-right')} Move</button></div></div>`
      : '<p class="panel-sub">Pair another router to move saved history to it.</p>')
    : ''}
    <div class="data-action-row"><div class="data-action-main"><strong>Delete saved history</strong><span>Deletes all saved history for this router and turns history storage off, so an upload that is running is refused.</span></div><button type="button" class="btn btn-danger-outline btn-sm" data-action="open-delete-history" data-id="${router.id}">Delete saved history</button></div>
  </div>` : '';
  const historyPanel = panel('History storage', 'Encrypted history pieces uploaded by the router. We cannot read them.', historyStatus + historyControls);
  return head + pausedNote + tabs + stats + `<div class="detail-grid"><div class="stack">
      ${panel(label, `Last ${RANGE_LABELS[UI.metricRange]}. Longer periods use hourly figures.`, metricTabs + (chart || (data ? empty('activity', 'No readings in this period', key === 'latency' ? 'Latency needs Internet Latency monitoring turned on in EasyWRT.' : 'Readings appear after the router checks in. Hourly figures start after the first full hour.') : viewState(view))), rangeButtons('metricRange'))}
      ${panel('Devices', 'Busiest devices first. Needs the bandwidth monitor (nlbwmon) on the router.', (devices.length ? deviceTable : empty('devices', 'No devices reported', 'Devices appear within five minutes when device reporting is on.')) + soonRow('devices', 'IP address and connection type', 'Each device’s address, and whether it uses Wi-Fi or a cable.'))}
    </div><div class="aside-panel-stack">
      ${panel('Remote actions', 'The router collects these at its next check-in.', remote + soonRow('activity', 'Speed test results', 'Download, upload and latency here. For now, results stay on the router.'))}
      ${panel('Recent actions', '', actions.length ? `<div class="action-list">${actions.map(actionRow).join('')}</div>` : empty('activity', 'No actions yet', 'Requests you send to this router are listed here.'))}
      ${panel('Connection', 'Outbound check-ins only. No port is opened on your network.', `<dl class="fact-list"><div><dt>EasyWRT version</dt><dd>${esc(router.version || '—')}</dd></div><div><dt>Paired</dt><dd>${fmtDate(router.created * 1000)}</dd></div><div><dt>Last backup</dt><dd>${backup ? `${relTime(backup.createdAt)} · ${fmtSize(backup.size)}` : 'None yet'}</dd></div></dl>`)}
      ${historyPanel}
    </div></div>
    <section class="panel danger-panel"><div class="panel-head"><div><h2 class="panel-title">Remove this router</h2><p class="panel-sub">Deletes its history, backups and alerts from the cloud. The router itself is not changed.</p></div><button type="button" class="btn btn-danger-outline btn-sm" data-action="open-delete-router" data-id="${router.id}">Remove router</button></div></section>`;
}

/* ---------------- DNS history ---------------- */
function renderDns(params) {
  const router = routerById(params.router)?.id || '';
  const q = String(params.q || '').trim().toLowerCase();
  const view = viewData(dnsPath(UI.dnsRange, router));
  const rows = (view.data?.domains || []).filter((d) => d.name.includes(q));
  const head = pageHead({
    eyebrow: 'DNS history', title: 'What your network looked up.',
    sub: `Lookup counts from your routers, kept for ${state.plan.historyDays === 365 ? '1 year' : `${state.plan.historyDays} days`} on ${esc(state.plan.name)}.`,
    actions: rows.length ? `<button type="button" class="btn btn-outline-dark btn-sm" data-action="download-dns">${icon('download')} CSV</button>` : ''
  });
  const filters = `<div class="dns-toolbar"><form id="dns-filter-form" class="filter-form" role="search" aria-label="Filter DNS history">
      <label class="sr-only" for="dns-search">Search domains</label>
      <input class="input" id="dns-search" name="q" type="search" placeholder="Search domains" value="${esc(q)}">
      <label class="sr-only" for="dns-router">Router</label>
      <select class="select" id="dns-router" name="router"><option value="">All routers</option>${state.routers.map((r) => `<option value="${r.id}"${router === r.id ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      <button type="submit" class="btn btn-primary btn-sm">${icon('search')} Apply</button>
      ${router || q ? '<a class="btn btn-outline-dark btn-sm" href="/app/logs/dns">Clear</a>' : ''}
    </form>${rangeButtons('dnsRange')}</div>`;
  const note = `<div class="panel dns-note"><div class="alert-row"><span class="action-glyph">${icon('lock')}</span><div class="alert-main"><div class="action-title">Totals only, unless you choose to send names.</div><div class="alert-desc">Routers upload lookup totals by default. To see domains here, choose “Domain names and query counts” on the router under Settings → Log Storage → Cloud. The cloud does not receive which device made a lookup or when.</div></div></div>${soonRow('list', 'Per-device DNS log', 'Which device looked up what, and when.')}</div>`;
  let body = viewState(view);
  if (view.data) {
    body = rows.length
      ? `<div class="table-wrap"><table class="data"><thead><tr><th>Domain</th><th>Router</th><th>Lookups</th></tr></thead><tbody>${rows.map((d) => `<tr><td><strong>${esc(d.name)}</strong></td><td>${esc(routerName(d.router_id))}</td><td>${fmtCount(d.queries)}</td></tr>`).join('')}</tbody></table></div>`
      : q && view.data.domains.length ? empty('search', 'No matching domains', 'Try another search or a longer period.')
        : empty('list', view.data.total ? 'Totals only' : 'No DNS history in this period', view.data.total ? 'Your routers sent lookup totals without domain names.' : 'Totals appear after the router’s first DNS upload.');
  }
  const side = view.data ? `<span class="status-pill status-pill--neutral">${fmtCount(view.data.total)} lookups</span>` : '';
  return head + note + filters + panel('Domains', view.data?.domains.length === 500 ? 'The 500 most looked-up domains in this period.' : 'Most looked-up first.', body, side);
}

/* ---------------- Backups ---------------- */
function renderBackups() {
  const { backups, routers, plan } = state;
  const covered = new Set(backups.map((b) => b.routerId)).size;
  const head = pageHead({
    eyebrow: 'Backups', title: 'Encrypted backups',
    sub: 'Your router encrypts its configuration before upload. We store a file we cannot read.'
  });
  const stats = `<div class="kpi-grid kpi-grid--three">
    ${kpiCard({ label: 'Stored backups', value: backups.length, note: `Latest ${plan.backups === 1 ? 'one' : plan.backups} kept per router`, iconName: 'archive' })}
    ${kpiCard({ label: 'Latest backup', value: backups[0] ? relTime(backups[0].createdAt) : '—', note: backups[0] ? `${esc(routerName(backups[0].routerId))} · ${fmtSize(backups[0].size)}` : 'No backups yet', iconName: 'clock' })}
    ${kpiCard({ label: 'Routers covered', value: covered, unit: `of ${routers.length}`, note: 'With at least one backup', iconName: 'shield' })}
  </div>`;
  const how = `<div class="panel dns-note"><div class="alert-row"><span class="action-glyph">${icon('key')}</span><div class="alert-main"><div class="action-title">Set a passphrase and restore on the router.</div><div class="alert-desc">Go to Settings → Log Storage → Cloud. Once a passphrase is set, the router backs up once a day. Only the router can decrypt a backup, so restoring happens there too. If you lose the passphrase, nobody can recover the backup.</div></div></div>${soonRow('clock', 'Backup schedule', 'Choose from here when the router backs up.')}</div>`;
  const list = backups.length ? `<div class="backup-list">${backups.map((b) => `<div class="backup-row">
    <span class="backup-glyph">${icon('lock')}</span>
    <div class="backup-main"><div class="backup-title">${esc(routerName(b.routerId))}</div><div class="backup-meta">${fmtDateTime(b.createdAt)} · ${fmtSize(b.size)}</div></div>
    <div class="backup-actions"><span class="status-pill status-pill--neutral">${icon('lock')} Encrypted</span></div>
  </div>`).join('')}</div>` : empty('archive', 'No backups yet', 'The first one arrives within a day of setting a passphrase on the router.');
  return head + stats + how + panel('Backup history', 'Newest first.', list);
}

/* ---------------- Alerts ---------------- */
const RULE_META = [
  { key: 'offline', title: 'Router goes offline', desc: 'No check-in for 5 minutes.' },
  { key: 'wan_down', title: 'Internet was down', desc: 'An outage of 2 minutes or more, reported once it ends.', premium: true },
  { key: 'high_cpu', title: 'High CPU load', desc: 'Above 90% for 10 minutes.', premium: true },
  { key: 'high_mem', title: 'High memory use', desc: 'Above 90% for 10 minutes.', premium: true },
  { key: 'high_temp', title: 'High temperature', desc: 'Above 85 °C for 10 minutes.', premium: true },
  { key: 'backup_missing', title: 'Backup missing', desc: 'No new backup for 48 hours on a router that has backups.', premium: true },
  { key: 'new_device', title: 'New device joined', desc: 'A device this router has not reported before.', premium: true }
];

function alertItem(a, canResolve = true) {
  return `<div class="alert-row">
    <span class="alert-glyph alert-glyph--${a.tone}">${icon(ALERT_KINDS[a.kind]?.icon || 'alert-triangle')}</span>
    <div class="alert-main"><div class="alert-title">${esc(a.title)}</div><div class="alert-detail">${esc(a.detail || '')} · ${fmtDateTime(a.createdAt)}</div></div>
    ${a.resolvedAt ? `<span class="alert-time">Resolved ${relTime(a.resolvedAt)}</span>` : canResolve ? `<button type="button" class="btn btn-outline-dark btn-sm alert-action" data-action="resolve-alert" data-id="${a.id}" aria-label="Resolve: ${esc(a.title)}">Resolve</button>` : ''}
  </div>`;
}

function channelRow(name, desc, connected, action) {
  return `<div class="rule-row"><span class="rule-glyph">${icon(name === 'Email' ? 'mail' : name === 'Telegram' ? 'send' : 'message')}</span><div class="rule-main"><div class="rule-title">${name} ${connected ? '<span class="status-pill"><span class="status-dot"></span>On</span>' : ''}</div><div class="rule-desc">${desc}</div></div>${action}</div>`;
}

function renderAlerts(params) {
  const router = routerById(params.router);
  const mine = (a) => !router || a.routerId === router.id;
  const open = openAlerts().filter(mine);
  const resolved = resolvedAlerts().filter(mine);
  const { plan, channels } = state;
  const head = pageHead({
    eyebrow: 'Alerts', title: 'Know when something needs a look.',
    actions: openAlerts().length ? `<button type="button" class="btn btn-primary" data-action="resolve-all-alerts">${icon('check')} Resolve all</button>` : ''
  });
  const filter = router ? `<div class="notice notice--info" role="status">${icon('info')} Showing alerts for ${esc(router.name)}. <a class="text-link" href="/app/alerts">Show all routers</a></div>` : '';
  const queue = `<div class="stack">
    ${panel('Open alerts', '', open.length ? `<div class="alert-list">${open.map((a) => alertItem(a)).join('')}</div>` : empty('check-circle', 'All clear', 'Nothing needs attention right now.'), open.length ? `<span class="status-pill status-pill--warn">${open.length} open</span>` : '')}
    ${panel('Recently resolved', 'Offline and missing-backup alerts resolve themselves when the router recovers.', resolved.length ? `<div class="alert-list">${resolved.slice(0, 10).map((a) => alertItem(a)).join('')}</div>` : empty('archive', 'Nothing resolved yet', 'Resolved alerts stay here.'))}
  </div>`;
  const rules = panel('Alert rules', plan.premium ? 'Choose what should raise an alert.' : 'Free includes the offline alert. Premium adds the rest.', `<div class="rule-list">${RULE_META.map((r) => {
    const locked = r.premium && !plan.premium;
    return `<div class="rule-row"><span class="rule-glyph">${icon(ALERT_KINDS[r.key].icon)}</span><div class="rule-main"><div class="rule-title"><label for="rule-${r.key}">${r.title}</label>${locked ? ' <span class="status-pill status-pill--neutral">Premium</span>' : ''}</div><div class="rule-desc">${r.desc}</div></div><input type="checkbox" class="switch" id="rule-${r.key}" role="switch" data-action="rule-change" data-key="${r.key}"${state.rules[r.key] && !locked ? ' checked' : ''}${locked ? ' disabled' : ''}></div>`;
  }).join('')}</div>`);
  const off = (kind) => `<button type="button" class="btn btn-outline-dark btn-sm" data-action="channel-remove" data-kind="${kind}">Disconnect</button>`;
  const telegram = !channels.telegram_available ? '' : channelRow('Telegram', channels.telegram ? 'Alerts go to your Telegram chat.' : channels.telegram_link ? 'Open the bot and press Start to finish.' : 'Get alerts from our Telegram bot.', channels.telegram,
    channels.telegram ? off('telegram') : channels.telegram_link ? `<a class="btn btn-primary btn-sm" href="${esc(channels.telegram_link)}" target="_blank" rel="noopener noreferrer">Open Telegram ${icon('external')}</a>` : `<button type="button" class="btn btn-outline-dark btn-sm" data-action="telegram-connect"${plan.premium ? '' : ' disabled'}>Connect</button>`);
  const discord = channelRow('Discord', channels.discord ? 'Alerts go to your Discord channel.' : 'Paste a webhook URL. We send a test message to check it.', channels.discord, channels.discord ? off('discord') : '')
    + (channels.discord ? '' : `<form id="discord-form" class="webhook-form" novalidate><label for="discord-url">Discord webhook URL</label><input class="input" id="discord-url" type="url" placeholder="https://discord.com/api/webhooks/…" autocomplete="off" aria-describedby="discord-error"${plan.premium ? '' : ' disabled'}><button type="submit" class="btn btn-outline-dark btn-sm"${plan.premium ? '' : ' disabled'}>Connect</button><span class="field-error" id="discord-error" role="alert"></span></form>`);
  const channelPanel = panel('Where alerts go', plan.premium ? 'Every alert is also listed on this page.' : 'Telegram and Discord are part of Premium.', `<div class="rule-list">${channelRow('Email', `Sent to ${esc(state.account.email)}`, true, '')}${telegram}${discord}${soonRow('globe', 'Webhook', 'Send alerts to your own URL.')}</div>`);
  return head + filter + `<div class="alerts-grid">${queue}<div class="stack">${rules}${channelPanel}</div></div>`;
}

/* ---------------- Billing ---------------- */
function renderBilling(params) {
  const { plan, account, routers, backups } = state;
  const lifetime = account.tester || (plan.term === 'lifetime' && plan.status === 'active');
  const { term, currency } = UI.pricing;
  const head = pageHead({ eyebrow: 'Billing & plan', title: account.tester ? 'Premium is yours, free for life.' : 'Your plan' });
  const paid = params.paid ? `<div class="notice notice--info" role="status">${icon('info')} Thanks. Your plan updates as soon as Dodo confirms the payment.</div>` : '';
  const current = `<section class="panel current-plan">
    <div class="current-plan-main">
      <p class="eyebrow eyebrow--light">Current plan</p>
      <h2 class="current-title">${esc(plan.name)} <span class="status-pill status-pill--trial">${esc(plan.label)}</span></h2>
      <p class="kpi-note">${account.tester ? 'You joined during community testing. Your account keeps every Premium limit after paid plans open.' : esc(plan.detail)}</p>
      ${plan.portal ? `<div class="current-actions"><button type="button" class="btn btn-outline-dark btn-sm" data-action="open-portal">${icon('credit-card')} Invoices and payment method</button></div>` : ''}
    </div>
    <div class="trial-meter">
      <div class="usage-line"><span>Routers</span><strong>${routers.length} / ${plan.routers}</strong></div>
      ${meter(routers.length, plan.routers, `${routers.length} of ${plan.routers} router slots used`)}
      <div class="usage-line"><span>History</span><strong>${plan.historyDays} days</strong></div>
      <div class="usage-line"><span>Backups kept per router</span><strong>${plan.backups}</strong></div>
      <div class="usage-line"><span>Backups stored</span><strong>${backups.length}</strong></div>
    </div>
  </section>`;
  if (lifetime) return head + `<div class="stack">${paid}${current}</div>`;
  const toggle = (label, options, selected, attr) => `<div class="range-group" role="group" aria-label="${label}">${options.map(([value, text]) => `<button type="button" class="range-btn${selected === value ? ' is-active' : ''}" data-action="set-pricing" data-${attr}="${value}" aria-pressed="${selected === value}">${text}</button>`).join('')}</div>`;
  const card = (id) => {
    const premium = id === 'premium';
    const price = (currency === 'inr' ? PLANS[id].priceINR : PLANS[id].priceUSD)[term];
    const suffix = !premium ? '' : term === 'monthly' ? '/month' : term === 'yearly' ? '/year' : ' once';
    const available = plan.checkout.includes(term) && !(term === 'lifetime' && !plan.lifetime_left);
    const button = !premium ? '' : available
      ? `<button type="button" class="btn btn-primary btn-block" data-action="checkout" data-plan="${term}">Continue to payment ${icon('arrow-right')}</button>`
      : `<p class="kpi-note">${term === 'lifetime' && !plan.lifetime_left ? 'Lifetime is sold out.' : 'Payments are not open yet. Nothing is charged.'}</p>`;
    return `<article class="price-card${premium ? ' price-card--featured' : ''}">
      <div class="price-card-head"><div><h3>${PLANS[id].name}</h3></div>${plan.id === id ? '<span class="status-pill">Current</span>' : ''}</div>
      <div class="price-amount"><strong>${currency === 'inr' ? '₹' : '$'}${fmtCount(price)}${suffix}</strong></div>
      <ul class="price-features">${PLAN_FEATURES[id].map((f) => `<li>${icon('check')}<span>${esc(f)}</span></li>`).join('')}</ul>${button}
    </article>`;
  };
  const pricing = panel('Plans', 'Dodo Payments is the seller and handles tax.', `<div class="billing-controls">
      ${toggle('Billing term', [['monthly', 'Monthly'], ['yearly', 'Yearly'], ['lifetime', 'Lifetime']], term, 'term')}
      ${toggle('Currency', [['usd', 'USD'], ['inr', 'INR']], currency, 'currency')}
    </div><div class="plans-grid">${card('free')}${card('premium')}</div>`);
  return head + `<div class="stack">${paid}${current}${pricing}</div>`;
}

/* ---------------- Account ---------------- */
function renderAccount() {
  const { account, plan } = state;
  const head = pageHead({
    eyebrow: 'Account', title: 'Your account and data',
    actions: `<button type="button" class="btn btn-outline-dark" data-action="sign-out">${icon('logout')} Sign out</button>`
  });
  const profile = `<section class="panel">
    <div class="profile-head"><span class="avatar avatar-lg" aria-hidden="true">${esc(initials(account.name))}</span><div class="profile-head-text"><strong>${esc(account.name)}</strong><span>${esc(account.email)}</span>${account.tester ? '<span class="status-pill status-pill--trial">Community tester</span>' : ''}</div></div>
    <dl class="fact-list"><div><dt>Member since</dt><dd>${fmtDate(account.joinedAt)}</dd></div><div><dt>Plan</dt><dd>${esc(plan.name)} · ${esc(plan.label)}</dd></div><div><dt>Sign-in</dt><dd>Email link, no password</dd></div></dl>
  </section>`;
  const row = (title, text, control) => `<div class="data-action-row"><div class="data-action-main"><strong>${title}</strong><span>${text}</span></div>${control}</div>`;
  const data = panel('Your data', '', `<div class="data-actions">
    ${row('Download account data', 'Routers, readings, DNS history, alerts and settings as one JSON file. Encrypted backups and saved history are listed without their contents.', `<a class="btn btn-outline-dark btn-sm" href="/account/export" download>${icon('download')} JSON</a>`)}
    ${row('Privacy and terms', 'What we store, where, and for how long.', `<div class="data-action-buttons"><a class="btn btn-outline-dark btn-sm" href="/privacy">Privacy</a><a class="btn btn-outline-dark btn-sm" href="/terms">Terms</a></div>`)}
    ${row('Delete account', 'Signs you out now and deletes all routers, history and backups within a day.', '<button type="button" class="btn btn-danger-outline btn-sm" data-action="open-delete-account">Delete account</button>')}
  </div>`);
  return head + `<div class="stack">${profile}${data}</div>`;
}

/* ---------------- Dialogs and search ---------------- */
function confirmModal({ title, copy, button, action, attrs = '', danger = true, field = '' }) {
  return `<h2 class="modal-title">${esc(title)}</h2><p class="modal-copy">${esc(copy)}</p>${field}
    <div class="modal-actions"><button type="button" class="btn btn-outline-dark" data-action="close-modal">Cancel</button><button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="${action}" ${attrs}>${esc(button)}</button></div>`;
}

function searchWorkspace(query) {
  const q = query.trim().toLowerCase();
  const items = CONSOLE_NAV.map((p) => ({ title: p.label, meta: 'Page', icon: p.icon, href: p.path }));
  if (!q) return items;
  state.routers.forEach((r) => items.push({ title: r.name, meta: `Router · ${r.model || ''}`, icon: 'router', href: `/app/routers/${r.id}` }));
  state.devices.forEach((d) => items.push({ title: d.name, meta: `Device on ${routerName(d.routerId)} · ${d.mac}`, icon: 'devices', href: `/app/routers/${d.routerId}` }));
  state.alerts.forEach((a) => items.push({ title: a.title, meta: `Alert · ${a.resolvedAt ? 'resolved' : 'open'}`, icon: 'alert-triangle', href: '/app/alerts' }));
  const found = items.filter((i) => `${i.title} ${i.meta}`.toLowerCase().includes(q)).slice(0, 9);
  return found.concat({ title: `Search DNS history for “${query.trim()}”`, meta: 'Domains', icon: 'list', href: hrefWith('/app/logs/dns', { q }) });
}

function searchResultsHtml(query) {
  return searchWorkspace(query).map((r) => `<a class="search-result" href="${esc(r.href)}">${icon(r.icon)}<span class="sr-text"><strong>${esc(r.title)}</strong><span>${esc(r.meta)}</span></span></a>`).join('');
}

function searchModalHtml() {
  return `<div class="search-modal">
    <form id="search-form" class="search-box" role="search">
      <label class="sr-only" for="workspace-search">Search workspace</label>
      <span class="search-box-icon">${icon('search')}</span>
      <input id="workspace-search" name="q" type="search" placeholder="Search routers, devices and alerts" autocomplete="off" autofocus>
    </form>
    <div id="search-results" class="search-results" aria-live="polite">${searchResultsHtml('')}</div>
  </div>`;
}
