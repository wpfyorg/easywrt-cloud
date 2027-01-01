/* EasyWRT Cloud — shared core: server state, API client, helpers, charts. */
/* eslint-disable no-undef, no-unused-vars */

const root = document.getElementById('app');
const modal = document.getElementById('modal');
const modalContent = document.getElementById('modal-content');
const toastsEl = document.getElementById('toasts');

const DAY = 86400000;
const HOUR = 3600000;
const MINUTE = 60000;

const UI = {
  sentTo: null,
  pricing: { term: 'yearly', currency: 'usd' },
  navOpen: false,
  pairing: null,
  formError: '',
  pageTitle: '',
  metricRange: '24h',
  overviewRange: '7d',
  dnsRange: '7d',
  views: {}
};

const ICON_PATHS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M11 16.5h.01"/><path d="M12 13V9"/><path d="M8.5 8.5a5 5 0 0 1 7 0"/><path d="M6 6a8.5 8.5 0 0 1 12 0"/>',
  devices: '<rect x="2.5" y="4" width="13" height="9" rx="2"/><path d="M6 19.5h6"/><path d="M9 13v6.5"/><rect x="17" y="9" width="4.5" height="9" rx="1.5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  database: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/><path d="M4 11.5v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  'credit-card': '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6 15h4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 2.9-6 6.5-6s6.5 2.5 6.5 6"/><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6"/><path d="M18.2 14.4c2 .8 3.3 2.8 3.3 5.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  'arrow-right': '<path d="M4 12h15M13 6l6 6-6 6"/>',
  'arrow-left': '<path d="M20 12H5M11 6l-6 6 6 6"/>',
  'chevron-right': '<path d="m9 5 7 7-7 7"/>',
  'chevron-left': '<path d="m15 5-7 7 7 7"/>',
  'chevron-down': '<path d="m5 9 7 7 7-7"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8 5.4-5.7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  'alert-triangle': '<path d="M12 3 2.8 19.5h18.4L12 3Z"/><path d="M12 9.5v4.5M12 17h.01"/>',
  wifi: '<path d="M2.5 8.5a15 15 0 0 1 19 0"/><path d="M5.5 12a10.5 10.5 0 0 1 13 0"/><path d="M8.7 15.4a6 6 0 0 1 6.6 0"/><path d="M12 19h.01"/>',
  ethernet: '<path d="M4 4v6a5 5 0 0 0 5 5h2v5"/><rect x="13" y="3" width="8" height="6" rx="1.5"/><path d="M15.5 9v3M18.5 9v3"/>',
  cloud: '<path d="M17.5 19H7a5 5 0 0 1-.8-9.94A6 6 0 0 1 17.9 8.5 5.25 5.25 0 0 1 17.5 19Z"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 7.9 7.5 9.5 4.4-1.6 7.5-4.9 7.5-9.5V6L12 3Z"/><path d="m9 12 2.2 2.2 4-4.4"/>',
  lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M12 14v3"/>',
  key: '<circle cx="8" cy="15" r="3.5"/><path d="M10.8 12.5 19 4.3M16.5 6.8l2.7 2.7M14 9.3l2 2"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2"/>',
  download: '<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5"/><path d="M4 20h16"/>',
  upload: '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 20h16"/>',
  refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 8.5A7 7 0 0 1 18.8 7L20 12M4 12l1.2 5a7 7 0 0 0 12.7-1.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
  message: '<path d="M4 5h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 17H9l-5 4v-4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 5Z"/><path d="M8 10h8M8 13.5h5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 6 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-6-3.8-9S9.5 5.7 12 3Z"/>',
  link: '<path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  'file-text': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  activity: '<path d="M3 12h4l2.5-7 5 14 2.5-7h4"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  thermometer: '<path d="M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0Z"/><path d="M12 9v7"/>',
  play: '<path d="m8 5 11 7-11 7V5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/><path d="M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4l11-11-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h5M11 16.5h5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  github: '<path d="M9 19c-4.3 1.4-4.3-2.2-6-2.7M15 21v-3.2c0-.9.1-1.3-.4-1.8 2.6-.3 5.4-1.3 5.4-5.9a4.6 4.6 0 0 0-1.3-3.2c.1-.4.5-1.8-.1-3.5 0 0-1.1-.3-3.6 1.3a12 12 0 0 0-6.3 0C6.2 2.9 5.1 3.2 5.1 3.2c-.6 1.7-.2 3.1-.1 3.5A4.6 4.6 0 0 0 3.7 9.9c0 4.5 2.8 5.6 5.4 5.9-.4.4-.4 1-.4 1.8V21"/>',
  logout: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5"/><path d="M15 8l4 4-4 4M19 12H9"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  'rotate-ccw': '<path d="M3 4v6h6"/><path d="M4.5 15a8 8 0 1 0 .7-7.5L3 10"/>',
  'cloud-upload': '<path d="M17.5 19H7a5 5 0 0 1-.8-9.94A6 6 0 0 1 17.9 8.5 5.25 5.25 0 0 1 17.5 19Z"/><path d="M12 16V9.5M9.5 12 12 9.5l2.5 2.5"/>',
  'shield-lock': '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 7.9 7.5 9.5 4.4-1.6 7.5-4.9 7.5-9.5V6L12 3Z"/><rect x="9.5" y="11" width="5" height="4.5" rx="1.2"/><path d="M10.5 11V9.8a1.5 1.5 0 0 1 3 0V11"/>',
  'clipboard-check': '<rect x="5" y="4.5" width="14" height="16" rx="2"/><path d="M9 4.5V3h6v1.5"/><path d="m8.5 12.5 2.4 2.4 4.6-4.8"/>'
};

