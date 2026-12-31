/* EasyWRT Cloud — email-link sign-in and router pairing. */
/* eslint-disable no-undef, no-unused-vars */

function minimalHeader(action = '') {
  return `<header class="minimal-head">
    ${brand('/')}
    <div class="minimal-actions"><a class="text-link" href="/">${icon('arrow-left')}Back to site</a>${action}</div>
  </header>`;
}

function authArt(isSignup) {
  const items = isSignup
    ? ['Community testing · Premium free for life', 'Email link only · no password to remember', 'No card required']
    : ['The EasyWRT UI on your router keeps working', 'One workspace for every paired router', 'Open-source server under AGPL-3.0'];
  return `<aside class="auth-art" aria-label="About EasyWRT Cloud">
    <div>
      <p class="eyebrow">EasyWRT Cloud</p>
      <h2>${isSignup ? 'Start with visibility. Stay for the history.' : 'Your router stays yours. The cloud just remembers.'}</h2>
      <p class="art-lead">Health trends, DNS history and encrypted backups in one console. The router starts every connection, so no ports are opened.</p>
    </div>
    ${shotFrame('/public/assets/cloud/overview.png', 'EasyWRT Cloud overview with router status, DNS lookups and open alerts', { loading: 'eager', caption: 'Overview, sample data' })}
    <ul class="art-facts">${items.map((item) => `<li>${icon('check')}<span>${esc(item)}</span></li>`).join('')}</ul>
  </aside>`;
}

const LINK_ERRORS = {
  link: 'That sign-in link was already used or has expired. Request a new one.',
  deleted: 'This account is scheduled for deletion and cannot be signed in.'
};

function renderAuth(mode, params) {
  const isSignup = mode === 'signup';
  if (UI.sentTo) return renderLinkSent();
  UI.pageTitle = isSignup ? 'Create account' : 'Sign in';
  const next = safeNext(params.next);
  const pairing = next.startsWith('/pair');
  const other = hrefWith(isSignup ? '/login' : '/signup', { next: params.next });
  const error = LINK_ERRORS[params.error];
  return `${minimalHeader(`<a class="text-link" href="${esc(other)}">${isSignup ? 'Sign in' : 'Create account'} ${icon('arrow-right')}</a>`)}
  <main id="main" tabindex="-1">
    <div class="auth-shell">
      <section class="auth-form-side" aria-labelledby="auth-title">
        <div class="auth-card">
          <p class="eyebrow eyebrow--light">${pairing ? 'Connect your router' : isSignup ? 'Community testing' : 'Welcome back'}</p>
          <h1 class="auth-title" id="auth-title">${pairing ? 'Sign in to connect your router.' : isSignup ? 'Create your account.' : 'Sign in by email.'}</h1>
          <p class="auth-sub">${isSignup ? 'Enter your email and we’ll send a link. Accounts created during community testing keep Premium free for life.' : 'Enter your email and we’ll send a sign-in link. If you are new, it creates your account.'}</p>
          ${error ? `<div class="notice notice--error" role="alert">${esc(error)}</div>` : ''}
          <form id="magic-form" data-next="${esc(next)}" novalidate>
            <div class="field">
              <label for="auth-email">Email address</label>
              <input class="input" id="auth-email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" aria-describedby="auth-email-error" required autofocus>
              <span class="field-error" id="auth-email-error" role="alert"></span>
            </div>
            <button type="submit" class="btn btn-primary btn-block">Email me a link ${icon('arrow-right')}</button>
          </form>
          <p class="auth-foot">By continuing you agree to the <a class="text-button" href="/terms">terms</a> and <a class="text-button" href="/privacy">privacy policy</a>.</p>
        </div>
      </section>
      ${authArt(isSignup)}
    </div>
  </main>`;
}

function renderLinkSent() {
  UI.pageTitle = 'Check your email';
  return `${minimalHeader()}
  <main id="main" tabindex="-1">
    <div class="auth-centered">
      <div class="auth-state-card">
        <div class="auth-state-icon">${icon('mail')}</div>
        <h1>Check your inbox.</h1>
        <p>We sent a link to <strong>${esc(UI.sentTo)}</strong>. It works once and expires in 15 minutes. If it isn’t there, check your spam folder.</p>
        <div class="auth-state-actions"><button type="button" class="btn btn-outline-dark" data-action="reset-magic">${icon('arrow-left')} Use a different email</button></div>
      </div>
    </div>
  </main>`;
}

