// FACEIT X — service worker. All data requests are made from the page / popup itself.
// The only exception is fonts: faceit.com's CSP may block web fonts, so the worker downloads them once
// from Google Fonts, keeps them in storage.local and hands them to the page as raw bytes.

// the wallpaper DB (a service worker loads it itself; the Firefox build lists it in the manifest)
if (typeof importScripts === 'function' && typeof FXWpDb === 'undefined') { try { importScripts('lib/wpdb.js'); } catch { /* no DB: wallpapers from the catalog can't be saved */ } }
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Geist:wght@400..800&family=JetBrains+Mono:wght@400..800&family=Silkscreen:wght@400;700&display=swap';
const FONT_VER = 2;

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// the interface-font choice was tried and dropped (2026-10-22): its setting and downloaded fonts go
['inter', 'roboto', 'montserrat', 'rubik', 'unbounded'].forEach((id) => chrome.storage.local.remove(`fxFont_${id}`).catch(() => {}));
chrome.storage.sync.remove('uiFont').catch(() => {});

// Bundle the small display face separately so it also works offline.
let matrixPromise;
function matrixFace() {
  matrixPromise ??= fetch(chrome.runtime.getURL('src/lib/fx-matrix.woff'))
    .then(res => res.arrayBuffer())
    .then(buf => [{ family: 'FX Matrix', data: toB64(buf) }])
    .catch(() => []);
  return matrixPromise;
}

let fontsPromise = null;
function loadFonts() {
  fontsPromise = fontsPromise || (async () => {
    const { fxFonts } = await chrome.storage.local.get('fxFonts');
    if (fxFonts?.v === FONT_VER && fxFonts.fonts?.length) return fxFonts.fonts;
    const fonts = await fetchFaces(FONT_CSS);
    if (fonts.length) await chrome.storage.local.set({ fxFonts: { v: FONT_VER, fonts } });
    return fonts;
  })().catch(() => { fontsPromise = null; return []; });
  return fontsPromise;
}
// a Google Fonts stylesheet → its Latin and Cyrillic faces as raw bytes
async function fetchFaces(src) {
  const css = await (await fetch(src)).text();
  const fonts = [];
  for (const [, subset, body] of css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g)) {
    if (!/^(latin|cyrillic)$/.test(subset)) continue;
    const get = (k) => (body.match(new RegExp(k + ':\\s*([^;]+);')) || [])[1]?.trim();
    const url = (body.match(/url\(([^)]+)\)/) || [])[1];
    if (!url) continue;
    const res = await fetch(url);
    if (!res.ok) continue;
    fonts.push({ family: get('font-family').replace(/['"]/g, ''), weight: get('font-weight') || '400', range: get('unicode-range') || 'U+0-10FFFF', data: toB64(await res.arrayBuffer()) });
  }
  return fonts;
}

// ---- ping to FACEIT server locations ----
// Every location has a probe host: https://{location}.{region}.ping.faceit.com/ (e.g. moscow.eu…),
// the same one FACEIT's own site measures. One warm-up request opens the connection (DNS + TLS),
// then the best of 4 timed requests over that connection is the round trip.
const REGIONS = ['eu', 'na', 'us', 'sa', 'oce', 'sea'];
const SEASON10_PROBES = {
  istanbul: ['turkey', 'eu'], warsaw: ['poland', 'eu'],
  madrid: ['madrid', 'eu'], bucharest: ['bucharest', 'eu'],
  seattle: ['seattle', 'na'], newyork: ['newyork', 'na'],
  losangeles: ['losangeles', 'na'], atlanta: ['atlanta', 'na']
};
const regionOf = {};                 // slug -> region that answered
const pingCache = new Map();         // slug -> { t, ms }
async function timed(url) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 3000), t0 = performance.now();
  try { await fetch(`${url}?_=${Date.now()}${Math.random()}`, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal }); }
  catch { return null; }
  finally { clearTimeout(to); }
  return Math.round(performance.now() - t0);
}
async function pingOne(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug) return null;
  const hit = pingCache.get(slug);
  if (hit && Date.now() - hit.t < (hit.ms == null ? 600000 : 45000)) return hit.ms;
  const preset = SEASON10_PROBES[slug.replace(/\d+$/, '')];
  const host = preset?.[0] || slug;
  const preferred = regionOf[slug] || preset?.[1];
  for (const region of preferred ? [preferred] : REGIONS) {
    const url = `https://${host}.${region}.ping.faceit.com/`;
    if ((await timed(url)) == null) continue; // no such host in this region
    regionOf[slug] = region;
    let best = null;
    for (let i = 0; i < 4; i++) { const ms = await timed(url); if (ms != null && (best == null || ms < best)) best = ms; }
    if (best != null) pingCache.set(slug, { t: Date.now(), ms: best });
    return best;
  }
  pingCache.set(slug, { t: Date.now(), ms: null }); // no probe host by that name (not a server)
  return null;
}

