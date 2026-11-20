// FACEIT X — a "Лобби" column in FACEIT's own match history (profile → CS2 → match history).
// FACEIT's table is a real CSS table (table / table-row / table-cell), so a cell added after the ELO cell
// of every row (and a header cell above) is a column of its own, aligned by the browser like FACEIT's.
// In it: the average ELO of all ten players when the match was made, how far it was above (+) or below
// (−) the player's own ELO then, and both teams' averages (yours first).
// Data: the FACEIT X server answers for a whole page in one go (it asks FACEIT's Data API once per match
// and keeps the answer for everyone). Matches it can't answer for are asked from FACEIT directly, one
// every 6 s (its match endpoint allows ~12 a minute). Everything found is kept: a finished match never
// changes.
(() => {
  'use strict';
  if (window.__fxLobbyElo) return;
  window.__fxLobbyElo = true;

  const PAGE = /\/players\/([^/]+)\/(cs2|csgo)\b/i;
  const KEY = 'fxLobbyElo2', MAX = 4000;
  const ELO = /^\d[\d\s  ]{2,6}$/;
  const GAP = 6000;                        // between direct FACEIT requests
  let enabled = true, cache = {}, loaded = false;
  const fromServer = new Set();            // ids already asked from our server
  const queue = [], queued = new Set();    // ids to ask FACEIT directly
  let serverBusy = 0, pumping = false, pauseUntil = 0;

  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const save = (() => {
    let t = null;
    return () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const ids = Object.keys(cache);
        if (ids.length > MAX) ids.slice(0, ids.length - MAX).forEach((id) => delete cache[id]);
        try { chrome.storage.local.set({ [KEY]: cache }); } catch { /* reloaded */ }
      }, 1500);
    };
  })();
  const put = (id, v) => { delete cache[id]; cache[id] = v; save(); }; // newest last: the oldest go first

  // ---------- data ----------
  // entry: [team1 avg, team2 avg, team1 score, team2 score, team1 nicknames (direct requests only)]
  // up to two requests at a time, 40 matches each; the rest waits in `wanted`
  function askServer(all) {
    const fresh = [...new Set(all)].filter((id) => !fromServer.has(id) && cache[id] === undefined);
    if (!fresh.length || !alive()) return;
    if (serverBusy >= 2) { wanted.push(...fresh); return; }
    const ids = fresh.slice(0, 40);
    wanted.push(...fresh.slice(40));
    serverBusy++;
    ids.forEach((id) => fromServer.add(id));
    try {
      chrome.runtime.sendMessage({ type: 'lobby:get', ids }, (r) => {
        void chrome.runtime.lastError;
        serverBusy--;
        const data = r?.data || {};
        for (const id of ids) {
          const v = data[id];
          if (Array.isArray(v) && v.length >= 4 && v[0] > 0 && v[1] > 0) put(id, v.slice(0, 4));
          else if (!queued.has(id)) { queued.add(id); queue.push(id); }
        }
        schedule();
        pump();
        if (wanted.length) askServer(wanted.splice(0));
      });
    } catch { serverBusy--; }
  }
  // the player's last 100 matches are asked for as soon as any page of the profile opens (the profile
  // card loads that very list, so it costs nothing): the history then opens with the column filled
  const wanted = [];
  let prefetched = '';
  function prefetch(nick) {
    if (prefetched === nick || typeof FXApi === 'undefined') return;
    prefetched = nick;
    FXApi.userByNick(nick, 600).then((u) => FXApi.recent(u.player_id, 100, 90)).then((items) => {
      const ids = (Array.isArray(items) ? items : []).map((it) => it?.matchId).filter((id) => /^1-[0-9a-f-]{36}$/.test(String(id)));
      askServer(ids);
      if (wanted.length) askServer(wanted.splice(0));
    }).catch(() => { prefetched = ''; });
  }
  const PROFILE = /\/players\/([^/?#]+)/i;
  function route() {
    const m = location.pathname.match(PROFILE);
    if (m && enabled && loaded) prefetch(decodeURIComponent(m[1]));
  }
  setInterval(route, 1000);
  async function pump() {
    if (pumping || typeof FXApi === 'undefined') return;
    pumping = true;
    try {
      while (queue.length && enabled && alive() && PAGE.test(location.pathname)) {
        if (Date.now() < pauseUntil) { await new Promise((r) => setTimeout(r, pauseUntil - Date.now())); continue; }
        const id = queue[0];
        try {
          const m = await FXApi.match(id, 3600);
          const f1 = m.teams?.faction1, f2 = m.teams?.faction2;
          const avg = (f) => f?.rating || (f?.roster?.length ? Math.round(f.roster.reduce((s, r) => s + (r.elo || 0), 0) / f.roster.length) : 0);
          queue.shift();
          if (avg(f1) && avg(f2)) put(id, [avg(f1), avg(f2), 0, 0, (f1.roster || []).map((r) => String(r.nickname || '').toLowerCase())]);
          else cache[id] = cache[id] || null;
          schedule();
        } catch (e) {
          if (e?.code === 'RATE_LIMIT') { pauseUntil = Date.now() + (e.retryAfter || 60) * 1000; continue; }
          queue.shift();
          if (e?.code === 'BLOCKED') break;
        }
        await new Promise((r) => setTimeout(r, GAP));
      }
    } finally { pumping = false; }
  }

  // ---------- the column ----------
  const fmt = (n) => Math.round(n).toLocaleString('ru-RU');

  // the lobby's skill level, drawn with FACEIT's own icon: the one in the row is copied and switched to
  // that level (ring = the level itself, their style: dashoffset 10 − 0.99 × level; colour of that tier)
  const LEVELS = [[1, 0], [2, 501], [3, 751], [4, 901], [5, 1051], [6, 1201], [7, 1351], [8, 1531], [9, 1751], [10, 2001]];
  const levelOf = (elo) => LEVELS.filter(([, min]) => elo >= min).pop()[0];
  const TIER = (l) => (l >= 10 ? '#FE1F00' : l >= 8 ? '#FF6309' : l >= 4 ? '#FFC700' : l >= 2 ? '#1CE400' : '#EEEEEE');
  let uid = 0;
  // FACEIT's colours, read once per scan: a computed style read after a cell was written makes the
  // browser recalculate the page's styles, once per row otherwise
  let tierColor = new Map(), digitFill = new Map();
  function levelSvg(src, level, size) {
    if (!src?.querySelector('.progress')) return '';
    if (!tierColor.has(level)) {
      const same = [...document.querySelectorAll('svg[class*="SkillIcon"]')]
        .find((s) => !s.closest('[data-fx-lobby]') && Number((s.querySelector('title')?.textContent.match(/\d+/) || [])[0]) === level);
      tierColor.set(level, (same && getComputedStyle(same).getPropertyValue('--fill-start').trim()) || TIER(level));
    }
    const color = tierColor.get(level);
    const c = src.cloneNode(true);
    c.removeAttribute('class');
    c.style.cssText = `--fill-start:${color};--fill-end:${color};width:${size}px;height:${size}px;display:block;flex:none`;
    const t = c.querySelector('title'); if (t) t.textContent = L(`Уровень ${level}`);
    c.querySelector('.progress').style.cssText = `stroke-dasharray:10.1,10000;stroke-dashoffset:${(10 - 0.99 * level).toFixed(2)}px`;
    c.querySelectorAll('.calibration').forEach((e) => { e.style.opacity = '0'; });
    // FACEIT's own class paints the digit (white in the new style); the copy has no class: take that colour
    const own = Number((src.querySelector('title')?.textContent.match(/\d+/) || [])[0]);
    if (!digitFill.has(own)) {
      const digit = own && src.querySelector(`.level-number.n${own}`);
      digitFill.set(own, digit ? getComputedStyle(digit).fill : '');
    }
    const dfill = digitFill.get(own);
    c.querySelectorAll('.level-number').forEach((e) => {
      e.style.opacity = e.classList.contains('n' + level) ? '1' : '0';
      if (dfill && !dfill.startsWith('url')) e.style.fill = dfill;
    });
    return c.outerHTML.replace(/__[A-Za-z0-9]{4,}/g, '__fxl' + (++uid));
  }
  const leaves = (el) => [...el.querySelectorAll('span, div')].filter((e) => !e.children.length && !e.closest('svg'));
  // the ELO cell: the one with the level icon and an ELO number
  const eloIndex = (cells) => cells.findIndex((c) => c.querySelector('svg') && leaves(c).some((e) => ELO.test(e.textContent.trim())));

  // your side and your ELO before the match, from the row itself: "4 : 13" (yours first), ELO after + change
  function rowFacts(cells, ei) {
    let own = null, enemy = null;
    for (const c of cells) {
      const m = c.textContent.replace(/\s+/g, '').match(/^\D*(\d{1,2}):(\d{1,2})$/);
      if (m) { own = +m[1]; enemy = +m[2]; break; }
    }
    const nums = ei >= 0 ? leaves(cells[ei]).map((e) => e.textContent.trim()) : []; // no ELO cell: tournaments, leagues
    const after = nums.find((t) => ELO.test(t));
    const delta = nums.filter((t) => /^[+\-−]?\d{1,3}$/.test(t)).pop();
    let before = null;
    if (after && delta && own != null && own !== enemy) {
      const a = parseInt(after.replace(/\D/g, ''), 10), d = parseInt(delta.replace(/\D/g, ''), 10);
      before = own > enemy ? a - d : a + d;
    }
    return { own, enemy, before };
  }

  function cellHtml(v, facts, nick, icon) {
    if (v === undefined) return '<span style="color:#5d5d62">…</span>';
    if (!v) return '<span style="color:#5d5d62" title="FACEIT не отдал данные этого матча">—</span>';
    const [r1, r2, s1, s2, n1] = v;
    // which team was this player's: by the score when the server knows it, else by the nicknames
    let side = 0;
    if ((s1 || s2) && facts.own != null && s1 !== s2) side = s1 === facts.own && s2 === facts.enemy ? 1 : s2 === facts.own && s1 === facts.enemy ? 2 : 0;
    else if (Array.isArray(n1) && nick) side = n1.includes(nick) ? 1 : 2;
    const lobby = (r1 + r2) / 2;
    const diff = facts.before != null ? Math.round(lobby - facts.before) : null;
    const col = diff == null ? '' : diff >= 25 ? '#ff8a7a' : diff <= -25 ? '#8be3a0' : '#9a9aa0';
    const mine = side === 2 ? r2 : r1, theirs = side === 2 ? r1 : r2;
    const title = `Средний ELO лобби ${fmt(lobby)}` + (side ? ` · ваша команда ${fmt(mine)}, соперники ${fmt(theirs)}` : ` · команды ${fmt(r1)} и ${fmt(r2)}`) +
      (diff != null ? ` · лобби ${diff >= 0 ? 'выше' : 'ниже'} вашего ELO на ${Math.abs(diff)}` : '');
    const lvl = levelOf(lobby);
    return `<div title="${title} · ${lvl} уровень" style="display:flex;align-items:center;gap:8px;white-space:nowrap">${levelSvg(icon, lvl, 28)}` +
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      `<span style="font-size:14px;font-weight:700;color:#fff;line-height:1">${fmt(lobby)}` +
      (diff != null ? `<span style="font-size:11px;font-weight:700;color:${col};margin-left:6px">${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${Math.abs(diff)}</span>` : '') + '</span>' +
      `<span style="font-size:10.5px;font-weight:500;color:#77777d;line-height:1">${side ? `${fmt(mine)} <span style="color:#555">vs</span> ${fmt(theirs)}` : `${fmt(r1)} · ${fmt(r2)}`}</span></div></div>`;
  }

  const headOf = (row) => {
    const table = row.closest('[class*="MatchTable"]')?.parentElement?.closest('[class*="MatchTable"]') || row.parentElement?.parentElement;
    return table?.querySelector('[class*="MatchTableHead"]')?.firstElementChild || null;
  };

  function scan() {
    const pm = location.pathname.match(PAGE);
    if (!enabled || !pm || !loaded || !document.body) return;
    const nick = decodeURIComponent(pm[1]).toLowerCase();
    const want = [], late = [];
    // every read of the page's styles first, then the writes (see tierColor)
    tierColor = new Map(); digitFill = new Map();
    const rows = [...document.querySelectorAll('a[href*="/room/"]')].filter((row) => getComputedStyle(row).display === 'table-row');
    const icon0 = document.querySelector('svg[class*="SkillIcon"]');
    if (icon0) for (let l = 1; l <= 10; l++) levelSvg(icon0, l, 1);
    for (const row of rows) { const s = row.querySelector('svg[class*="SkillIcon"]'); if (s) levelSvg(s, 1, 1); }

    // our cell right after cells[at] (styled like the cell that follows); ei — the ELO cell, −1 if none
    function fill(row, id, cells, at, ei) {
      let cell = row.querySelector(':scope > [data-fx-lobby]');
      if (!cell) {
        cell = document.createElement('div');
        cell.className = cells[at + 1].className;
        cell.setAttribute('data-fx-lobby', '');
        cells[at].after(cell);
      }
      const v = cache[id];
      const facts = rowFacts(cells, ei);
      const key = JSON.stringify([v, facts]);
      const icon = cells[ei]?.querySelector('svg[class*="SkillIcon"]') || document.querySelector('svg[class*="SkillIcon"]');
      if (cell.dataset.fxKey !== key) { cell.dataset.fxKey = key; cell.innerHTML = L(cellHtml(v, facts, nick, icon)); }
      if (v === undefined && !fromServer.has(id)) want.push(id);
    }

    for (const row of rows) {
      const id =(row.getAttribute('href').match(/\/room\/(1-[0-9a-f-]{36})/) || [])[1];
      if (!id) continue;
      const cells = [...row.children].filter((c) => !c.hasAttribute('data-fx-lobby'));
      const ei = eloIndex(cells);
      if (ei < 0) { late.push([row, id, cells]); continue; } // after the header cell exists
      if (!cells[ei + 1]) continue;
      // the header cell, once per table
      const headRow = headOf(row);
      if (headRow && !headRow.querySelector(':scope > [data-fx-lobby]')) {
        const hcells = [...headRow.children];
        if (hcells[ei + 1]) {
          const h = document.createElement('div');
          h.className = hcells[ei + 1].className;
          h.setAttribute('data-fx-lobby', '');
          h.textContent = L('Лобби');
          h.title = L('Средний ELO всех десяти игроков на момент матча (FACEIT X)');
          hcells[ei].after(h);
        }
      }
      fill(row, id, cells, ei, ei);
    }
    // rows without an ELO cell (tournaments, leagues) still need a cell in the column, or everything to
    // the right of it shifts left by one: same place as the header's "Лобби"
    for (const [row, id, cells] of late) {
      const headRow = headOf(row);
      const hi = headRow ? [...headRow.children].findIndex((c) => c.hasAttribute('data-fx-lobby')) : -1;
      if (hi < 1 || !cells[hi - 1] || !cells[hi]) continue;
      fill(row, id, cells, hi - 1, -1);
    }
    if (want.length) askServer(want);
  }
  function clear() { document.querySelectorAll('[data-fx-lobby]').forEach((n) => n.remove()); }

  const schedule = FXSched(scan, 250, 800);
  new MutationObserver((list) => {
    if (!enabled || !PAGE.test(location.pathname)) return;
    // our own cells don't count as a change
    const ours = (n) => n.nodeType === 1 && n.hasAttribute('data-fx-lobby');
    if (list.every((m) => (m.target.closest?.('[data-fx-lobby]') || [...m.addedNodes, ...m.removedNodes].every(ours)))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });

  chrome.storage.local.get(KEY, (v) => {
    cache = v?.[KEY] || {};
    loaded = true;
    route();
    schedule();
    try { chrome.storage.local.remove('fxLobbyElo'); } catch { /* the first version's cache */ }
  });
  chrome.storage.sync.get({ historyLobby: true }, (s) => { enabled = !!s.historyLobby; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync' || !c.historyLobby) return;
    enabled = !!c.historyLobby.newValue;
    if (enabled) schedule(); else clear();
  });
})();
