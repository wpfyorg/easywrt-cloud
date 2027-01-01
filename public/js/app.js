/* EasyWRT Cloud — routing, forms and event wiring. */
/* eslint-disable no-undef, no-unused-vars */

const HOME_TITLE = 'EasyWRT Cloud — your EasyWRT router, remembered';
const PUBLIC_PAGES = {
  '/': () => renderHome(), '/community': () => renderCommunity(), '/pricing': (params) => renderPricing(params),
  '/self-host': () => renderSelfHost(), '/security': () => renderSecurity(), '/faq': () => renderFaq(),
  '/terms': () => renderTerms(), '/privacy': () => renderPrivacy()
};

function render() {
  const { path, params } = parseRoute();
  UI.route = { path, params };
  UI.pageTitle = '';
  if (path === '/app') return navigate('/app/overview', { replace: true });
  const inApp = path.startsWith('/app/');
  const auth = path === '/login' || path === '/signup';
  if (!state.account && (inApp || path === '/pair')) {
    return navigate(hrefWith('/login', { next: location.pathname + location.search }), { replace: true });
  }
  if (state.account && auth) return navigate(safeNext(params.next), { replace: true });
  if (path === '/pair' && state.account) startPairing(params.code);
  const html = PUBLIC_PAGES[path] ? PUBLIC_PAGES[path](params)
    : auth ? renderAuth(path.slice(1), params)
      : path === '/pair' ? renderPair()
        : inApp ? renderApp(path, params) : renderNotFound();
  // A background refresh must not lose what is being typed or where the page is scrolled.
  const focused = document.activeElement?.id;
  const kept = [...root.querySelectorAll('input[id]:not([type="checkbox"]), select[id]')].map((el) => [el.id, el.value]);
  const same = UI.drawn === path + location.search;
  setHTML(root, html);
  if (same) {
    kept.forEach(([id, value]) => { const el = document.getElementById(id); if (el) el.value = value; });
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  }
  UI.drawn = path + location.search;
  document.body.classList.toggle('surface-light', inApp || auth || path === '/pair');
  document.title = UI.pageTitle ? `${UI.pageTitle} · EasyWRT Cloud` : HOME_TITLE;
  return undefined;
}

function safeNext(value) {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : '/app/overview';
}

// Runs a change, reloads the workspace and reports the outcome. The button stays disabled meanwhile.
async function change(path, body, message, el) {
  if (el) el.disabled = true;
  try {
    await api(path, body);
    await refresh();
    closeModal();
    if (message) toast(message);
    render();
    return true;
  } catch (error) {
    toast(error.message, 'error');
    if (el) el.disabled = false;
    if (state.account) render();
    return false;
  }
}