/* ---------------- Pairing ---------------- */
function formatPairCode(code = '') {
  const clean = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

// The router opens /pair?code=…; the code is checked straight away.
function startPairing(code) {
  if (UI.pairing) return;
  UI.pairing = { step: 1, code: formatPairCode(code), model: '', known: state.routers.map((r) => r.id) };
  if (UI.pairing.code.length === 9) setTimeout(() => checkPairCode(UI.pairing.code), 0);
}

async function checkPairCode(value, button) {
  const code = formatPairCode(value);
  UI.pairing.code = code;
  try {
    if (code.length !== 9) throw new Error('Enter the full 8-character code.');
    const found = await api(`/pair?code=${encodeURIComponent(code)}`);
    Object.assign(UI.pairing, { step: 2, model: found.model || '' });
    render();
  } catch (error) {
    setFieldError('pair-code-error', error.message);
    if (button) button.disabled = false;
  }
}

async function confirmPairing(button) {
  const pairing = UI.pairing;
  button.disabled = true;
  try {
    await api('/pair', { code: pairing.code, name: document.getElementById('pair-name').value.trim() });
  } catch (error) {
    UI.formError = error.message;
    render();
    return;
  }
  pairing.step = 3;
  UI.formError = '';
  render();
  // The router collects its token within a few seconds of approval.
  for (let i = 0; i < 40 && UI.pairing === pairing; i += 1) {
    await new Promise((done) => { setTimeout(done, 3000); });
    try { await refresh(); } catch { continue; }
    const router = state.routers.find((r) => !pairing.known.includes(r.id));
    if (router && UI.pairing === pairing) {
      Object.assign(pairing, { step: 4, router: router.id });
      if (UI.route.path === '/pair') render();
      return;
    }
  }
  if (UI.pairing === pairing) { pairing.late = true; if (UI.route.path === '/pair') render(); }
}

function pairStepper(step) {
  return `<ol class="stepper" aria-label="Pairing progress">${['Enter code', 'Approve', 'Connect'].map((label, i) => {
    const done = step > i + 1;
    return `<li class="step ${done ? 'is-done' : step === i + 1 ? 'is-current' : ''}"><span class="step-index">${done ? icon('check') : i + 1}</span><span class="step-label">${label}</span></li>`;
  }).join('')}</ol>`;
}

function pairAside() {
  const { plan, routers } = state;
  return `<aside class="pair-aside" aria-labelledby="pair-aside-title">
    <div>
      <p class="eyebrow">Outbound only</p>
      <h2 id="pair-aside-title">One code. No port forwarding.</h2>
      <p>The router checks in over its own outbound HTTPS connection. The cloud never dials into your network.</p>
    </div>
    ${shotFrame('/public/assets/cloud/router-history.png', 'EasyWRT Cloud router page with 7 days of CPU history, devices and remote actions', { loading: 'eager', caption: 'Seven days of history, sample data' })}
    <div class="pair-aside-foot">${icon('info')}<span><strong>${routers.length} of ${plan.routers}</strong> router slots used on ${esc(plan.name)}.</span></div>
  </aside>`;
}

function renderPair(params) {
  UI.pageTitle = 'Pair a router';
  if (!state.account) {
    navigate(hrefWith('/login', { next: hrefWith('/pair', { code: params.code }) }), { replace: true });
    return '';
  }
  const p = UI.pairing;
  const full = state.routers.length >= state.plan.routers;
  const error = UI.formError ? `<div class="notice notice--error" role="alert">${esc(UI.formError)}</div>` : '';
  let card;
  if (full && p.step < 3) {
    card = `<h1 class="pair-title">Your router slots are full.</h1><p class="pair-sub">${esc(state.plan.name)} includes ${plural(state.plan.routers, 'router')}. Remove one to add another.</p><div class="pair-actions"><a class="btn btn-primary" href="/app/routers">Go to routers</a></div>`;
  } else if (p.step === 1) {
    card = `${pairStepper(1)}
      <h1 class="pair-title">Enter the code from your router.</h1>
      <p class="pair-sub">On the router, open <strong>Settings → Log Storage → Cloud → EasyWRT Cloud</strong> and press Connect. The code lasts 10 minutes.</p>
      <form id="pair-code-form" novalidate>
        <div class="field">
          <label for="pair-code">Pairing code</label>
          <input class="input input-code" id="pair-code" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" value="${esc(p.code)}" maxlength="9" aria-describedby="pair-code-error" required autofocus>
          <span class="field-error" id="pair-code-error" role="alert"></span>
        </div>
        <div class="pair-actions"><a class="btn btn-outline-dark" href="/app/routers">Cancel</a><button type="submit" class="btn btn-primary">Continue ${icon('arrow-right')}</button></div>
      </form>`;
  } else if (p.step === 2) {
    card = `${pairStepper(2)}
      <h1 class="pair-title">Approve this router?</h1>
      <p class="pair-sub">Check that this code matches the one on your router’s screen. Only approve a router you control.</p>
      <dl class="pair-review"><div><dt>Code</dt><dd class="pair-review-value mono">${esc(p.code)}</dd></div><div><dt>Hardware</dt><dd>${esc(p.model || 'Not reported')}</dd></div></dl>
      ${error}
      <div class="field"><label for="pair-name">Router name <span class="optional">optional</span></label><input class="input" id="pair-name" type="text" autocomplete="off" placeholder="Home router" maxlength="64"></div>
      <div class="pair-actions"><button type="button" class="btn btn-outline-dark" data-action="pair-back">${icon('arrow-left')} Different code</button><button type="button" class="btn btn-primary" data-action="pair-confirm">${icon('link')} Approve router</button></div>`;
  } else if (p.step === 3) {
    card = `${pairStepper(3)}
      <h1 class="pair-title">${p.late ? 'The router has not connected yet.' : 'Waiting for your router…'}</h1>
      <p class="pair-sub">${p.late ? 'Keep the Cloud page open on the router until it says connected. If the code has expired, press Connect there again for a new one.' : 'Approved. Keep the Cloud page open on the router; it usually connects within a few seconds.'}</p>
      ${p.late ? '<div class="pair-actions"><button type="button" class="btn btn-primary" data-action="pair-back">Enter a new code</button></div>' : ''}`;
  } else {
    card = `${pairStepper(4)}<div class="pair-done">
      <div class="pair-done-mark">${icon('check-circle')}</div>
      <h1 class="pair-title">${esc(routerName(p.router))} is connected.</h1>
      <p class="pair-sub">The first readings arrive within a minute or two.</p>
      <div class="pair-actions"><a class="btn btn-primary" href="/app/routers/${p.router}">Open router ${icon('arrow-right')}</a><button type="button" class="btn btn-outline-dark" data-action="pair-back">Pair another</button></div>
    </div>`;
  }
  return `${minimalHeader(`<a class="text-link" href="/app/routers">${icon('arrow-left')} Routers</a>`)}
  <main id="main" tabindex="-1"><div class="pair-shell"><div class="pair-card">${card}</div>${pairAside()}</div></main>`;
}