function icon(name, extra = '') {
  const paths = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg class="od-icon${extra ? ' ' + extra : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

function setHTML(el, html = '') {
  if (!el) return;
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  el.replaceChildren(...Array.from(doc.body.childNodes));
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function clamp(value, min = 0, max = 100) {
  const n = Number(value);
  return Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
}

function brand(href = '/') {
  return `<a class="brand" href="${href}" aria-label="EasyWRT Cloud home"><img src="/public/assets/brand/logo.svg" alt="" width="30" height="30">EasyWRT <em>Cloud</em></a>`;
}

function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'EW';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function nameFromEmail(email) {
  const local = String(email).split('@')[0] || 'Tester';
  return local.split(/[._-]+/).filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') || 'Tester';
}


/* ---------------- Plans ---------------- */
const PLANS = {
  free: { id: 'free', name: 'Free', priceUSD: { monthly: 0, yearly: 0, lifetime: 0 }, priceINR: { monthly: 0, yearly: 0, lifetime: 0 } },
  premium: { id: 'premium', name: 'Premium', priceUSD: { monthly: 2, yearly: 15, lifetime: 39 }, priceINR: { monthly: 149, yearly: 999, lifetime: 2999 } }
};

const PLAN_FEATURES = {
  free: [
    '1 router in your workspace',
    '7 days of health and DNS history',
    'Latest encrypted backup',
    'Router offline alert by email'
  ],
  premium: [
    '5 routers in your workspace',
    '1 year of health and DNS history',
    'Latest 30 encrypted backups per router',
    'Every alert, by email, Telegram and Discord',
    'Remote actions from a fixed list'
  ]
};

/* ---------------- Server state ---------------- */
const SIGNED_OUT = { account: null, plan: null, routers: [], devices: [], backups: [], alerts: [], actions: [], rules: {}, channels: {} };
let state = SIGNED_OUT;

async function api(path, body) {
  let response;
  try {
    response = await fetch(`/app-api${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
  } catch {
    throw new Error('Could not reach EasyWRT Cloud. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && state.account) {
    state = SIGNED_OUT;
    render();
  }
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.error || 'Something went wrong. Try again.'), { code: data?.code });
  }
  return data;
}

const ms = (seconds) => (seconds ? seconds * 1000 : null);

const ALERT_KINDS = {
  offline: { title: (name) => `${name} went offline`, icon: 'cloud', tone: 'coral' },
  wan_down: { title: (name) => `Internet was down at ${name}`, icon: 'globe', tone: 'coral' },
  new_device: { title: (name) => `New device on ${name}`, icon: 'devices', tone: 'amber' },
  high_cpu: { title: (name) => `High CPU on ${name}`, icon: 'cpu', tone: 'amber' },
  high_mem: { title: (name) => `High memory use on ${name}`, icon: 'server', tone: 'amber' },
  high_temp: { title: (name) => `High temperature on ${name}`, icon: 'thermometer', tone: 'amber' },
  backup_missing: { title: (name) => `Backup missing for ${name}`, icon: 'archive', tone: 'amber' }
};

function applyState(data) {
  if (!data.account) { state = SIGNED_OUT; return; }
  const names = new Map(data.routers.map((r) => [r.id, r.name]));
  state = {
    account: { ...data.account, name: nameFromEmail(data.account.email), joinedAt: ms(data.account.created) },
    plan: { ...data.plan, id: data.plan.premium ? 'premium' : 'free', name: data.plan.premium ? 'Premium' : 'Free', trialEnd: ms(data.plan.trial_end) },
    routers: data.routers.map((r) => ({ ...r, id: String(r.id), uptimeSec: r.uptime, lastCheckin: ms(r.last_seen) })),
    devices: data.devices.map((d) => ({ ...d, routerId: String(d.router_id), name: d.name || d.mac, lastSeen: ms(d.last_seen) })),
    backups: data.backups.map((b) => ({ id: b.id, routerId: String(b.router_id), size: b.size, createdAt: ms(b.at) })),
    alerts: data.alerts.map((a) => ({
      id: a.id, kind: a.kind, routerId: String(a.router_id), detail: a.detail, tone: ALERT_KINDS[a.kind]?.tone || 'amber',
      title: ALERT_KINDS[a.kind]?.title(names.get(a.router_id)) || 'Alert', createdAt: ms(a.at), resolvedAt: ms(a.resolved)
    })),
    actions: data.actions.map((a) => ({ id: a.id, routerId: String(a.router_id), kind: a.type, status: a.status, detail: a.result, requestedAt: ms(a.created) })),
    rules: data.rules,
    channels: data.channels
  };
}

async function refresh() {
  applyState(await api('/state'));
}

// Data for one screen: returns what is cached and fetches it again once it is a minute old.
function viewData(path) {
  const view = UI.views[path] || (UI.views[path] = { at: 0, data: null, error: '', busy: false });
  if (!view.busy && Date.now() - view.at > 55 * 1000) {
    view.busy = true;
    api(path).then((data) => { view.data = data; view.error = ''; }, (error) => { view.error = error.message; })
      .finally(() => { view.busy = false; view.at = Date.now(); render(); });
  }
  return view;
}

function workspacePlan() { return state.plan; }
function routerById(id) { return state.routers.find((r) => r.id === String(id)) || null; }
function routerName(id) { const r = routerById(id); return r ? r.name : 'Removed router'; }
function routerOnline(r) { return !!(r && r.online && !r.paused); }
function openAlerts() { return state.alerts.filter((a) => !a.resolvedAt); }
function resolvedAlerts() { return state.alerts.filter((a) => !!a.resolvedAt); }

/* ---------------- Formatting ---------------- */
const dateTimeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function fmtDateTime(ts) {
  if (!ts) return '—';
  try { return dateTimeFmt.format(new Date(ts)); } catch { return '—'; }
}

function fmtDate(ts) {
  if (!ts) return '—';
  try { return dateFmt.format(new Date(ts)); } catch { return '—'; }
}

function relTime(ts) {
  if (!ts) return 'never';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 45 * 1000) return 'just now';
  if (diff < HOUR) return `${Math.max(1, Math.round(diff / MINUTE))} min ago`;
  if (diff < DAY) return `${Math.round(diff / HOUR)} h ago`;
  if (diff < 2 * DAY) return 'yesterday';
  if (diff < 14 * DAY) return `${Math.round(diff / DAY)} d ago`;
  return fmtDate(ts);
}

function fmtUptime(sec) {
  if (!sec) return '—';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const fmtCount = (n) => Number(n || 0).toLocaleString('en-US');

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : (many || one + 's')}`;
}

/* ---------------- Routing ---------------- */
function parseRoute() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  return { path, params: Object.fromEntries(new URLSearchParams(location.search)) };
}

function hrefWith(path, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
  return query.size ? `${path}?${query}` : path;
}

function navigate(href, { replace = false } = {}) {
  if (href !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', href);
  UI.navOpen = false;
  UI.formError = '';
  closeModal();
  render();
  window.scrollTo(0, 0);
}

/* ---------------- Modal + toasts ---------------- */
function openModal(html, { bare = false } = {}) {
  if (!modal || !modalContent) return;
  if (modal.open) modal.close();
  setHTML(modalContent, bare ? html : `<div class="modal-inner">${html}</div>`);
  modal.showModal();
}

function closeModal() {
  if (modal && modal.open) modal.close();
}

function toast(message, tone = 'ok') {
  if (!toastsEl) return;
  const el = document.createElement('div');
  el.className = `toast${tone === 'error' ? ' toast--error' : tone === 'info' ? ' toast--info' : ''}`;
  const iconName = tone === 'error' ? 'alert-triangle' : tone === 'info' ? 'info' : 'check-circle';
  setHTML(el, `${icon(iconName)}<span>${esc(message)}</span>`);
  toastsEl.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  }, 3600);
}

function downloadFile(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setFieldError(id, message = '') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message || '';
  const input = el.closest('.field')?.querySelector('input, select, textarea');
  if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function shotFrame(src, alt, { url = 'easywrt.bricksgenius.com', loading = 'lazy', caption = '' } = {}) {
  return `<figure class="shot-frame">
    <div class="shot-chrome" aria-hidden="true"><span class="shot-dots"><span></span><span></span><span></span></span><span class="shot-url">${icon('lock')}${esc(url)}</span></div>
    <img src="${esc(src)}" alt="${esc(alt)}" width="2160" height="1350" loading="${esc(loading)}" decoding="async">
    ${caption ? `<figcaption class="shot-caption">${icon('info')} ${esc(caption)}</figcaption>` : ''}
  </figure>`;
}

/* ---------------- Charts ---------------- */
let chartSeq = 0;

function smoothLine(points) {
  if (!points.length) return '';
  let d = `M ${points[0][0].toFixed(2)},${points[0][1].toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d;
}

function trendChart({ data, labels, dark = false, color = '#2f7dff', unit = '%', ariaLabel = 'Trend chart' }) {
  const vals = (data || []).map(Number);
  if (vals.length < 2) return '';
  const w = 640, h = 200, padL = 6, padR = 6, padT = 12, padB = 10;
  const rawMax = Math.max(...vals, 1);
  const max = Math.max(10, Math.ceil(rawMax * 1.18 / 10) * 10);
  const xFor = (i) => padL + (i / (vals.length - 1)) * (w - padL - padR);
  const yFor = (v) => padT + (1 - clamp(v, 0, max) / max) * (h - padT - padB);
  const pts = vals.map((v, i) => [xFor(i), yFor(v)]);
  const line = smoothLine(pts);
  const area = `${line} L ${pts[pts.length - 1][0].toFixed(2)},${(h - padB).toFixed(2)} L ${pts[0][0].toFixed(2)},${(h - padB).toFixed(2)} Z`;
  const id = ++chartSeq;
  const ticks = [0, 0.5, 1].map((t) => padT + t * (h - padT - padB));
  return `<div class="trend${dark ? ' trend--dark' : ''}" role="img" aria-label="${esc(ariaLabel)}">
    <div class="trend-y" aria-hidden="true"><span>${max}${esc(unit)}</span><span>${Math.round(max / 2)}${esc(unit)}</span><span>0${esc(unit)}</span></div>
    <div class="trend-plot">
      <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs><linearGradient id="trendFill${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${esc(color)}" stop-opacity="0.3"/><stop offset="100%" stop-color="${esc(color)}" stop-opacity="0"/></linearGradient></defs>
        <g class="trend-grid">${ticks.map((y) => `<line x1="${padL}" x2="${w - padR}" y1="${y.toFixed(2)}" y2="${y.toFixed(2)}"/>`).join('')}</g>
        <path d="${area}" fill="url(#trendFill${id})"/>
        <path class="trend-line" d="${line}" stroke="${esc(color)}"/>
      </svg>
    </div>
    <div class="trend-x" aria-hidden="true">${labels.map((l) => `<span>${esc(l)}</span>`).join('')}</div>
  </div>`;
}


// Draws samples at their real time. A gap of missing check-ins stays a gap.
function timeChart({ points, key, from, to, color = '#2f7dff', unit = '', ariaLabel = 'Chart', bars = false }) {
  const rows = points.filter((p) => typeof p[key] === 'number');
  if (!rows.length) return '';
  const w = 640, h = 200, padL = 6, padR = 6, padT = 12, padB = 10;
  const peak = Math.max(...rows.map((p) => p[key]));
  const step = 10 ** Math.floor(Math.log10(Math.max(peak * 1.15, 0.1)));
  const max = Number((Math.ceil((peak * 1.15 || 0.1) / step) * step).toPrecision(3));
  const x = (t) => padL + clamp((t - from) / (to - from), 0, 1) * (w - padL - padR);
  const y = (v) => padT + (1 - clamp(v, 0, max) / max) * (h - padT - padB);
  const base = h - padB;
  const span = (to - from) / Math.max(points.length, 1);
  let shapes = '';
  if (bars) {
    const width = Math.max(2, (w - padL - padR) / points.length * 0.62);
    shapes = rows.map((p) => `<rect x="${(x(p.t) - width / 2).toFixed(1)}" y="${y(p[key]).toFixed(1)}" width="${width.toFixed(1)}" height="${(base - y(p[key])).toFixed(1)}" fill="${color}"/>`).join('');
  } else {
    const gap = Math.max(span * 4, 300);
    const runs = [];
    rows.forEach((p, i) => {
      if (i && p.t - rows[i - 1].t <= gap) runs[runs.length - 1].push(p);
      else runs.push([p]);
    });
    const id = ++chartSeq;
    shapes = `<defs><linearGradient id="timeFill${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.3"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>`
      + runs.map((run) => {
        const line = run.map((p) => `${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`);
        const end = run.length === 1 ? `L ${(x(run[0].t) + 2).toFixed(1)},${y(run[0][key]).toFixed(1)}` : '';
        return `<path d="M ${line.join(' L ')} L ${x(run.at(-1).t).toFixed(1)},${base} L ${x(run[0].t).toFixed(1)},${base} Z" fill="url(#timeFill${id})"/><path class="trend-line" d="M ${line.join(' L ')} ${end}" stroke="${color}"/>`;
      }).join('');
  }
  const day = to - from <= 86400;
  const label = new Intl.DateTimeFormat(undefined, day ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' });
  const ticks = [0, 0.25, 0.5, 0.75].map((f) => label.format(new Date((from + (to - from) * f) * 1000))).concat('Now');
  return `<div class="trend" role="img" aria-label="${esc(`${ariaLabel}. Latest ${rows.at(-1)[key]}${unit}, highest ${peak}${unit}.`)}">
    <div class="trend-y" aria-hidden="true"><span>${fmtCount(max)}${esc(unit)}</span><span>${fmtCount(max / 2)}${esc(unit)}</span><span>0${esc(unit)}</span></div>
    <div class="trend-plot"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <g class="trend-grid">${[0, 0.5, 1].map((f) => padT + f * (h - padT - padB)).map((v) => `<line x1="${padL}" x2="${w - padR}" y1="${v}" y2="${v}"/>`).join('')}</g>${shapes}
    </svg></div>
    <div class="trend-x" aria-hidden="true">${ticks.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
  </div>`;
}
