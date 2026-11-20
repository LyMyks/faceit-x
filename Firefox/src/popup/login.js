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
  const show = (text, cls = '', hint = '') => { $('state').textContent = text; $('state').className = cls; $('hint').textContent = hint; };
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || {}); }));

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
      back = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    } catch (e) {
      $('again').hidden = false;
      return show('Окно FACEIT закрыто', 'bad', String(e?.message || e));
    }
    const p = new URLSearchParams(back.split('#')[1] || back.split('?')[1] || '');
    if (p.get('state') && p.get('state') !== state) { $('again').hidden = false; return show('Вход не удался', 'bad', 'Ответ FACEIT не совпал с запросом.'); }
    const code = p.get('code'), token = p.get('access_token');
    if (!code && !token) { $('again').hidden = false; return show('Вход не удался', 'bad', p.get('error_description') || p.get('error') || 'FACEIT не вернул код входа.'); }
    show('Проверяем аккаунт…');
    const r = await send({ type: 'auth:exchange', code, token, verifier, redirect });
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