// ---- Steam profile (for the smurf check) ----
// The public XML of a Steam profile has the account age, the "limited account" mark (never spent $5)
// and VAC — no API key needed. Hours played are not there (they need a Steam Web API key).
const steamMem = new Map();
async function steamProfile(id) {
  if (!/^7656\d{13}$/.test(id)) return null;
  const hit = steamMem.get(id);
  if (hit && Date.now() - hit.t < 24 * 3600e3) return hit.data;
  const key = 'fxSteam:' + id;
  const stored = (await chrome.storage.local.get(key))[key];
  if (stored && Date.now() - stored.t < 7 * 24 * 3600e3) { steamMem.set(id, stored); return stored.data; }
  try {
    const r = await fetch(`https://steamcommunity.com/profiles/${id}/?xml=1&l=english`, { signal: AbortSignal.timeout(5000), credentials: 'omit' });
    if (!r.ok) return null;
    const x = await r.text();
    const tag = (t) => (x.match(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([^<\\]]*)`)) || [])[1]?.trim() ?? null;
    if (!tag('steamID64')) return null;
    const data = {
      privacy: tag('privacyState'),
      memberSince: tag('memberSince'),
      limited: tag('isLimitedAccount') === '1',
      vac: tag('vacBanned') === '1',
      tradeBan: tag('tradeBanState')
    };
    const rec = { t: Date.now(), data };
    steamMem.set(id, rec);
    chrome.storage.local.set({ [key]: rec });
    return data;
  } catch { return null; }
}

// ---- FACEIT X users registry (for the badge) ----
// A tiny shared list of who uses the extension: you announce yourself (FACEIT id + nickname, at most
// once a day) and everyone downloads the list of nicknames every 30 min. Until a registry is set
// (REGISTRY_URL), the badge only shows on your own nickname.
// By IP, not c11.play2go.cloud: play2go.cloud sends HSTS with includeSubDomains, so after a visit to
// the play2go panel Chrome forces https on every *.play2go.cloud — and this port only speaks http.
// HSTS never applies to IP addresses. (If play2go moves the server to another node, update the IP.)
const REGISTRY_URL = 'http://212.80.7.211:20071/faceitx';
// never hang the popup: a registry that doesn't answer in 8 s counts as offline
const regFetch = (url, opts = {}) => fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
async function registrySync(me) {
  if (!REGISTRY_URL) return;
  // fxBadgeUsersT: when the list was last checked — a small key, so this check doesn't read the whole list
  const { fxBadgeUsersT: usersT = 0, fxBadgeHello: hello } = await chrome.storage.local.get(['fxBadgeUsersT', 'fxBadgeHello']);
  const { badge = true } = await chrome.storage.sync.get({ badge: true });
  try {
    // everyone with FACEIT X is counted (online / month / total); with the badge switch off you are just
    // left out of the shared list of nicknames ("listed": false)
    const listed = !!badge;
    if (me && (hello?.id !== me.id || hello?.nickname !== me.nickname || hello?.listed !== listed || Date.now() - hello.t > 864e5)) {
      await regFetch(`${REGISTRY_URL}/hello`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: me.id, nickname: me.nickname, listed }) });
      await chrome.storage.local.set({ fxBadgeHello: { id: me.id, nickname: me.nickname, listed, t: Date.now() } });
    }
    if (Date.now() - usersT > 10 * 60e3) await refreshUsers();
  } catch { /* registry down: keep the old list */ }
}

// badges: nickname -> { img: picture hash (approved by a moderator) | null, fx: effect id }
function cleanBadge(b) {
  if (!b || typeof b !== 'object') return null;
  const out = { img: /^[0-9a-f]{16,40}$/.test(b.img || '') ? b.img : null, fx: /^[a-z]{2,16}$/.test(b.fx || '') ? b.fx : 'sparks' };
  if (Number.isInteger(b.n) && b.n >= 0) out.n = b.n;                       // installs from the catalog
  if (typeof b.by === 'string' && /^[\w.-]{2,32}$/.test(b.by)) out.by = b.by; // catalog author
  return out;
}
const NICK_RE = /^[\w.-]{2,32}$/;
// The list is versioned: we keep the version we have and ask only for what changed since then
// (usually nothing — a few bytes). The whole list comes the first time, or when the server can't
// say what changed (it restarted, or we were away too long).
async function refreshUsers() {
  const { fxBadgeUsers: cur } = await chrome.storage.local.get('fxBadgeUsers');
  const since = Number.isInteger(cur?.ver) && Array.isArray(cur.list) ? cur.ver : 0;
  const r = await regFetch(`${REGISTRY_URL}/users${since ? `?since=${since}` : ''}`, { cache: 'no-store' });
  const data = await r.json();
  const ver = Number.isInteger(data?.ver) ? data.ver : null;
  if (Array.isArray(data?.users)) {
    const badges = {};
    for (const [nick, b] of Object.entries(data.badges || {})) { const c = NICK_RE.test(nick) && cleanBadge(b); if (c) badges[nick] = c; }
    await chrome.storage.local.set({ fxBadgeUsers: { t: Date.now(), ver, list: data.users.filter((n) => typeof n === 'string').slice(0, 200000), badges }, fxBadgeUsersT: Date.now() });
  } else if (since && ver != null && ver >= since && data.add && typeof data.add === 'object') {
    // nothing changed (the usual answer): only the check time is written — rewriting the whole list here
    // sent all of it to every open faceit.com tab, and each rebuilt its set of nicknames
    if (ver === since && !Object.keys(data.add).length && !(Array.isArray(data.del) && data.del.length)) {
      await chrome.storage.local.set({ fxBadgeUsersT: Date.now() });
      return;
    }
    const list = new Set(cur.list), badges = { ...(cur.badges || {}) };
    for (const n of Array.isArray(data.del) ? data.del : []) { list.delete(n); delete badges[n]; }
    for (const [n, b] of Object.entries(data.add)) {
      if (!NICK_RE.test(n)) continue;
      list.add(n);
      const c = cleanBadge(b);
      if (c) badges[n] = c; else delete badges[n];
    }
    await chrome.storage.local.set({ fxBadgeUsers: { t: Date.now(), ver, list: [...list], badges }, fxBadgeUsersT: Date.now() });
  }
}

// custom badge pictures: http on the registry, so the page gets them from here as data: URLs
const imgLoads = new Map();
// temp: catalog previews — kept in memory only, so storage doesn't fill up with pictures nobody wears
function badgeImg(h, temp = false) {
  if (!/^[0-9a-f]{16,40}$/.test(h || '')) return Promise.resolve(null);
  if (!imgLoads.has(h)) {
    imgLoads.set(h, (async () => {
      const key = 'fxBImg:' + h;
      const hit = (await chrome.storage.local.get(key))[key];
      if (hit) return hit;
      const r = await regFetch(`${REGISTRY_URL}/img/${h}.png`);
      if (!r.ok || !/image\/png/.test(r.headers.get('content-type') || '')) return null;
      const buf = await r.arrayBuffer();
      if (buf.byteLength > 64 * 1024) return null;
      const url = 'data:image/png;base64,' + toB64(buf);
      if (!temp) await chrome.storage.local.set({ [key]: url });
      return url;
    })().catch(() => null).then((url) => { if (!url) imgLoads.delete(h); return url; }));
  }
  return imgLoads.get(h);
}

// ---- your FACEIT account ----
// 1. "Войти через FACEIT" — FACEIT Connect (OAuth): FACEIT's own sign-in window, you allow FACEIT X,
//    FACEIT hands back a token; our server checks it with FACEIT (userinfo) and answers who you are.
//    Needs the FACEIT app's client id (developers.faceit.com → FACEIT Connect); empty — this way is off.
// 2. Without it (or until you sign in): your own faceit.com session — asked directly, or, where the
//    browser doesn't send faceit.com's cookies from here (Firefox), through an open faceit.com tab.
const FACEIT_CLIENT_ID = '8982151d-0bed-458d-82de-171227589186'; // FACEIT Connect client (Authorization Code with PKCE)
const saveAccount = async (u, via) => {
  if (!u?.id || !u?.nickname) return null;
  const acc = { id: String(u.id), nickname: String(u.nickname), avatar: typeof u.avatar === 'string' && /^https:\/\//.test(u.avatar) ? u.avatar : '', via, t: Date.now() };
  await chrome.storage.local.set({ fxAccount: acc });
  await chrome.storage.local.remove('fxLoggedOut');
  registrySync(acc);
  return acc;
};

// the sign-in itself runs in its own small extension window (src/popup/login.html): the popup closes as
// soon as FACEIT's window takes focus and this background may sleep meanwhile — that page stays alive
async function openLogin() {
  if (!FACEIT_CLIENT_ID) return { error: 'nooauth' };
  const url = chrome.runtime.getURL(`src/popup/login.html?client=${encodeURIComponent(FACEIT_CLIENT_ID)}`);
  try { await chrome.windows.create({ url, type: 'popup', width: 420, height: 360 }); }
  catch { await chrome.tabs.create({ url }); }
  return { opened: 'login' };
}
// the code from FACEIT → our server swaps it for a token and asks FACEIT whose it is (a made-up id
// can't sign in as someone else); the token itself is not kept anywhere
async function exchangeLogin({ code, token, verifier, redirect }) {
  try {
    const r = await regFetch(`${REGISTRY_URL}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(token ? { token } : { code, verifier, redirect, client_id: FACEIT_CLIENT_ID }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.id) return { error: d.error || `HTTP ${r.status}` };
    // the server's signed proof of this account (comments need it); replaced at every sign-in
    if (typeof d.session === 'string' && d.session.length < 200) await chrome.storage.local.set({ fxSession: d.session });
    return { account: await saveAccount(d, 'faceit') };
  } catch { return { error: 'Сервер FACEIT X не отвечает' }; }
}
async function faceitAccount() {
  // straight from here: works where the browser sends faceit.com's cookies with it (Chrome)
  try {
    const r = await fetch('https://www.faceit.com/api/users/v1/sessions/me', { credentials: 'include', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const d = await r.json();
      const u = d?.payload ?? d;
      if (u?.id && u?.nickname) return saveAccount(u, 'session');
    }
  } catch { /* try a tab */ }
  // through an open faceit.com tab: the page's own session for sure (Firefox)
  const tabs = await chrome.tabs.query({ url: 'https://www.faceit.com/*' }).catch(() => []);
  for (const t of tabs) {
    const u = await chrome.tabs.sendMessage(t.id, { type: 'fx:me' }).catch(() => null);
    if (u?.id) return saveAccount(u, 'session');
  }
  return null;
}
async function account(fresh) {
  const { fxAccount: a, fxBadgeHello: h, fxLoggedOut: out } = await chrome.storage.local.get(['fxAccount', 'fxBadgeHello', 'fxLoggedOut']);
  if (out) return null;                                  // you pressed "Выйти": stay signed out
  if (a?.id && (a.via === 'faceit' || (!fresh && Date.now() - a.t < 6 * 3600e3))) return a;
  return (await faceitAccount()) || (a?.id ? a : h?.id ? { id: h.id, nickname: h.nickname, avatar: '' } : null);
}

// your own badge: submit (picture -> moderation; effect alone applies right away) and status
async function myAccount() {
  const a = await account(false);
  return a ? { id: a.id, nickname: a.nickname } : null;
}
// the session the server signed at "Войти через FACEIT" goes with every call that changes your badge or wallpapers:
// an id + nickname are public and prove nothing. Only this account's own (its id is the session's first part);
// 401 — it ran out or is from another account: dropped, and the popup asks to sign in again
async function sessionFor(me) {
  const { fxSession: s } = await chrome.storage.local.get('fxSession');
  return typeof s === 'string' && s.split('.')[0] === me.id ? s : '';
}
async function signedOut(r) {
  if (r.status !== 401) return false;
  await chrome.storage.local.remove('fxSession');
  return true;
}
async function badgeCall(path, body) {
  const me = await myAccount();
  if (!me) return { error: 'noaccount' };
  try {
    const session = body ? await sessionFor(me) : '';
    const r = body
      ? await regFetch(`${REGISTRY_URL}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, id: me.id, nickname: me.nickname, ...(session ? { session } : {}) }) })
      : await regFetch(`${REGISTRY_URL}/${path}/${me.id}`, { cache: 'no-store' });
    if (await signedOut(r)) return { error: 'noaccount', me };
    const data = await r.json().catch(() => ({}));
    if (body && r.ok) { await chrome.storage.local.remove(['fxBadgeUsers', 'fxBadgeUsersT']); refreshUsers().catch(() => {}); }
    if (!r.ok && !data.error) data.error = `HTTP ${r.status}`;
    return { ...data, me };
  } catch { return { error: 'offline', me }; }
}

let lastOnline = 0;

// country flags for nicknames: Windows has no flag emoji, so a small picture (flagcdn.com), handed to
// the page as a data: URL (FACEIT's page may not load outside pictures) and kept in storage
const flagLoads = new Map();
function countryFlag(cc) {
  cc = cc.toLowerCase();
  if (!/^[a-z]{2}$/.test(cc)) return Promise.resolve(null);
  if (!flagLoads.has(cc)) {
    flagLoads.set(cc, (async () => {
      const key = 'fxFlag:' + cc;
      const hit = (await chrome.storage.local.get(key))[key];
      if (hit) return hit;
      const r = await fetch(`https://flagcdn.com/w40/${cc}.png`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) return null;
      const url = 'data:image/png;base64,' + toB64(await r.arrayBuffer());
      await chrome.storage.local.set({ [key]: url });
      return url;
    })().catch(() => null).then((url) => { if (!url) flagLoads.delete(cc); return url; }));
  }
  return flagLoads.get(cc);
}

