// FACEIT X — your ping to each FACEIT server location, shown on the server tiles (matchmaking
// preferences) and on the server in the match room.
// Two sources: FACEIT's own measurement, read by nethook.js from the request FACEIT sends (preferred),
// and our own — the service worker times requests to the location's probe host
// ({location}.eu.ping.faceit.com, the one FACEIT uses), so it works on any page, right away.
(() => {
  'use strict';
  if (window.__faceitXPings) return;
  window.__faceitXPings = true;

  const KEY = 'fxPings', MAX_AGE = 6 * 3600e3, REMEASURE = 60e3;
  const ID_FIELDS = ['name', 'location', 'locationName', 'location_name', 'label', 'region', 'id', 'location_guid', 'locationGuid', 'server', 'city', 'serverLocation', 'server_location'];
  const MS_FIELDS = ['ping', 'latency', 'rtt', 'rtt_ms', 'latencyMs', 'latency_ms', 'pingMs', 'ping_ms', 'averagePing', 'average_ping', 'ms'];
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-zа-яё0-9]/g, '');

  const aliases = {
    москва: 'moscow', варшава: 'warsaw', бухарест: 'bucharest', мадрид: 'madrid', стамбул: 'istanbul',
    сиэтл: 'seattle', ньюйорк: 'newyork', лосанджелес: 'losangeles', атланта: 'atlanta'
  };
  const keyOf = (name) => {
    const key = norm(name);
    const city = key.replace(/\d+$/, '');
    return (aliases[city] || city) + key.slice(city.length);
  };

  let enabled = true;
  let faceit = {}, faceitAt = 0;      // FACEIT's numbers: normalized location -> ms
  const own = {};                     // ours: normalized location -> { ms, t }
  const asked = {};                   // normalized location -> last time we asked the worker

  // ---------- FACEIT's own measurement (request bodies from nethook.js) ----------
  function collect(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) { for (const x of node) collect(x, out, depth + 1); return; }
    let ms = null;
    for (const f of MS_FIELDS) { const v = Number(node[f]); if (ms == null && Number.isFinite(v) && v > 0 && v < 1000) ms = v; }
    if (ms != null) {
      const ids = ID_FIELDS.map((f) => node[f]).filter((v) => typeof v === 'string' && v.trim() && v.length < 60);
      for (const id of new Set(ids.map(keyOf))) if (id) (out[id] = out[id] || []).push(ms);
    }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') collect(v, out, depth + 1);
      // { "Moscow": 23, "Germany": 61 } — a plain location -> ms map
      else if (typeof v === 'number' && v > 0 && v < 1000 && !MS_FIELDS.includes(k) && /[a-z]/i.test(k) && !/(id|count|size|time|at|version|score|loss|jitter|percent|quality)$/i.test(k)) {
        (out[keyOf(k)] = out[keyOf(k)] || []).push(v);
      }
    }
  }
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[(s.length - 1) >> 1]; };

  document.addEventListener('fx:pings', (e) => {
    let body;
    try { const d = typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail; body = JSON.parse(d?.body || ''); } catch { return; }
    const out = {};
    collect(body, out);
    const fresh = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(median(v))]));
    if (!Object.keys(fresh).length) return;
    faceit = { ...faceit, ...fresh }; faceitAt = Date.now();
    try { chrome.storage.local.set({ [KEY]: { at: faceitAt, v: faceit } }); } catch { /* extension reloaded */ }
    schedule();
  });

  function fromFaceit(n) {
    if (Date.now() - faceitAt > MAX_AGE) return null;
    if (faceit[n] != null) return faceit[n];
    const city = n.replace(/\d+$/, '');
    // Treat a location group as a fallback for its numbered server, never another numbered server.
    if (city !== n && faceit[city] != null) return faceit[city];
    return null;
  }

  // ---------- our own measurement ----------
  let measuring = false;
  function measure(names) {
    if (measuring || !names.length) return;
    measuring = true;
    for (const n of names) asked[norm(n)] = Date.now();
    try {
      chrome.runtime.sendMessage({ type: 'ping', names }, (r) => {
        measuring = false;
        if (chrome.runtime.lastError || !r?.pings) return;
        for (const [n, ms] of Object.entries(r.pings)) if (ms != null) own[norm(n)] = { ms, t: Date.now() };
        schedule();
      });
    } catch { measuring = false; /* extension reloaded */ }
  }

  // ---------- find the server tiles ----------
  // A server is a flag picture plus its name and nothing else: the matchmaking tiles (name also in
  // aria-label, since long ones are cut with "…") and the "Сервер" box in the match room.
  // FACEIT draws flags as <div src=".../images/flags/v1/ru.jpg">, not always an <img>
  const FLAG = '[src*="/flags/" i], img[src*="flag" i], [style*="/flags/"]';
  const OURS = '[data-fx-ping], [data-fx-board], [data-fx-toast], #faceit-x-root';
  const textOf = (el) => el.textContent.replace(/\d+\s*(?:ms|мс)/gi, '').replace(/\s+/g, ' ').trim();
  function tiles() {
    const out = new Map();
    // Server tray and legacy picker. Keep numeric connection scores out of the location name.
    const lists = '[class*="ServerList"], [class*="ServerLocationList"], [data-testid*="server-location-list" i], [data-testid*="server-tray" i]';
    const rows = '[data-location-name], [data-server-name], [data-testid*="server-location-row" i], [role="button"][aria-label], button[aria-label]';
    for (const el of document.querySelectorAll(lists)) {
      for (const row of el.querySelectorAll(rows)) {
        const name = row.dataset.locationName || row.dataset.serverName ||
          row.querySelector('[data-testid*="location-name" i], [class*="LocationName"]')?.textContent ||
          row.getAttribute('aria-label');
        const label = name?.trim();
        if (label && label.length <= 32 && !row.closest(OURS)) out.set(row, label);
      }
    }
    // 3) match room: the "Сервер" box is the match preference that has a country flag (the map one has a map picture)
    for (const el of document.querySelectorAll('[data-testid="matchPreference"]')) {
      if (out.has(el) || !el.querySelector(FLAG)) continue;
      const t = textOf(el);
      if (t && t.length <= 28) out.set(el, t);
    }
    // 4) fallback for other layouts: a flag picture next to just a name
    for (const img of document.querySelectorAll(FLAG)) {
      if ([...out.keys()].some((k) => k.contains(img))) continue;
      if (img.closest(OURS) || img.closest('textarea, [contenteditable="true"]')) continue;
      for (let p = img.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
        const t = textOf(p);
        if (!t) continue;
        // the first ancestor with text: it must be just a location name (not a player row, chat message…)
        // full name from the tile's aria-label when the visible one is cut with "…"
        const lab = p.closest('[aria-label]');
        const name = lab && textOf(lab) === t ? lab.getAttribute('aria-label') : t;
        if (t.length <= 28 && !/\d{2,}/.test(t) && p.querySelectorAll(FLAG).length === 1 && p.offsetWidth >= 60 && p.offsetHeight <= 160) out.set(p, name.trim());
        break;
      }
    }
    return out;
  }

  const color = (ms) => (ms <= 40 ? '#A3FF3C' : ms <= 80 ? '#F3CB72' : '#FF6B6B');
  function badge(tile, ms, src) {
    let b = [...tile.children].find((c) => c.dataset?.fxPing != null);
    const row = tile.offsetWidth > tile.offsetHeight * 2.2; // the room's "Сервер" row vs. a square tile
    if (!b) {
      if (getComputedStyle(tile).position === 'static') tile.style.position = 'relative';
      b = document.createElement('span');
      b.dataset.fxPing = '';
      tile.appendChild(b);
    }
    // the same glass chip as the win rate on the map tiles (maplobby.js)
    const css = `all:initial;position:absolute;z-index:2;pointer-events:none;box-sizing:border-box;
      ${row ? 'right:14px;top:50%;transform:translateY(-50%);' : 'right:6px;top:6px;'}
      display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:7px;
      background:#1e1e1f;
      border:1px solid rgba(255,255,255,.14);box-shadow:0 2px 8px rgba(0,0,0,.35);
      font:700 10.5px/1 "JetBrains Mono",ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;white-space:nowrap;color:${color(ms)}`;
    if (b.style.cssText !== css) b.style.cssText = css;
    const text = `${ms} ms`;
    if (b.textContent !== text) b.textContent = L(text);

  }

  function scan() {
    timer = null;
    if (!enabled || !document.body) return;
    const found = tiles();
    for (const badge of document.querySelectorAll('[data-fx-ping]')) {
      if (!found.has(badge.parentElement)) badge.remove();
    }
    const want = [];
    for (const [tile, name] of found) {
      const n = keyOf(name);
      const nativeText = [...tile.childNodes].filter((node) => !node.matches?.('[data-fx-ping]')).map((node) => node.textContent).join(' ');
      if (/\b\d+\s*(?:ms|мс)(?![a-zа-я])/i.test(nativeText)) {
        tile.querySelector(':scope > [data-fx-ping]')?.remove();
        continue;
      }
      if (n.length < 2) continue; // "UK" is two letters (its probe host is uk.eu.ping.faceit.com)
      const f = fromFaceit(n);
      if (f != null) { badge(tile, f, 'faceit'); continue; }
      if (own[n]) badge(tile, own[n].ms, 'own');
      if (!own[n] || Date.now() - own[n].t > REMEASURE) if (!asked[n] || Date.now() - asked[n] > REMEASURE) want.push(n);
    }
    if (!document.hidden) measure(want);
  }

  let timer = null;
  const schedule = FXSched(scan, 250, 1000);

  chrome.storage.sync.get({ serverPing: true }, (s) => { enabled = !!s.serverPing; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'sync' && c.serverPing) {
      enabled = !!c.serverPing.newValue;
      if (!enabled) document.querySelectorAll('[data-fx-ping]').forEach((b) => b.remove());
      schedule();
    }
  });
  chrome.storage.local.get(KEY, (v) => {
    const c = v?.[KEY];
    if (c?.v && Date.now() - c.at < MAX_AGE && !faceitAt) { faceit = c.v; faceitAt = c.at; schedule(); }
  });
  // FACEIT redraws the server tiles when you switch back to "Серверы": those get their numbers right
  // away, before the frame is drawn, so they don't blink empty
  const TILE = '[role="button"][aria-label]';
  new MutationObserver((list) => {
    const fresh = enabled && /\/matchmaking(\/|$)/i.test(location.pathname) && list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && !n.matches?.(OURS) && (n.matches?.(TILE) || n.querySelector?.(TILE))));
    if (fresh) scan(); else schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(schedule, 15000); // refresh numbers now and then
})();
