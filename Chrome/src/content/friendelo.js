// FACEIT X — level and ELO next to every nickname in FACEIT's friends list (the "Общение" side panel).
// FACEIT's rows are hashed and virtualised, but each one carries data-testid="chat-user-<nickname>" and the
// nickname in [data-roster-nickname]: our chip goes right after that nickname. Players are asked four at a
// time (FACEIT's nickname endpoint) and kept across page loads: a known one shows at once and is asked
// again in the background after 30 minutes.
(() => {
  'use strict';
  if (window.__fxFriendElo) return;
  window.__fxFriendElo = true;

  const KEY = 'fxFriendElo', TTL = 30 * 60e3, KEEP = 7 * 864e5, MAX = 600, PAR = 4;
  const ROW = '[data-testid^="chat-user-"]';
  let enabled = true, cache = {}, loaded = false;
  const asking = new Set();

  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const save = (() => {
    let t = null;
    return () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const keys = Object.keys(cache);
        if (keys.length > MAX) keys.sort((a, b) => cache[a].t - cache[b].t).slice(0, keys.length - MAX).forEach((k) => delete cache[k]);
        try { chrome.storage.local.set({ [KEY]: cache }); } catch { /* reloaded */ }
      }, 1500);
    };
  })();

  // a few at a time, past the tab's queue (a dozen or two light requests); a rate limit pauses them all
  const queue = [];
  let workers = 0, pauseUntil = 0;
  async function worker() {
    workers++;
    try {
      while (queue.length && enabled && alive()) {
        if (Date.now() < pauseUntil) { await new Promise((r) => setTimeout(r, pauseUntil - Date.now())); continue; }
        const nick = queue.shift(), k = nick.toLowerCase();
        try {
          const u = await FXApi.userByNick(nick, 600, true);
          cache[k] = { t: Date.now(), elo: u.elo || 0, lvl: u.level || 0 };
        } catch (e) {
          if (e?.code === 'RATE_LIMIT') { queue.unshift(nick); pauseUntil = Date.now() + (e.retryAfter || 30) * 1000; continue; }
          // no CS2 profile (or FACEIT failed): what was known stays, asked again in 30 min
          cache[k] = { ...(cache[k] || { elo: 0, lvl: 0 }), t: Date.now() };
        }
        asking.delete(k);
        save();
        schedule();
      }
    } finally { workers--; }
  }
  function pump() {
    if (typeof FXApi === 'undefined') return;
    while (workers < PAR && queue.length) worker();
  }

  const fmt = (n) => Math.round(n).toLocaleString('ru-RU');
  // in FACEIT's own font (the nickname's), bold: the extension's mono font isn't loaded on every page
  let font = '';
  const css = () => `${FXUI.CSS}
    .fe{display:inline-flex;align-items:center;gap:5px;margin-left:7px;font:700 12.5px/1 ${font || FXUI.SANS};color:#fff;white-space:nowrap;letter-spacing:.2px}
    .fe svg{flex:none;display:block}`;
  function chip(host, v) {
    const key = v?.elo ? `${v.lvl}:${v.elo}:${font}` : '';
    if (host.dataset.fxKey === key) return;
    host.dataset.fxKey = key;
    host.shadowRoot.innerHTML = !v?.elo ? '' : `<style>${css()}</style><span class="fx fe" title="${L(`Уровень ${v.lvl}`)} · ${fmt(v.elo)} ELO">${FXUI.ring(v.lvl || 1, 17)}${fmt(v.elo)}</span>`;
  }

  function scan() {
    if (!enabled || !loaded || !document.body) return;
    const now = Date.now();
    const rows = document.querySelectorAll(ROW);
    // one style read per scan, before any of our writes
    if (!font && rows.length) { const n = rows[0].querySelector('[data-roster-nickname]'); if (n) font = getComputedStyle(n).fontFamily.replace(/"/g, "'"); }
    for (const row of rows) {
      const name = row.querySelector('[data-roster-nickname]');
      const nick = (name?.textContent || row.dataset.testid.slice('chat-user-'.length)).trim();
      if (!name || !nick) continue;
      let host = name.parentElement.querySelector(':scope > [data-fx-friend]');
      // a virtualised row reused for another friend: the chip follows the nickname
      if (host && host.dataset.fxNick !== nick) { host.remove(); host = null; }
      if (!host) {
        host = FXUI.host('span', { fxFriend: '', fxNick: nick });
        host.style.cssText += 'flex:none;vertical-align:middle;';
        name.after(host);
      }
      const k = nick.toLowerCase(), v = cache[k];
      // a week-old value still shows while the fresh one is asked
      chip(host, v && now - v.t < KEEP ? v : null);
      if ((!v || now - v.t > TTL) && !asking.has(k)) { asking.add(k); queue.push(nick); }
    }
    pump();
  }
  function clear() { document.querySelectorAll('[data-fx-friend]').forEach((n) => n.remove()); }

  const schedule = FXSched(scan, 250, 800);
  new MutationObserver((list) => {
    if (!enabled) return;
    // only changes around the friends list, and not our own chips
    const ours = (n) => n.nodeType === 1 && n.hasAttribute?.('data-fx-friend');
    if (list.every((m) => [...m.addedNodes, ...m.removedNodes].every(ours))) return;
    if (!document.querySelector(ROW)) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });

  chrome.storage.local.get(KEY, (v) => { cache = v?.[KEY] || {}; loaded = true; schedule(); });
  chrome.storage.sync.get({ friendsElo: true }, (s) => { enabled = !!s.friendsElo; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync' || !c.friendsElo) return;
    enabled = !!c.friendsElo.newValue;
    if (enabled) schedule(); else clear();
  });
})();