function downloadDns() {
  const { params } = UI.route;
  const router = routerById(params.router)?.id || '';
  const q = String(params.q || '').trim().toLowerCase();
  const cell = (value) => `"${String(value).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
  const rows = (UI.views[dnsPath(UI.dnsRange, router)]?.data?.domains || []).filter((d) => d.name.includes(q));
  downloadFile('easywrt-cloud-dns.csv', ['domain,router,lookups', ...rows.map((d) => [cell(d.name), cell(routerName(d.router_id)), d.queries].join(','))].join('\n'), 'text/csv');
}

const CLICKS = {
  'close-modal': () => closeModal(),
  'toggle-nav': () => { UI.navOpen = !UI.navOpen; render(); },
  'scroll-to': (el) => {
    const target = document.getElementById(el.dataset.target);
    if (!target) return;
    target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  },
  'reset-magic': () => { UI.sentTo = null; render(); },
  'pair-back': () => { UI.pairing = null; navigate('/pair', { replace: true }); },
  'pair-confirm': (el) => confirmPairing(el),
  'set-range': (el) => { UI[el.dataset.target] = el.dataset.range; render(); },
  'set-metric': (el) => { UI.metric = el.dataset.metric; render(); },
  'router-pause': (el) => {
    const router = routerById(el.dataset.id);
    change(`/routers/${router.id}/reporting`, { paused: !router.paused }, router.paused ? 'Reporting resumed.' : 'Reporting paused.', el);
  },
  'open-rename': (el) => {
    const router = routerById(el.dataset.id);
    openModal(confirmModal({
      title: 'Rename router', copy: 'The name is shown here and in alerts.', button: 'Save', action: 'rename-router', attrs: `data-id="${router.id}"`, danger: false,
      field: `<div class="field"><label for="router-name">Router name</label><input class="input" id="router-name" maxlength="64" value="${esc(router.name)}" autofocus></div>`
    }));
  },
  'rename-router': (el) => change(`/routers/${el.dataset.id}/rename`, { name: document.getElementById('router-name').value }, 'Router renamed.', el),
  'open-remote': (el) => {
    const action = ACTIONS[el.dataset.type];
    openModal(confirmModal({ title: `${action.title}?`, copy: action.confirm, button: action.button, action: 'send-remote', attrs: `data-id="${esc(el.dataset.id)}" data-type="${esc(el.dataset.type)}"`, danger: !!action.danger }));
  },
  'send-remote': (el) => change(`/routers/${el.dataset.id}/actions`, { type: el.dataset.type, ...ACTIONS[el.dataset.type].args }, 'Request queued for the next check-in.', el),
  'open-delete-router': (el) => {
    const router = routerById(el.dataset.id);
    const count = state.backups.filter((b) => b.routerId === router.id).length;
    openModal(confirmModal({ title: `Remove ${router.name}?`, copy: `This permanently deletes its history, alerts and ${plural(count, 'backup')} from the cloud. The router itself is not changed.`, button: 'Remove router', action: 'delete-router', attrs: `data-id="${router.id}"` }));
  },
  'delete-router': async (el) => { if (await change(`/routers/${el.dataset.id}/delete`, {}, 'Router removed.', el)) navigate('/app/routers', { replace: true }); },
  'open-move-history': (el) => {
    const router = routerById(el.dataset.id);
    const target = routerById(document.getElementById('history-target')?.value);
    if (!router || !target) return;
    openModal(confirmModal({
      title: `Move saved history to ${target.name}?`,
      copy: `The saved history moves to ${target.name}. History storage turns off on ${router.name}, so it stops uploading until you turn it on again.`,
      button: 'Move saved history', action: 'move-history', attrs: `data-id="${router.id}" data-target="${target.id}"`, danger: false
    }));
  },
  'move-history': async (el) => {
    const from = routerById(el.dataset.id);
    const to = routerById(el.dataset.target);
    if (await change(`/routers/${el.dataset.id}/history/move`, { target: Number(el.dataset.target) }, `Saved history moved to ${to.name}. History storage is off on ${from.name}.`, el)) {
      navigate(`/app/routers/${to.id}`);
    }
  },
  'open-delete-history': (el) => {
    const router = routerById(el.dataset.id);
    if (!router) return;
    openModal(confirmModal({
      title: 'Delete saved history?',
      copy: `This deletes all saved history for ${router.name} and turns history storage off, so an upload that is running is refused. This cannot be undone.`,
      button: 'Delete saved history', action: 'delete-history', attrs: `data-id="${router.id}"`
    }));
  },
  'delete-history': (el) => {
    const router = routerById(el.dataset.id);
    return change(`/routers/${el.dataset.id}/history/delete`, {}, `Saved history deleted. History storage is off on ${router.name}.`, el);
  },
  'resolve-alert': (el) => change('/alerts/resolve', { id: Number(el.dataset.id) }, 'Alert resolved.', el),
  'resolve-all-alerts': (el) => change('/alerts/resolve', { all: true }, 'All alerts resolved.', el),
  'telegram-connect': (el) => change('/alerts/telegram', {}, '', el),
  'channel-remove': (el) => change('/alerts/remove', { kind: el.dataset.kind }, 'Channel disconnected.', el),
  'open-search': () => { openModal(searchModalHtml()); },
  'download-dns': () => downloadDns(),
  'set-pricing': (el) => {
    if (UI.route.path === '/pricing') {
      const now = UI.route.params;
      return navigate(hrefWith('/pricing', { term: el.dataset.term || now.term, currency: el.dataset.currency || now.currency }), { replace: true });
    }
    UI.pricing = { term: el.dataset.term || UI.pricing.term, currency: el.dataset.currency || UI.pricing.currency };
    return render();
  },
  checkout: (el) => leaveFor(el, () => api('/checkout', { plan: el.dataset.plan })),
  'open-portal': (el) => leaveFor(el, () => api('/portal')),
  'open-delete-account': () => openModal(confirmModal({ title: 'Delete your account?', copy: `This deletes ${state.account.email} with every router, reading and backup. It cannot be undone.`, button: 'Delete account', action: 'delete-account' })),
  'delete-account': async (el) => { if (await change('/account/delete', {}, 'Your account is scheduled for deletion.', el)) navigate('/', { replace: true }); },
  'sign-out': async (el) => { if (await change('/logout', {}, '', el)) navigate('/', { replace: true }); }
};

async function leaveFor(el, request) {
  el.disabled = true;
  try { location.assign((await request()).url); } catch (error) { el.disabled = false; toast(error.message, 'error'); }
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (el && CLICKS[el.dataset.action]) {
    event.preventDefault();
    CLICKS[el.dataset.action](el);
    return;
  }
  const link = event.target.closest('a[href]');
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
  event.preventDefault();
  navigate(link.pathname + link.search);
});

document.addEventListener('change', (event) => {
  const el = event.target.closest('[data-action="rule-change"]');
  if (el) change('/alerts/rules', { [el.dataset.key]: el.checked }, 'Alert rule saved.', el);
});

document.addEventListener('input', (event) => {
  const el = event.target;
  if (el.id === 'workspace-search') setHTML(document.getElementById('search-results'), searchResultsHtml(el.value));
  else if (el.id === 'auth-email') setFieldError('auth-email-error', '');
  else if (el.id === 'discord-url') setFieldError('discord-error', '');
  else if (el.id === 'pair-code') {
    setFieldError('pair-code-error', '');
    el.value = formatPairCode(el.value);
  }
});

const FORMS = {
  'magic-form': async (form, button) => {
    const email = document.getElementById('auth-email').value.trim();
    try {
      await api('/login', { email, next: form.dataset.next });
      UI.sentTo = email;
      render();
    } catch (error) {
      setFieldError('auth-email-error', error.message);
      button.disabled = false;
    }
  },
  'pair-code-form': (form, button) => checkPairCode(document.getElementById('pair-code').value, button),
  'dns-filter-form': () => navigate(hrefWith('/app/logs/dns', {
    q: document.getElementById('dns-search').value.trim(), router: document.getElementById('dns-router').value
  })),
  'discord-form': async (form, button) => {
    try {
      await api('/alerts/discord', { url: document.getElementById('discord-url').value.trim() });
      await refresh();
      toast('Discord connected. Check the channel for a test message.');
      render();
    } catch (error) {
      setFieldError('discord-error', error.message);
      button.disabled = false;
    }
  },
  'search-form': () => document.querySelector('#search-results a')?.click()
};

document.addEventListener('submit', (event) => {
  const handler = FORMS[event.target.id];
  if (!handler) return;
  event.preventDefault();
  const button = event.target.querySelector('[type="submit"]');
  if (button) button.disabled = event.target.id !== 'dns-filter-form';
  handler(event.target, button);
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && state.account && !modal.open) {
    event.preventDefault();
    CLICKS['open-search']();
  } else if (event.key === 'Enter' && event.target.id === 'router-name') {
    event.preventDefault();
    modal.querySelector('[data-action="rename-router"]').click();
  }
});

window.addEventListener('popstate', () => { UI.navOpen = false; closeModal(); render(); });

// Keep an open console current without disturbing a dialog.
async function poll() {
  if (!state.account || document.hidden || modal.open || !UI.route?.path.startsWith('/app/')) return;
  try { await refresh(); if (!modal.open) render(); } catch { /* the next poll tries again */ }
}
setInterval(poll, 30 * 1000);
document.addEventListener('visibilitychange', poll);

(async () => {
  try { await refresh(); } catch (error) {
    if (location.pathname.startsWith('/app') || location.pathname === '/pair') {
      setHTML(root, `<main id="main" class="auth-centered"><div class="auth-state-card"><h1>Could not load your workspace.</h1><p>${esc(error.message)}</p><a class="btn btn-primary" href="${esc(location.pathname)}" target="_self">Try again</a></div></main>`);
      return;
    }
  }
  render();
})();
