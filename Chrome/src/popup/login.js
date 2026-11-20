// FACEIT X — "Войти через FACEIT" (FACEIT Connect, Authorization Code with PKCE).
// Runs in its own small window: the extension's popup closes as soon as FACEIT's window takes focus,
// and the background may be put to sleep while you choose your account — this page stays alive until
// the sign-in is done. The browser opens FACEIT's window (identity.launchWebAuthFlow) and hands back
// only the code; the background swaps it for your account through our server.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const CLIENT_ID = new URLSearchParams(location.search).get('client') || '';
  const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const show = (text, cls = '', hint = '') => {
    $('state').textContent = text; $('state').className = cls; $('hint').textContent = hint;
    if (cls === 'bad') note(`ошибка: ${text} — ${hint}`);
  };
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || {}); }));

  // FACEIT's sign-in sits behind a Cloudflare check: its first answer is a 403 page that passes by itself in
  // a second or two, but launchWebAuthFlow gives up on any error page ("Authorization page could not be
  // loaded"). So the sign-in opens in an ordinary small window and FACEIT's redirect is caught there (the
  // manifest's host permissions are what let us see those URLs). FACEIT may send it to the redirect address
  // registered for the app (the Firefox build's extensions.allizom.org) instead of the one asked for, so
  // either address counts — in this window of ours only (a wrong state is still refused below).
  const isBack = (u, redirect) => {
    if (u.startsWith(redirect)) return true;
    try { return /\.(chromiumapp\.org|extensions\.allizom\.org)$/.test(new URL(u).hostname); } catch { return false; }
  };
  // what the sign-in went through, for finding out why it stuck: addresses without their values, kept locally
  const trail = [];
  const note = (what) => {
    trail.push(`${new Date().toISOString().slice(11, 19)} ${what}`);
    try { chrome.storage.local.set({ fxLoginTrail: trail.slice(-30) }); } catch { /* storage gone */ }
  };
  const bare = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname} ?${[...x.searchParams.keys()].join(',')} #${[...new URLSearchParams(x.hash.slice(1)).keys()].join(',')}`; } catch { return String(u).slice(0, 60); } };
  function authWindow(url, redirect) {
    return new Promise((resolve, reject) => {
      let winId = null, tabId = null, over = false;
      const end = (err, back) => {
        if (over) return;
        over = true;
        chrome.tabs.onUpdated.removeListener(onUpd);
        chrome.windows.onRemoved.removeListener(onRem);
        if (winId != null) chrome.windows.remove(winId).catch(() => {});
        if (err) reject(err); else resolve(back);
      };
      const onUpd = (id, info, tab) => {
        if (id !== tabId) return;
        const u = info.url || tab?.url || '';
        if (info.url || info.status) note(`tab ${info.status || ''} ${u ? bare(u) : '(адрес не виден)'}`);
        if (u && isBack(u, redirect)) end(null, u);
      };
      const onRem = (id) => { if (id === winId) { winId = null; note('окно закрыто'); end(new Error('Окно входа закрыто')); } };
      chrome.tabs.onUpdated.addListener(onUpd);
      chrome.windows.onRemoved.addListener(onRem);
      chrome.windows.create({ url, type: 'popup', width: 520, height: 720, focused: true })
        .then((w) => { winId = w.id; tabId = w.tabs?.[0]?.id ?? null; note(`окно открыто, вкладка ${tabId}`); }, (e) => { note(`окно не открылось: ${e?.message || e}`); end(e); });
    });
  }

  async function run() {
    $('again').hidden = true;
    if (!CLIENT_ID || !chrome.identity?.launchWebAuthFlow) return show('Вход через FACEIT недоступен', 'bad', 'Браузер не поддерживает окно входа.');
    show('Ждём вход в окне FACEIT…', '', 'Войдите и нажмите «Одобрить». Это окно закроется само.');
    const redirect = chrome.identity.getRedirectURL();
    const state = crypto.randomUUID();
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const url = `https://accounts.faceit.com/?response_type=code&client_id=${encodeURIComponent(CLIENT_ID)}` +
      `&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256` +
      `&state=${state}&redirect_popup=true&lang=ru`;
    let back;
    try {
      note(`старт, ждём ответ на ${redirect}`);
      back = chrome.windows?.create ? await authWindow(url, redirect) : await chrome.identity.launchWebAuthFlow({ url, interactive: true });
      note(`ответ: ${bare(back)}`);
    } catch (e) {
      $('again').hidden = false;
      return show('Окно FACEIT закрыто', 'bad', String(e?.message || e));
    }
    const p = new URLSearchParams(back.split('#')[1] || back.split('?')[1] || '');
    if (p.get('state') && p.get('state') !== state) { $('again').hidden = false; return show('Вход не удался', 'bad', 'Ответ FACEIT не совпал с запросом.'); }
    const code = p.get('code'), token = p.get('access_token');
    if (!code && !token) { $('again').hidden = false; return show('Вход не удался', 'bad', p.get('error_description') || p.get('error') || 'FACEIT не вернул код входа.'); }
    show('Проверяем аккаунт…');
    // the code is swapped with the redirect address FACEIT actually used, which may not be the one asked for
    let used = redirect;
    try { const x = new URL(back); used = x.origin + x.pathname; } catch { /* keep ours */ }
    const r = await send({ type: 'auth:exchange', code, token, verifier, redirect: used });
    note(r.account ? 'сервер: вошли' : `сервер: ${r.error || 'нет ответа'}`);
    if (r.account) {
      show(`Вы вошли: ${r.account.nickname}`, 'ok', 'Окно закроется через секунду.');
      setTimeout(() => window.close(), 1200);
    } else {
      $('again').hidden = false;
      show('Вход не удался', 'bad', r.error || 'Сервер FACEIT X не ответил.');
    }
  }
  $('again').addEventListener('click', run);
  run();
})();