// player's role (AWP / entry / support / lurker / rifler), worked out by our server from the official
// FACEIT Data API; kept in memory for 6 h
const roleMem = new Map();
async function playerRole(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const hit = roleMem.get(id);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.data;
  try {
    const d = await (await regFetch(`${REGISTRY_URL}/role/${id}?v=2`, { cache: 'no-store' })).json();
    const data = d?.role && typeof d.label === 'string'
      ? { role: String(d.role), label: d.label, why: (Array.isArray(d.why) ? d.why : []).map(String).slice(0, 4), n: d.n | 0 } : null;
    roleMem.set(id, { t: data ? Date.now() : Date.now() - 6 * 3600e3 + 600e3, data });
    return data;
  } catch { return null; }
}

// ---- wallpapers (popup "Каталог" → "Обои"; shown on faceit.com by content/wallpaper.js) ----
// The files live in the extension's IndexedDB (lib/wpdb.js). The registry is plain http, so the catalog,
// its previews and its files come through here; a file taken from the catalog goes straight into the DB.
const WP_EXT = { image: ['jpg'], gif: ['gif'], video: ['mp4', 'webm'] };
const WP_HASH = /^[0-9a-f]{20}$/;
const wpThumbs = new Map();                 // hash -> data: URL (catalog previews, in memory only)
function wpThumb(h) {
  if (!WP_HASH.test(h || '')) return Promise.resolve(null);
  if (!wpThumbs.has(h)) {
    wpThumbs.set(h, regFetch(`${REGISTRY_URL}/wall/${h}_t.jpg`)
      .then(async (r) => (r.ok && /image\/jpeg/.test(r.headers.get('content-type') || '') ? 'data:image/jpeg;base64,' + toB64(await r.arrayBuffer()) : null))
      .catch(() => null).then((url) => { if (!url) wpThumbs.delete(h); return url; }));
  }
  return wpThumbs.get(h);
}
async function wpGallery(sort, kind) {
  try {
    const r = await regFetch(`${REGISTRY_URL}/walls?sort=${sort === 'new' ? 'new' : 'top'}&kind=${['image', 'video'].includes(kind) ? kind : 'all'}`, { cache: 'no-store' });
    const d = await r.json();
    return { items: (d.items || []).filter((x) => WP_HASH.test(x.h) && WP_EXT[x.kind]?.includes(x.ext)) };
  } catch { return { error: 'offline' }; }
}// signed in as you (the server checks the id against the nickname): install counts, deleting your own
async function wpCall(path, body) {
  const me = await myAccount();
  if (!me) return { error: 'noaccount' };
  try {
    const session = body ? await sessionFor(me) : '';
    const r = body
      ? await regFetch(`${REGISTRY_URL}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, id: me.id, nickname: me.nickname, ...(session ? { session } : {}) }) })
      : await regFetch(`${REGISTRY_URL}/${path}/${me.id}`, { cache: 'no-store' });
    if (await signedOut(r)) return { error: 'noaccount' };
    const d = await r.json().catch(() => ({}));
    return r.ok ? d : { error: d.error || `HTTP ${r.status}` };
  } catch { return { error: 'offline' }; }
}
// a catalog wallpaper → the DB, then it's the one on; an install is counted for its author
async function wpUse({ h, kind, ext, w, hh, name, thumb }) {
  if (!WP_HASH.test(h || '') || !WP_EXT[kind]?.includes(ext)) return { error: 'bad' };
  try {
    const r = await fetch(`${REGISTRY_URL}/wall/${h}.${ext}`, { signal: AbortSignal.timeout(120000) });
    if (r.status === 404) return { error: 'Этих обоев уже нет в каталоге' };
    if (!r.ok) return { error: `HTTP ${r.status}` };
    const blob = await r.blob();
    if (blob.size > 9 * 1048576) return { error: 'Файл слишком большой' };
    const key = 'c:' + h;
    await FXWpDb.put(key, blob);
    const { fxWallpaper: cur } = await chrome.storage.local.get('fxWallpaper');
    const meta = { on: true, key, kind, w: w | 0, h: hh | 0, bytes: blob.size, name: String(name || 'Из каталога').slice(0, 60), ver: Date.now(), from: 'cat', hash: h };
    const pic = typeof thumb === 'string' && thumb.startsWith('data:image/') ? thumb : (await wpThumb(h)) || '';
    await chrome.storage.local.set({ fxWallpaper: meta, fxWpThumb: pic });
    // the catalog file that was on before is not needed any more (your own upload stays)
    if (cur?.key && cur.key !== key && String(cur.key).startsWith('c:')) FXWpDb.del(cur.key).catch(() => {});
    wpCall('wallact', { use: h }).catch(() => {});
    return { ok: true };
  } catch { return { error: 'offline' }; }
}
// your own wallpaper → the catalog (the popup has put the file ready for it under "share")
async function wpShare(msg) {
  const me = await myAccount();
  if (!me) return { error: 'noaccount' };
  const blob = await FXWpDb.get('share').catch(() => null);
  if (!blob) return { error: 'Файл не найден' };
  const kind = WP_EXT[msg.kind] ? msg.kind : 'image', ext = WP_EXT[kind].includes(msg.ext) ? msg.ext : WP_EXT[kind][0];
  const thumb = typeof msg.thumb === 'string' && msg.thumb.startsWith('data:image/jpeg;base64,') ? await (await fetch(msg.thumb)).blob() : null;
  if (!thumb) return { error: 'Нет превью' };
  const f = new FormData();
  for (const [k, v] of Object.entries({ id: me.id, nickname: me.nickname, kind, ext, w: msg.w | 0, h: msg.h | 0, dur: msg.dur | 0 })) f.append(k, String(v));
  const session = await sessionFor(me);
  if (session) f.append('session', session);
  f.append('thumb', thumb, 'thumb.jpg');
  f.append('media', blob, `wallpaper.${ext}`);
  try {
    const r = await fetch(`${REGISTRY_URL}/wall`, { method: 'POST', body: f, signal: AbortSignal.timeout(180000) });
    if (await signedOut(r)) return { error: 'noaccount' };
    const d = await r.json().catch(() => ({}));
    return r.ok ? d : { error: d.error || `HTTP ${r.status}` };
  } catch { return { error: 'offline' }; }
}

// after a reload or an update the open faceit.com tabs get the new scripts at once (no F5). The old copy
// there notices it is orphaned within 2 s and clears itself away (lib/idle.js): only then the new one goes in
async function reinject() {
  if (!chrome.scripting?.executeScript) return;
  await new Promise((r) => setTimeout(r, 2500));
  const groups = chrome.runtime.getManifest().content_scripts || [];
  const tabs = await chrome.tabs.query({ url: 'https://www.faceit.com/*' }).catch(() => []);
  for (const tab of tabs) {
    if (tab.discarded || tab.status !== 'complete') continue; // its own load brings the scripts
    for (const g of groups) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: g.js, world: g.world === 'MAIN' ? 'MAIN' : 'ISOLATED', injectImmediately: true });
      } catch { break; }
    }
  }
}

// after an install / update the old list may come from another server address: fetch it fresh
chrome.runtime.onInstalled.addListener(() => {
  reinject().catch(() => {});
  refreshUsers().catch(() => {});
  chrome.storage.local.remove(['fxDebugWs', 'fxDebugAccept', 'fxLabGeoMiss']).catch(() => {}); // fxLabGeoMiss: the dropped ping signal
  // the forecast is fixed in the extension now (lib/analytics.js, «Точная»): the served model, the collector's
  // state and the popup's training block are gone
  chrome.storage.local.remove(['fxModel', 'fxModelPick', 'fxTrain', 'fxTrainTab', 'fxTrainAlways', 'fxTrainDone', 'fxTrainSkip', 'fxTrainVer', 'fxRoomBusy']).catch(() => {});
  chrome.storage.sync.remove('matchPreview').catch(() => {}); // the accept-dialog hint, removed
});

// comments about players: counts for the ten players of a room asked together (kept 2 min), the list, and
// writing — with the session the server signed at "Войти через FACEIT" (fxSession)
const noteSeen = new Map(), noteWait = new Map();
let noteTimer = 0;
function noteCount(id) {
  const hit = noteSeen.get(id);
  if (hit && Date.now() - hit.t < 120e3) return Promise.resolve(hit.v);
  if (noteWait.has(id)) return noteWait.get(id).p;
  let done;
  const p = new Promise((r) => { done = r; });
  noteWait.set(id, { p, done });
  clearTimeout(noteTimer);
  noteTimer = setTimeout(noteFlush, 150);
  return p;
}
async function noteFlush() {
  const batch = [...noteWait.entries()].slice(0, 20);
  for (const [id] of batch) noteWait.delete(id);
  if (noteWait.size) noteTimer = setTimeout(noteFlush, 150);
  let got = null;
  try { const r = await regFetch(`${REGISTRY_URL}/notes?ids=${batch.map(([id]) => id).join(',')}`); got = r.ok ? await r.json() : null; } catch { got = null; }
  for (const [id, w] of batch) {
    const v = got ? Math.max(0, Math.min(99, got[id] | 0)) : 0;
    if (got) noteSeen.set(id, { t: Date.now(), v });
    if (noteSeen.size > 3000) noteSeen.delete(noteSeen.keys().next().value);
    w.done(v);
  }
}
const noteStr = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
async function noteCall(type, msg) {
  if (!REGISTRY_URL) return { error: 'noserver' };
  const id = String(msg.id || msg.target || '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: 'bad id' };
  try {
    if (type === 'notes:list') {
      const r = await regFetch(`${REGISTRY_URL}/notes?id=${id}`);
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.list)) return { error: `HTTP ${r.status}` };
      return { list: d.list.slice(0, 50).map((n) => ({ a: noteStr(n.a, 36), an: noteStr(n.an, 32), t: n.t | 0, rel: n.rel === 'with' || n.rel === 'vs' ? n.rel : '', x: noteStr(n.x, 200) })) };
    }
    const { fxSession: session } = await chrome.storage.local.get('fxSession');
    if (!session) return { error: 'sign in' };
    const body = type === 'notes:add'
      ? { session, target: id, match: String(msg.match || ''), text: noteStr(msg.text, 200), tnick: noteStr(msg.tnick, 32) }
      : { session, target: id, act: msg.act === 'report' ? 'report' : 'del', author: String(msg.author || '').toLowerCase() };
    const r = await regFetch(`${REGISTRY_URL}/notes/${type === 'notes:add' ? 'add' : 'act'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) await chrome.storage.local.remove('fxSession');   // expired or from an older key: sign in again
    noteSeen.delete(id);
    return r.ok ? { ok: true } : { error: String(d.error || `HTTP ${r.status}`) };
  } catch { return { error: 'Сервер FACEIT X не отвечает' }; }
}
// the owner's tab in the popup: who runs the extension, and the comments to moderate; the server lets it
// through for the owner's own FACEIT sign-in (the signed session), so no key is typed anywhere
async function adminCall(msg) {
  if (!REGISTRY_URL) return { error: 'noserver' };
  const { fxSession: session } = await chrome.storage.local.get('fxSession');
  if (!session) return { error: 'sign in' };
  try {
    const r = msg.type === 'admin:notedo'
      ? await regFetch(`${REGISTRY_URL}/admin/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, target: String(msg.target || ''), author: String(msg.author || ''), act: msg.act === 'ok' ? 'ok' : 'del' }) })
      : await regFetch(`${REGISTRY_URL}/admin/${msg.type === 'admin:users' ? 'users' : 'notes'}`, { headers: { 'X-FX-Session': session } });
    const d = await r.json().catch(() => null);
    return r.ok && d ? d : { error: r.status === 403 ? 'not owner' : `HTTP ${r.status}` };
  } catch { return { error: 'Сервер FACEIT X не отвечает' }; }
}
// pro players (the server's weekly list from Liquipedia): the ten players of a room are asked together, kept 6 h
const proSeen = new Map(), proWait = new Map();
let proTimer = 0;
const proStr = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
function proOf(id) {
  const hit = proSeen.get(id);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return Promise.resolve(hit.v);
  if (proWait.has(id)) return proWait.get(id).p;
  let done;
  const p = new Promise((r) => { done = r; });
  proWait.set(id, { p, done });
  clearTimeout(proTimer);
  proTimer = setTimeout(proFlush, 150);
  return p;
}
async function proFlush() {
  const batch = [...proWait.entries()].slice(0, 20);
  for (const [id] of batch) proWait.delete(id);
  if (proWait.size) proTimer = setTimeout(proFlush, 150);
  let got = null;
  try { const r = await regFetch(`${REGISTRY_URL}/pros?ids=${batch.map(([id]) => id).join(',')}`); got = r.ok ? await r.json() : null; } catch { got = null; }
  for (const [id, w] of batch) {
    const x = got && got[id] && typeof got[id] === 'object' ? got[id] : null;
    const v = x ? { n: proStr(x.n, 40), name: proStr(x.name, 80), c: proStr(x.c, 40), t: proStr(x.t, 60), r: proStr(x.r, 80), s: proStr(x.s, 20),
      b: Number.isInteger(x.b) && x.b > 1950 && x.b < 2020 ? x.b : null, p: proStr(x.p, 120) } : null;
    if (got) proSeen.set(id, { t: Date.now(), v });
    if (proSeen.size > 3000) proSeen.delete(proSeen.keys().next().value);
    w.done(v);
  }
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'replay:open') {
    if (_sender.tab && _sender.url?.startsWith('https://www.faceit.com/') &&
        typeof msg.id === 'string' && /^1-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(msg.id)) {
      chrome.tabs.create({url:chrome.runtime.getURL('src/replay/viewer.html?match=' + msg.id)});
    }
    return;
  }
  if (msg?.type === 'badge:hello') {
    const me = { id: String(msg.id || ''), nickname: String(msg.nickname || '') };
    registrySync(me);
    // the open faceit.com tab knows who you are: remember it for the popup too
    // (not after "Выйти", and never over a FACEIT sign-in of the same account)
    chrome.storage.local.get(['fxAccount', 'fxLoggedOut']).then(({ fxAccount: a, fxLoggedOut: out }) => {
      if (out || (a?.via === 'faceit' && a.id === me.id)) return;
      if (me.id && (a?.id !== me.id || a?.nickname !== me.nickname || Date.now() - a.t > 3600e3))
        chrome.storage.local.set({ fxAccount: { ...me, avatar: a?.id === me.id ? a.avatar || '' : '', via: 'session', t: Date.now() } });
    });
    sendResponse({ ok: true });
  } else if (msg?.type === 'badge:img') {
    badgeImg(String(msg.h || ''), !!msg.temp).then((url) => sendResponse({ url }));
    return true;
  } else if (msg?.type === 'badge:submit') {
    const body = { img: msg.img ?? null, fx: String(msg.fx || 'sparks'), keep: !!msg.keep };
    if (typeof msg.share === 'boolean') body.share = msg.share;
    badgeCall('badge', body).then(sendResponse);
    return true;
  } else if (msg?.type === 'badge:use') {
    badgeCall('badge', { use: String(msg.h || ''), fx: String(msg.fx || 'sparks'), keep: true }).then(sendResponse);
    return true;
  } else if (msg?.type === 'badge:drop') {
    badgeCall('badge', { drop: String(msg.h || '') }).then(sendResponse);
    return true;
  } else if (msg?.type === 'wp:gallery') {
    wpGallery(msg.sort, msg.kind).then(sendResponse);
    return true;
  } else if (msg?.type === 'wp:thumb') {
    wpThumb(String(msg.h || '')).then((url) => sendResponse({ url }));
    return true;
  } else if (msg?.type === 'wp:use') {
    wpUse(msg).then(sendResponse);
    return true;
  } else if (msg?.type === 'wp:share') {
    wpShare(msg).then(sendResponse);
    return true;
  } else if (msg?.type === 'wp:drop') {
    wpCall('wallact', { drop: String(msg.h || '') }).then(sendResponse);
    return true;
  } else if (msg?.type === 'wp:status') {
    wpCall('wallstatus').then(sendResponse);
    return true;
  } else if (msg?.type === 'gallery') {    regFetch(`${REGISTRY_URL}/gallery?sort=${msg.sort === 'new' ? 'new' : 'top'}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => sendResponse({ items: (d.items || []).filter((x) => /^[0-9a-f]{16,40}$/.test(x.h)) }))
      .catch(() => sendResponse({ error: 'offline' }));
    return true;
  } else if (msg?.type === 'online') {
    // one ping per ~4 min no matter how many FACEIT tabs are open
    if (Date.now() - lastOnline > 4 * 60e3) {
      lastOnline = Date.now();
      // registered first (the server counts only known ids), then "I'm here"
      myAccount().then((me) => me && registrySync(me).then(() => regFetch(`${REGISTRY_URL}/online`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: me.id }) })).catch(() => {}));
    }
    sendResponse({ ok: true });
  } else if (msg?.type === 'collect:life') {
    // a player's lifetime stats (maps included) from the server's Data API key — not from this account's
    // FACEIT limit; null when the server can't, and the room asks FACEIT itself
    const id = String(msg.id || '');
    if (!REGISTRY_URL || !/^[0-9a-f-]{36}$/.test(id)) { sendResponse({ data: null }); return; }
    regFetch(`${REGISTRY_URL}/collect/life?id=${id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((data) => sendResponse({ data: data && typeof data === 'object' ? data : null }));
    return true;
  } else if (msg?.type === 'notes:count') {
    const id = String(msg.id || '').toLowerCase();
    if (!REGISTRY_URL || !/^[0-9a-f-]{36}$/.test(id)) { sendResponse({ data: 0 }); return; }
    noteCount(id).then((data) => sendResponse({ data }));
    return true;
  } else if (msg?.type === 'notes:list' || msg?.type === 'notes:add' || msg?.type === 'notes:act') {
    noteCall(msg.type, msg).then(sendResponse);
    return true;
  } else if (msg?.type === 'admin:users' || msg?.type === 'admin:notes' || msg?.type === 'admin:notedo') {
    adminCall(msg).then(sendResponse);
    return true;
  } else if (msg?.type === 'pros:get') {
    // is this player a pro? (the server's weekly list from Liquipedia) — asked per player, sent ten at a time
    const id = String(msg.id || '').toLowerCase();
    if (!REGISTRY_URL || !/^[0-9a-f-]{36}$/.test(id)) { sendResponse({ data: null }); return; }
    proOf(id).then((data) => sendResponse({ data }));
    return true;
  } else if (msg?.type === 'collect:player') {
    // a match room's backup when FACEIT holds this account back: the player's last matches and lifetime
    // stats from the server's Data API key; null — the room shows what it has
    const id = String(msg.id || ''), n = Math.max(5, Math.min(100, msg.n | 0 || 30));
    if (!REGISTRY_URL || !/^[0-9a-f-]{36}$/.test(id)) { sendResponse({ data: null }); return; }
    regFetch(`${REGISTRY_URL}/collect/player?id=${id}&n=${n}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((data) => sendResponse({ data: data && Array.isArray(data.items) ? data : null }));
    return true;
  } else if (msg?.type === 'lobby:get') {
    // lobby ELO for a page of the match history (lobbyelo.js): the server answers for up to 40 matches
    const ids = (Array.isArray(msg.ids) ? msg.ids : []).filter((x) => /^1-[0-9a-f-]{36}$/.test(String(x))).slice(0, 40);
    if (!ids.length || !REGISTRY_URL) { sendResponse({ data: {} }); return; }
    regFetch(`${REGISTRY_URL}/lobby?ids=${ids.join(',')}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
      .then((data) => sendResponse({ data: data && typeof data === 'object' ? data : {} }));
    return true;
  } else if (msg?.type === 'stats') {
    regFetch(`${REGISTRY_URL}/stats`, { cache: 'no-store' }).then((r) => r.json())
      .then((d) => sendResponse({ online: d.online | 0, month: d.month | 0, total: d.total | 0 }))
      .catch(() => sendResponse({ error: 'offline' }));
    return true;
  } else if (msg?.type === 'flag') {
    countryFlag(String(msg.cc || '')).then((url) => sendResponse({ url }));
    return true;
  } else if (msg?.type === 'role') {
    playerRole(String(msg.id || '')).then((role) => sendResponse({ role }));
    return true;
  } else if (msg?.type === 'steam') {
    steamProfile(String(msg.id || '')).then((steam) => sendResponse({ steam }));
    return true;
  } else if (msg?.type === 'account') {
    account(!!msg.fresh).then((acc) => sendResponse({ account: acc }));
    return true;
  } else if (msg?.type === 'account:login') {
    // FACEIT's own sign-in when the app is set up; otherwise open faceit.com (its tab tells us who you are)
    (async () => {
      await chrome.storage.local.remove('fxLoggedOut');
      if (FACEIT_CLIENT_ID) return openLogin();

      const acc = await faceitAccount();
      if (acc) return { account: acc };
      chrome.tabs.create({ url: 'https://www.faceit.com/ru' });
      return { opened: true };
    })().then(sendResponse);
    return true;
  } else if (msg?.type === 'auth:exchange') {
    exchangeLogin(msg).then(sendResponse);
    return true;
  } else if (msg?.type === 'account:logout') {
    chrome.storage.local.remove(['fxAccount', 'fxSession']).then(() => chrome.storage.local.set({ fxLoggedOut: true })).then(() => sendResponse({ ok: true }));
    return true;
  } else if (msg?.type === 'badge:status') {
    badgeCall('status').then(async (s) => {
      sendResponse(s);
      // the moderator may have approved / revoked since the last list download: if what the server says
      // about my badge differs from the shared list, refresh the list now (not in up to 30 min)
      if (s?.error || !s?.me?.nickname) return;
      const { fxBadgeUsers: cur } = await chrome.storage.local.get('fxBadgeUsers');
      const mine = cur?.badges?.[s.me.nickname] || { img: null, fx: 'sparks' };
      if ((mine.img || null) !== (s.img || null) || (mine.fx || 'sparks') !== (s.fx || 'sparks')) refreshUsers().catch(() => {});
    });
    return true;
  } else if (msg?.type === 'ping') {
    const names = [...new Set((msg.names || []).map(String))].slice(0, 30);
    Promise.all(names.map(async (n) => [n, await pingOne(n)])).then((r) => sendResponse({ pings: Object.fromEntries(r) }));
    return true;
  } else if (msg?.type === 'openOptions') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
  } else if (msg?.type === 'fonts') {
    Promise.all([matrixFace(), loadFonts()]).then(([local, remote]) => sendResponse({ fonts: [...local, ...remote] }));
    return true;
  } else if (msg?.type === 'notify') {
    chrome.notifications.create({
      type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: String(msg.title || 'FACEIT X'), message: String(msg.message || ''), priority: 2
    }, () => void chrome.runtime.lastError);
    sendResponse({ ok: true });
  }
  return false;
});
