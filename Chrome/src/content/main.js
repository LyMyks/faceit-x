// FACEIT X — content script: match room & profile panels.
(() => {
  'use strict';
  if (window.__faceitX) return;
  window.__faceitX = true;

  const FX = window.FX;
  const DEFAULTS = {
    myNickname: '', sampleSize: 30, inlineStats: true, profileCard: true, levelChip: true, tilt: true, synergy: true,
    seenHistory: true, seenDepth: 50, stacks: true, notes: true, vetoHints: true
  };
  let settings = { ...DEFAULTS };

  const ROOM_RE = /\/cs2\/room\/([0-9a-z-]{10,})/i;
  const PLAYER_RE = /\/players\/([^/?#]+)/i;
  const LIVE_STATUSES = /^(CHECK_IN|VOTING|CONFIGURING|READY|SUBSTITUTION|CAPTAIN_PICK|SCHEDULED|MANUAL_RESULT)$/i;

  // ---------- helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = (ru, en) => (window.FXL?.lang === 'en' ? en : ru);
  const fmt = (v, d = 2) => (v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(d));
  const pct = (v, d = 0) => (v == null || !Number.isFinite(v) ? '—' : (v * 100).toFixed(d) + '%');
  // FX form (0..100) — built with the player; a player kept from before it existed gets it here
  const fsOf = (p) => (p.fs !== undefined ? p.fs : (p.fs = FX.formScore(p)));
  // FACEIT's own skill-level icon: their SkillIcon <svg> (ring + all ten digits inside) is copied from
  // the page and switched to the wanted level — everything inline, so it works in any shadow root.
  // The ring is the level itself (their style: dashoffset 10 − 0.99 × level). null if the page has none yet.
  const SKILL_TIER = (l) => (l >= 10 ? '#FE1F00' : l >= 8 ? '#FF6309' : l >= 4 ? '#FFC700' : l >= 2 ? '#1CE400' : '#EEEEEE');
  const skillIcons = () => [...document.querySelectorAll('svg[class*="SkillIcon"]')].filter((s) => !s.closest('[data-fx-head],[data-fx-tip],[data-fx-strip],#faceit-x-root'));
  let skillUid = 0;
  function skillSvg(level, size = 24) {
    if (!(level >= 1 && level <= 10)) return null;
    const icons = skillIcons(), src = icons[0];
    if (!src || !src.querySelector('.progress')) return null;
    const same = icons.find((s) => Number((s.querySelector('title')?.textContent.match(/\d+/) || [])[0]) === level);
    const color = (same && getComputedStyle(same).getPropertyValue('--fill-start').trim()) || SKILL_TIER(level);
    const c = src.cloneNode(true);
    c.removeAttribute('class');
    c.style.cssText = `--fill-start:${color};--fill-end:${color};width:${size}px;height:${size}px;display:block;flex:none`;
    c.setAttribute('aria-label', L(`Уровень ${level}`));
    const t = c.querySelector('title'); if (t) t.textContent = L(`Уровень скилла ${level}`);
    c.querySelector('.progress').style.cssText = `stroke-dasharray:10.1,10000;stroke-dashoffset:${(10 - 0.99 * level).toFixed(2)}px`;
    c.querySelectorAll('.calibration').forEach((e) => { e.style.opacity = '0'; });
    // FACEIT's own class paints the digit (white in the new style); the copy has no class: take that colour
    const own = Number((src.querySelector('title')?.textContent.match(/\d+/) || [])[0]);
    const digit = own && src.querySelector(`.level-number.n${own}`);
    const dfill = digit ? getComputedStyle(digit).fill : '';
    c.querySelectorAll('.level-number').forEach((e) => {
      e.style.opacity = e.classList.contains('n' + level) ? '1' : '0';
      if (dfill && !dfill.startsWith('url')) e.style.fill = dfill;
    });
    const id = 'fxs' + (++skillUid);
    return c.outerHTML.replace(/__[A-Za-z0-9]{4,}/g, '__' + id);
  }

  // ---------- country flags (a picture: Windows has no flag emoji) ----------
  // The worker hands back a data: URL; until it arrives the <img> stays invisible, then every copy of
  // that flag is filled in — on the page and inside our shadow roots.
  const flagPics = new Map(); // cc -> data URL | 'loading'
  function swapFlags(cc, url) {
    const roots = [document];
    for (const el of document.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    for (const r of roots) r.querySelectorAll(`img[data-fx-flag="${cc}"]`).forEach((i) => (i.src = url));
  }
  function flagHtml(cc, cls = 'cf') {
    cc = String(cc || '').toLowerCase();
    if (!/^[a-z]{2}$/.test(cc)) return '';
    let v = flagPics.get(cc);
    if (v === undefined) {
      flagPics.set(cc, (v = 'loading'));
      try {
        chrome.runtime.sendMessage({ type: 'flag', cc }, (r) => {
          void chrome.runtime.lastError;
          if (r?.url) { flagPics.set(cc, r.url); swapFlags(cc, r.url); } else flagPics.delete(cc);
        });
      } catch { flagPics.delete(cc); }
    }
    return `<img class="${cls}" data-fx-flag="${cc}" alt=""${v !== 'loading' ? ` src="${v}"` : ''}>`;
  }

  // ---------- data loading ----------
  const players = new Map(); // `${id}:${sample}` -> { t, p: Promise<player> }
  const PLAYER_TTL = 3 * 60e3;  // a player is read again after this: the ELO moves after every match

  function loadPlayer(id, fallback) {
    const key = `${id}:${settings.sampleSize}`;
    const had = players.get(key);
    if (had && Date.now() - had.t < PLAYER_TTL) return had.p;
    const p = (async () => {
      let err = null;
      const soft = (pr) => pr.catch((e) => { err = err || e; return null; });
      const extra = (pr) => pr.catch(() => null); // bans / Steam are a bonus: never fail the player over them
      // FACEIT making this account wait (its 429 pause): after 8 s the server's backup below is used, the
      // request itself goes on and fills the cache for next time
      const quick = (pr) => Promise.race([pr, sleep(8e3).then(() => null)]);
      // lifetime stats (maps included) from our server's own FACEIT key first: none of this account's FACEIT
      // limit goes on them (2026-10-26: FACEIT's batch endpoint gives ten players at once but no maps, and
      // the forecast has map terms); no answer within 3 s — FACEIT, as before
      const lifetime = () => new Promise((done) => {
        const t = setTimeout(() => done(null), 3e3);
        try {
          chrome.runtime.sendMessage({ type: 'collect:life', id }, (r) => {
            void chrome.runtime.lastError; clearTimeout(t);
            done(r?.data?.lifetime && Object.keys(r.data.lifetime).length ? r.data : null);
          });
        } catch { clearTimeout(t); done(null); }
      }).then((s) => s || FXApi.lifetime(id));
      const infoP = soft(FXApi.userById(id, 90));
      // a pro player? (our server's weekly list from Liquipedia; no answer within 3 s — not shown)
      const proP = new Promise((done) => {
        const t = setTimeout(() => done(null), 3e3);
        try { chrome.runtime.sendMessage({ type: 'pros:get', id }, (r) => { void chrome.runtime.lastError; clearTimeout(t); done(r?.data || null); }); } catch { clearTimeout(t); done(null); }
      });
      // how many comments other players left about this one (0 when the server is quiet)
      const notesP = new Promise((done) => {
        const t = setTimeout(() => done(0), 3e3);
        try { chrome.runtime.sendMessage({ type: 'notes:count', id }, (r) => { void chrome.runtime.lastError; clearTimeout(t); done(r?.data | 0); }); } catch { clearTimeout(t); done(0); }
      });
      const frtP = extra(FXApi.faceitForm(id, 600, true));
      const [info, stats, rows, bans, steam, role, pro, notesN, frt] = await Promise.all([
        infoP,
        quick(soft(lifetime())),
        quick(soft(FXApi.recent(id, settings.sampleSize))),
        extra(FXApi.bans(id)),
        infoP.then((i) => (i?.steamId ? extra(FXApi.steam(i.steamId)) : null)),
        extra(FXApi.role(id)),
        proP,
        notesP,
        // FACEIT's own rating / impact / stability over 30 matches: waited for 4 s at most, a later answer
        // is added to the player and the room's next scan redraws the widget with it
        Promise.race([frtP, sleep(300).then(() => null)])
      ]);
      // FACEIT held this account back (its limit is per account: a collecting tab, a burst of profiles) —
      // the history and lifetime stats come from our server's own key instead (no per-match ELO there)
      let backup = null;
      if (!stats || !rows) {
        backup = await new Promise((done) => {
          try { chrome.runtime.sendMessage({ type: 'collect:player', id, n: settings.sampleSize }, (r) => { void chrome.runtime.lastError; done(r?.data || null); }); } catch { done(null); }
        });
      }
      const st = stats || backup?.life || null, rw = rows || (backup?.items?.length ? backup.items : null);
      if (!info && !st && !rw) throw err || new Error('Нет данных об игроке');
      const pl = FX.buildPlayer({ info, stats: st, rows: rw, fallback, bans, steam, role });
      if (pl && pro) pl.pro = pro;
      if (pl) pl.notes = notesN | 0;
      if (frt) pl.frt = frt;
      else frtP.then((v) => {
        if (!v) return;
        pl.frt = v;
        window.dispatchEvent(new Event('fx:frt'));
      });
      return pl;
    })();
    p.catch(() => { if (players.get(key)?.p === p) players.delete(key); });
    players.set(key, { t: Date.now(), p });
    return p;
  }

  // ---------- errors ----------
  // Everything FACEIT X shows lives on FACEIT's own page (the room dashboard, the profile card). When a
  // room or a profile can't be loaded, a small note in the corner says why and offers to try again.
  const ui = (() => {
    let host = null;
    function clear() { host?.remove(); host = null; }
    function error(e) {
      clear();
      host = document.createElement('div');
      host.id = 'faceit-x-root';
      host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483000;';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = L(`<style>
        .n{${TOKENS};box-sizing:border-box;display:flex;align-items:center;gap:10px;max-width:420px;padding:10px 10px 10px 14px;
          border-radius:14px;${GLASS_POP};border:1px solid rgba(255,59,48,.45);color:var(--text);font:500 12px/1.35 ${MONO}}
        .n b{font:700 10px/1 ${PIX};letter-spacing:1px;flex:none}.n b i{font-style:normal;color:var(--red)}
        .n span{flex:1;min-width:0;color:#cfcfd4}
        .n button{flex:none;border:1px solid var(--line);background:transparent;color:#fff;border-radius:99px;padding:6px 10px;font:600 11px/1 ${MONO};cursor:pointer}
        .n button:hover{border-color:#3a3a3f}.n button.x{padding:6px 8px;color:var(--dim)}
      </style><div class="n" role="alert"><b>FACEIT<i>X</i></b><span>${esc(e?.message || 'Ошибка')}</span>
        <button data-a="retry">Повторить</button><button class="x" data-a="close" aria-label="Закрыть">✕</button></div>`);
      root.addEventListener('click', (ev) => {
        const a = ev.target.closest('[data-a]')?.dataset.a;
        if (a === 'retry') { clear(); players.clear(); FXApi.clearCache(); router.reload(); }
        else if (a === 'close') clear();
      });
      document.documentElement.appendChild(host);
    }
    return { error, clear };
  })();

  // our blocks on FACEIT's page fade in once, when they are first put there (not on every refresh)
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const appear = (el) => {
    if (calm || !el?.animate) return;
    el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };

  let lastReport = ''; // the room's text report, for the dashboard's copy button

  const localArea = () => { try { return chrome.storage?.local || null; } catch { return null; } };
  // FACEIT X badge (badge.js) next to a nickname in our own views, if that player uses the extension
  const badgeFor = (nick, size) => (window.FXBadge?.has(nick) ? window.FXBadge.html(size, nick) : '');

  const ago = (t) => {
    if (!t) return '';
    const d = Math.floor((Date.now() - t) / 86400000);
    return d <= 0 ? 'сегодня' : d === 1 ? 'вчера' : d < 30 ? `${d} дн. назад` : new Date(t).toLocaleDateString('ru-RU');
  };

  // ---------- "played before": who you met in your own recent matches ----------
  // Your match history (stats/time) gives match ids and results; each match's roster is fetched once
  // and kept locally (rosters never change), so later rooms answer instantly.
  const seen = (() => {
    const KEY = 'fxSeen', MAX = 300;
    let db = { me: null, depth: 0, synced: 0, matches: {} }, syncing = null, state = { s: 'idle' };
    try { localArea()?.get(KEY, (v) => { if (v?.[KEY]?.matches && !db.me) db = v[KEY]; }); } catch { /* storage unavailable */ }
    const save = () => {
      const ids = Object.keys(db.matches);
      if (ids.length > MAX) ids.sort((x, y) => db.matches[x].t - db.matches[y].t).slice(0, ids.length - MAX).forEach((id) => delete db.matches[id]);
      try { localArea()?.set({ [KEY]: db }); } catch { /* extension reloaded */ }
    };

    // Two sources. 1) Instant: your match list (one request) crossed with each player's own recent
    // matches, which the room has loaded anyway — a shared match id means you met; same result = same team.
    // 2) Background: rosters of your matches, which also catch players whose own history moved on since.
    async function run(nick, depth, onUpdate) {
      const me = await FXApi.userByNick(nick);
      if (db.me !== me.player_id) db = { me: me.player_id, depth: 0, synced: 0, matches: {} };
      const rows = FX.parseRecent(await FXApi.recent(me.player_id, depth));
      db.hist = {};
      for (const r of rows) if (r.matchId) db.hist[r.matchId] = [r.date || 0, r.win ? 1 : 0, r.mapRaw.replace(/^de_/, '')];
      db.total = Object.keys(db.hist).length;
      state = { s: 'ok' };
      save();
      onUpdate?.();
      // matches we don't have yet, plus ones that failed before (they used to be skipped forever)
      const todo = rows.filter((r) => r.matchId && (!db.matches[r.matchId] || db.matches[r.matchId].skip));
      let failed = 0;
      // a few at a time with pauses: firing 50 room requests at once makes FACEIT refuse part of them
      for (let i = 0; i < todo.length; i += 4) {
        await Promise.all(todo.slice(i, i + 4).map(async (r) => {
          try {
            const m = await FXApi.match(r.matchId, 86400);
            const f1 = m.teams.faction1?.roster || [], f2 = m.teams.faction2?.roster || [];
            if (!f1.length && !f2.length) throw new Error('empty roster');
            const mineF = f1.some((x) => x.player_id === me.player_id) ? f1 : f2, oppF = mineF === f1 ? f2 : f1;
            db.matches[r.matchId] = {
              t: r.date || Date.now(), win: !!r.win, map: r.mapRaw.replace(/^de_/, ''),
              mine: mineF.map((x) => x.player_id).filter((id) => id !== me.player_id), opp: oppF.map((x) => x.player_id)
            };
          } catch { failed++; db.matches[r.matchId] = { t: r.date || Date.now(), skip: true }; }
        }));
        if (i + 4 < todo.length) await new Promise((res) => setTimeout(res, 350));
      }
      db.depth = Math.max(db.depth, depth);
      // if some failed, try again in a minute instead of the usual 5
      db.synced = failed ? Date.now() - 240000 : Date.now();
      save();
      return todo.length > 0;
    }
    return {
      // refresh from your latest matches at most every 5 minutes (or when you ask for a deeper history);
      // onUpdate fires as soon as your match list is in, before the slower roster download
      sync(onUpdate) {
        const nick = settings.myNickname.trim();
        if (!settings.seenHistory) { state = { s: 'off' }; return Promise.resolve(false); }
        if (!nick) { state = { s: 'nonick' }; return Promise.resolve(false); }
        if (syncing) return syncing;
        const depth = Number(settings.seenDepth) || 50;
        if (db.hist && Date.now() - db.synced < 300000 && db.depth >= depth) { state = { s: 'ok' }; return Promise.resolve(false); }
        if (!db.hist) state = { s: 'syncing' };
        syncing = run(nick, depth, onUpdate).catch((e) => {
          if (!db.hist) state = { s: 'error', msg: e.code === 'NOT_FOUND' ? `ник «${nick}» не найден на FACEIT` : e.message || 'ошибка запроса' };
          return false;
        }).finally(() => { syncing = null; });
        return syncing;
      },
      // one line for the dashboard: is the feature working, and what did it find in this match
      status(players, exclude) {
        if (state.s === 'off') return '';
        if (state.s === 'nonick') return 'Встречи: укажите свой никнейм в настройках расширения';
        if (state.s === 'syncing') return 'Встречи: загружаю ваши последние матчи…';
        if (state.s === 'error') return `Встречи не загрузились: ${state.msg}`;
        const known = players.filter((p) => this.lookup(p, exclude)).length;
        const n = db.total || 0;
        const word = known % 10 === 1 && known % 100 !== 11 ? 'знакомый' : 'знакомых';
        return known ? `Встречи: ${known} ${word} в этом матче (по вашим последним ${n} матчам)`
          : `Встречи: в ваших последних ${n} матчах никого из этого матча нет`;
      },
      lookup(p, exclude) {
        const id = p?.id;
        if (!settings.seenHistory || !id || id === db.me) return null;
        const res = { withN: 0, withW: 0, vsN: 0, vsW: 0, last: null, games: [] };
        const add = (mid, t, win, map, w) => {
          if (w) { res.withN++; res.withW += win ? 1 : 0; } else { res.vsN++; res.vsW += win ? 1 : 0; }
          const g = { id: mid, t, map, side: w ? 'with' : 'vs', win };
          res.games.push(g);
          if (!res.last || t > res.last.t) res.last = g;
        };
        const counted = new Set();
        // rosters of your matches
        for (const [mid, m] of Object.entries(db.matches)) {
          if (mid === exclude || m.skip) continue;
          const w = m.mine.includes(id), v = !w && m.opp.includes(id);
          if (!w && !v) continue;
          counted.add(mid);
          add(mid, m.t, !!m.win, m.map, w);
        }
        // shared match ids between your history and theirs (same result = same team)
        for (const r of p.recentRows || []) {
          const h = r.matchId && db.hist?.[r.matchId];
          if (!h || r.matchId === exclude || counted.has(r.matchId)) continue;
          counted.add(r.matchId);
          add(r.matchId, h[0] || r.date || 0, !!h[1], h[2] || r.map || '', !!h[1] === !!r.win);
        }
        res.games.sort((x, y) => y.t - x.t);
        return res.withN + res.vsN ? res : null;
      },
      summary(s) {
        const parts = [];
        if (s.withN) parts.push(`вместе ${s.withN} (${s.withW}W ${s.withN - s.withW}L)`);
        if (s.vsN) parts.push(`против ${s.vsN} (вы ${s.vsW}W ${s.vsN - s.vsW}L)`);
        return parts.join(' · ');
      },
      describe(s) {
        const parts = [];
        if (s.withN) parts.push(`вместе ${s.withN} (${s.withW}W ${s.withN - s.withW}L)`);
        if (s.vsN) parts.push(`против ${s.vsN} (вы ${s.vsW}W ${s.vsN - s.vsW}L)`);
        const l = s.last;
        return `${parts.join(' · ')} · последний раз ${ago(l.t)}${l.map ? ', ' + l.map : ''} — ${l.side === 'with' ? 'вместе' : 'против'}, ${l.win ? 'победа' : 'поражение'}`;
      }
    };
  })();

  // ---------- your own notes on players (stored only in this browser) ----------
  const notes = (() => {
    const KEY = 'fxNotes';
    let db = {};
    try { localArea()?.get(KEY, (v) => { db = v?.[KEY] || {}; }); } catch { /* storage unavailable */ }
    return {
      get(id) { return settings.notes && id ? db[id] || null : null; },
      set(p, v) {
        if (!p.id) return false;
        if (v.trim()) db[p.id] = { text: v.trim().slice(0, 140), nick: p.nickname, t: Date.now() };
        else delete db[p.id];
        try { localArea()?.set({ [KEY]: db }); } catch { /* extension reloaded */ }
        return true;
      }
    };
  })();

  // ---------- fonts (Nothing style: pixel Silkscreen for labels, JetBrains Mono for numbers) ----------
  // fetched once by the service worker and added as raw bytes, so faceit.com's CSP can't block them;
  // without them everything falls back to the system monospace font
  // the palette (Nothing style: black widgets, 1px graphite borders, white numbers, grey labels, one red
  // accent), the glass and the fonts are the same for every part of FACEIT X: lib/fxui.js
  const { MONO, PIX, SANS, TOKENS, GLASS, GLASS_POP } = FXUI;
  try {
    chrome.runtime.sendMessage({ type: 'fonts' }, (res) => {
      void chrome.runtime.lastError;
      for (const f of res?.fonts || []) {
        try {
          const bin = atob(f.data), buf = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
          document.fonts.add(new FontFace(f.family, buf.buffer, { weight: f.weight, unicodeRange: f.range }));
        } catch { /* keep the fallback font */ }
      }
    });
  } catch { /* extension was reloaded */ }

  // ---------- stats on the FACEIT page itself ----------
  // Under each roster card we insert a small widget with the key numbers; hovering it (or the card)
  // opens a detailed stat card, and below both rosters sits the Match Dashboard. Selectors are
  // class-free on purpose: FACEIT's classes are hashed and change often, so we find the nickname
  // text and climb to the card around it.
  const inline = (() => {
    const byNick = new Map();
    const placed = new Map(); // nick -> { card, host, enter, leave }
    let mapInfo = null, timer = null, observer = null, ctx = {};
    const cards = new Map(); // nick -> roster card, from the last scan
    const shown = new Set(); // nicks whose widget has already faded in (in this room)

    const CSS = `:host{all:initial;display:block}
      .wg{${TOKENS};--bad:#FF6B6B;--red:#FF7A7A;--dim:#8D8D95;
        container-type:inline-size;box-sizing:border-box;padding:5px 9px 6px;border-radius:9px;
        ${GLASS};border:1px solid rgba(255,255,255,.1);position:relative;color:var(--text);font:700 12.5px/1 ${MONO};font-variant-numeric:tabular-nums;cursor:default}
      .row{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px 4px}
      .meta{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-height:17px;margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.07)}
      .meta .fl{display:inline-flex;align-items:center;gap:4px;margin:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
      .fl.px{letter-spacing:.6px}
      .fl.cc{background:transparent;padding-left:0;color:var(--dim)}
      .fl.cc .cf{margin:0;width:16px;height:11px}
      .fl.met{color:#fff;background:rgba(255,255,255,.08)}
      .fl.pt{color:#fff;border-color:rgba(255,255,255,.45)}
      .fl.note{text-transform:none;letter-spacing:0;color:#ddd;background:transparent;border:1px dashed rgba(255,255,255,.2)}
      .c{min-width:0;display:flex;flex-direction:column;justify-content:space-between;gap:4px;padding:0 4px;border-left:1px solid rgba(255,255,255,.07)}
      .c:first-child{border-left:0}
      .c.f{flex:none;padding-right:0}
      .c i{font:600 9px/1.1 ${SANS};font-style:normal;color:var(--dim);text-transform:uppercase;letter-spacing:.2px}
      .c b{white-space:nowrap}
      .c small{font-size:9.5px;font-weight:600;color:var(--dim);margin-left:3px}
      .hi{color:var(--good)}
      .lo{color:var(--bad)}
      .dim{color:#6b6b70}
      .dots{display:flex;gap:2px;align-items:center;height:12px}
      .dots u{width:5px;height:12px;border-radius:2px;background:var(--bad);opacity:.5}
      .dots u.w{background:var(--good);opacity:1}
      .fl{flex:none;margin-left:6px;font:700 9.5px/1 ${SANS};text-transform:uppercase;letter-spacing:.5px;padding:3px 6px;border-radius:5px;border:1px solid transparent;background:rgba(255,255,255,.06);color:#dcdce0;white-space:nowrap}
      .fl.bad,.fl.warn{background:rgba(255,107,107,.13);color:var(--red)}
      .fl.good{background:rgba(163,255,60,.13);color:var(--good)}
      .fl.role{background:#f2f2f4;color:#0b0b0c}
      .cf{flex:none;width:20px;height:14px;margin-left:6px;border-radius:3px;object-fit:cover;box-shadow:0 0 0 1px rgba(255,255,255,.12)}
      .cf:not([src]){visibility:hidden}
      .fl.pro{color:#0b0b0c;background:#fff;cursor:pointer;transition:background .12s}.fl.pro:hover{background:#d9d9dc}.fl.pro b{font-weight:400;color:#6b6b70;margin-left:5px}
      .fl.nt{color:#fff;border-color:rgba(255,255,255,.4);cursor:pointer;transition:border-color .12s,background .12s}.fl.nt:hover{border-color:#fff;background:rgba(255,255,255,.1)}
      .fl.nt.add{color:var(--dim);border-style:dashed;border-color:rgba(255,255,255,.2);position:absolute;right:0;bottom:0;background:rgba(18,18,21,.94);opacity:0;pointer-events:none;transition:opacity .15s}
      .wg:hover .fl.nt.add{opacity:1;pointer-events:auto}
      .fl.met{cursor:pointer;transition:border-color .12s,background .12s}
      .fl.met:hover{border-color:rgba(255,255,255,.5);background:rgba(255,255,255,.12)}
      .wg::after{content:"";position:absolute;left:12px;right:12px;bottom:-1px;height:2px;border-radius:2px;
        background:linear-gradient(90deg,transparent,var(--acc,transparent) 25%,var(--acc,transparent) 75%,transparent)}
      .wg.up{--acc:var(--good)}.wg.down{--acc:var(--bad)}
      .sk{display:block;height:13px;border-radius:4px;background:linear-gradient(90deg,#1a1a1e 0%,#2a2a30 40%,#1a1a1e 80%);background-size:200% 100%;animation:fx-sh 1.3s linear infinite}
      @keyframes fx-sh{from{background-position:100% 0}to{background-position:-100% 0}}
      @media (prefers-reduced-motion:reduce){.sk{animation:none}}
      @container (max-width:435px){.row{grid-template-columns:repeat(4,minmax(0,1fr))}.c:nth-child(5){border-left:0}}
      @container (max-width:270px){.row{grid-template-columns:repeat(3,minmax(0,1fr))}.c:nth-child(5){border-left:1px solid rgba(255,255,255,.07)}.c:nth-child(3n+1){border-left:0}}
      @container (max-width:190px){.row{grid-template-columns:repeat(2,minmax(0,1fr))}.c:nth-child(even){border-left:1px solid rgba(255,255,255,.07)}.c:nth-child(odd){border-left:0}}`;

    const nt = (v, g, b) => (v == null || !Number.isFinite(v) ? '' : v >= g ? 'hi' : v <= b ? 'lo' : '');
    const f = (v, d = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));
    const pc = (v) => (v == null || !Number.isFinite(v) ? '—' : Math.round(v * 100) + '%');
    const kda = (r) => (r.n ? `${Math.round(r.avgKills)}/${Math.round(r.avgDeaths)}/${Math.round(r.avgAssists)}` : '—');
    // 1 234 → 1.2k: the lifetime count in a narrow cell
    const count = (n) => (n == null || !Number.isFinite(n) ? '—' : n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
    const dots = (form) => `<span class="dots">${form.map((w) => `<u class="${w ? 'w' : ''}"></u>`).join('')}</span>`;
    // FACEIT's own rating block (profile, "Последние матчи (30)"): rating, impact, stability
    const swingTxt = (v) => (v == null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(2) + '%');

    function mapStat(p) {
      if (!mapInfo) return null;
      const ms = FX.playerMapScore(p, mapInfo.key);
      return { label: mapInfo.label, value: pc(ms.rawWr), matches: ms.matches, tone: ms.matches < 5 ? 'dim' : nt(ms.rawWr, 0.56, 0.44) };
    }

    // extra facts about a player: party in this match, past meetings with you, your note
    function extras(p) {
      const st = settings.stacks ? ctx.stackOf?.get(p.id) : null;
      return {
        stack: st ? { no: st.no, mates: st.group.players.filter((x) => x !== p).map((x) => x.nickname), shared: st.group.shared } : null,
        met: seen.lookup(p, ctx.matchId),
        note: notes.get(p.id)
      };
    }

    // The roster strip keeps every stat visible and wraps to fit each column.
    // a pro player (Liquipedia): PRO and the team in the row of marks, the rest in its hint
    const PRO_ROLE = { awp: 'AWP', rifle: 'райфлер', rifler: 'райфлер', igl: 'капитан', entry: 'энтри', entryfragger: 'энтри', lurk: 'люркер', lurker: 'люркер', support: 'саппорт', anchor: 'якорь', coach: 'тренер', 'assistant coach': 'ассистент тренера', analyst: 'аналитик', 'broadcast analyst': 'аналитик трансляций', streamer: 'стример', caster: 'комментатор' };
    function proChip(x) {
      const roles = String(x.r || '').split(',').map((s) => PRO_ROLE[s.trim().toLowerCase()] || s.trim()).filter(Boolean);
      const age = x.b ? new Date().getFullYear() - x.b : null;
      const retired = /retired|inactive/i.test(x.s || '');
      const hint = [`Про-игрок ${x.n}`, x.name, x.c, x.t ? `команда ${x.t}` : retired ? 'карьера завершена' : 'без команды', roles.join(', '), age ? `${age} лет` : '']
        .filter(Boolean).join(' · ') + ' · нажмите — страница на Liquipedia (данные: Liquipedia, CC-BY-SA)';
      return `<span class="fl px pro" aria-label="${esc(hint)}">PRO${x.t ? `<b>${esc(x.t.length > 16 ? x.t.slice(0, 15) + '…' : x.t)}</b>` : retired ? '<b>RET</b>' : ''}</span>`;
    }
    function widget(p) {
      // stats still loading: grey shimmering blanks where the numbers will be
      if (p.loading) {
        const sk = (label, w) => `<div class="c"><i>${label}</i><span class="sk" style="width:${w}px;animation-delay:${w * 4}ms"></span></div>`;
        return `<div class="wg"><div class="row">${sk(T('Матчи', 'Matches'), 30)}${sk(T('Победы', 'Win%'), 34)}${sk(T('Ср. убийств', 'Avg kills'), 26)}${sk('K/D', 28)}${sk('ADR', 22)}${sk(T('Ср. рейтинг', 'Avg rating'), 28)}${sk(T('Форма', 'Form'), 20)}</div></div>`;
      }
      const r = p.recent, x = extras(p), fs = fsOf(p);
      const matches = p.recentRows || [];
      const averageKills = FX.avg(matches.map((m) => m.kills));
      const ratings = matches.slice(0, 30).map(FX.matchRating).filter(Number.isFinite);
      const rating = p.frt?.rating ?? FX.avg(ratings);
      const ratingHint = p.frt
        ? T(`Средний рейтинг FACEIT за ${p.frt.n} матчей`, `Average FACEIT rating over ${p.frt.n} matches`)
        : rating != null ? T(`Оценка FACEIT X за ${ratings.length} матчей`, `FACEIT X estimate over ${ratings.length} matches`)
        : T('Пока нет данных для рейтинга', 'Rating data unavailable');
      const c = (label, value, cls = '', o = '', extra = '', title = '') => `<div class="c ${o}"${title ? ` aria-label="${esc(title)}"` : ''}><i>${esc(label)}</i><b class="${cls}">${value}${extra}</b></div>`;
      const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
      // lower row: flag, role, streak, meetings, party, warnings, note; streak and meetings in pixel text
      const chips = [];
      const cc = flagHtml(p.country);
      if (p.pro) chips.push(proChip(p.pro));
      if (cc) chips.push(`<span class="fl cc" aria-label="Страна: ${esc(String(p.country).toUpperCase())}">${cc}${esc(String(p.country).toUpperCase())}</span>`);
      if (p.role) chips.push(`<span class="fl role" aria-label="${esc(`Роль по ${p.role.n} матчам: ${p.role.why.join(', ')}`)}">${esc(p.role.label)}</span>`);
      const sn = Math.abs(r.streak || 0);
      if (sn >= 2) chips.push(r.streak > 0
        ? `<span class="fl px good" aria-label="${sn} ${plural(sn, 'победа', 'победы', 'побед')} подряд">W${sn}</span>`
        : `<span class="fl px bad" aria-label="${sn} ${plural(sn, 'поражение', 'поражения', 'поражений')} подряд">L${sn}</span>`);
      if (x.met) chips.push(`<span class="fl px met" data-mid="${esc(x.met.last.id || '')}" aria-label="${esc(seen.describe(x.met))} · нажмите — все матчи">${[x.met.withN ? `ВМЕСТЕ ${x.met.withN}` : '', x.met.vsN ? `ПРОТИВ ${x.met.vsN}` : ''].filter(Boolean).join(' · ')}</span>`);
      if (x.stack) chips.push(`<span class="fl pt" aria-label="Похоже, играют вместе: ${esc(x.stack.mates.join(', '))} — ${x.stack.shared} общих матчей из последних">◆ Пати №${x.stack.no}</span>`);
      // the streak has its own icon now, so its text flags are left out
      for (const fl of p.flags.filter((v) => v.key !== 'hot' && v.key !== 'tilt').slice(0, 3)) chips.push(`<span class="fl ${fl.tone}" aria-label="${esc(fl.hint)}">${esc(fl.label)}</span>`);
      // comments by other players: the count, or a way to write the first one in your own match
      if (p.notes || (ctx.board?.mine && p.id && p.id !== myAcc?.id)) chips.push(`<span class="fl px nt${p.notes ? '' : ' add'}" aria-label="Отзывы игроков с FACEIT X${p.notes ? `: ${p.notes}` : ''} · нажмите — ${p.notes ? 'читать' : 'написать первый'}">${p.notes ? `ОТЗЫВЫ ${p.notes}` : '+ ОТЗЫВ'}</span>`);
      if (x.note) chips.push(`<span class="fl note" aria-label="${esc(x.note.text)}">✎ ${esc(x.note.text.length > 26 ? x.note.text.slice(0, 25) + '…' : x.note.text)}</span>`);
      // the thin line along the bottom: green — in form, red — slump (by the FX form score)
      return `<div class="wg ${fs?.tone === 'good' ? 'up' : fs?.tone === 'bad' ? 'down' : ''}">
        <div class="row">
          ${c(T('Матчи', 'Matches'), count(p.lifetime?.matches), '', '', '',`Всего матчей на FACEIT${p.lifetime?.wr != null ? ` · ${pc(p.lifetime.wr)} побед за всё время` : ''}`)}
          ${c(T('Победы', 'Win%'), r.n ? pc(r.wr) : '—', r.n >= 5 ? nt(r.wr, 0.58, 0.42) : 'dim', '', r.n ? `<small>${r.n}</small>` : '', `Процент побед за последние ${r.n} матчей (маленькое число) · зелёный от 58%, красный до 42%`)}
          ${c(T('Ср. убийств', 'Avg kills'), f(averageKills, 1), nt(averageKills, 20, 14), '', '', `Средние убийства за матч (K/D/A ${kda(r)}) · зелёный от 20, красный до 14`)}
          ${c('K/D', f(r.kd), nt(r.kd, 1.15, 0.9), '', '', `Убийства на смерть за ${r.n} матчей · зелёный от 1.15, красный до 0.90`)}
          ${c('ADR', f(r.adr, 0), nt(r.adr, 85, 65), '', '', 'Средний урон за раунд · зелёный от 85, красный до 65')}
          ${c(T('Ср. рейтинг', 'Avg rating'), rating != null && !p.frt ? '≈' + f(rating) : f(rating), nt(rating, 1.1, 0.9), '', '', ratingHint)}
          ${c(T('Форма', 'Form'), fs ? fs.score : '—', fs ? (fs.tone === 'good' ? 'hi' : fs.tone === 'bad' ? 'lo' : '') : '', '', '', fs ? `Форма FX ${fs.score}/100 — ${fs.grade.toLowerCase()}: ждём рейтинг ≈${fs.pred.toFixed(2)} в ближайших матчах. Полоска внизу карточки: зелёная — в форме, красная — спад` : '')}
        </div>
        ${chips.length ? `<div class="meta">${chips.join('')}</div>` : ''}
      </div>`;
    }

    // every shared game: when, map, same side or not, and how it ended for you — click opens the match
    function meetings(games) {
      const MAX = 40, two = (n) => String(n).padStart(2, '0');
      const when = (t) => { const d = new Date(t); return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
      const rows = games.slice(0, MAX).map((g) => {
        const inner = `<span class="d">${g.t ? when(g.t) : '—'}</span><span class="m">${esc(g.map ? g.map[0].toUpperCase() + g.map.slice(1) : '—')}</span>
          <span class="s">${g.side === 'with' ? 'вместе' : 'против'}</span><b class="${g.win ? 'w' : 'l'}">${g.win ? 'ПОБЕДА' : 'ПОРАЖ.'}</b>`;
        return g.id ? `<a class="mg" href="/${location.pathname.split('/')[1] || 'en'}/cs2/room/${encodeURIComponent(g.id)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="mg">${inner}</div>`;
      }).join('');
      const more = games.length > MAX ? `<div class="mg more">и ещё ${games.length - MAX}</div>` : '';
      return `<div class="mgs">${rows}${more}</div>`;
    }
    const MEET_CSS = `
      .mgs{margin-top:6px;display:flex;flex-direction:column;gap:3px;max-height:196px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#2e2e33 transparent}
      .mg{display:grid;grid-template-columns:70px minmax(0,1fr) 40px 44px;gap:6px;align-items:center;padding:5px 7px;border:1px solid var(--line);border-radius:8px;font-size:10.5px;color:#cfcfd4;text-decoration:none;cursor:pointer;transition:border-color .12s,background .12s}
      a.mg:hover{border-color:#fff;background:rgba(255,255,255,.07)}
      a.mg:hover .d{text-decoration:underline}
      .mg .d{color:#fff}.mg .m{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mg .s{color:var(--dim)}
      .mg b{font:400 7.5px/1 ${PIX};letter-spacing:.6px;text-align:right}.mg b.w{color:var(--good)}.mg b.l{color:var(--red)}
      .mg.more{display:block;border-style:dashed;color:var(--dim);text-align:center}`;

    // ---- "played together" menu: opens from the ⟲ chip under a player, smooth in and out ----
    const meetMenu = (() => {
      let host, box, owner = null, anchor = null;
      const CSS_M = `:host{all:initial}
        .mm{${TOKENS};position:fixed;box-sizing:border-box;width:300px;padding:14px;border-radius:16px;${GLASS_POP};border:1px solid rgba(255,255,255,.12);
          box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 18px 44px rgba(0,0,0,.6);color:var(--text);font:500 12px/1.35 ${MONO};font-variant-numeric:tabular-nums;
          opacity:0;transform:translateY(-8px) scale(.96);transform-origin:var(--ox,20px) var(--oy,0);pointer-events:none;
          transition:opacity .18s ease,transform .24s cubic-bezier(.2,.9,.25,1)}
        .mm.on{opacity:1;transform:none;pointer-events:auto}
        .hd{display:flex;align-items:center;gap:8px}
        .hd span{flex:1;font:400 8px/1 ${PIX};color:var(--dim);letter-spacing:.8px;text-transform:uppercase}
        .hd span b{color:#fff;font:700 12px/1 ${MONO};letter-spacing:0;text-transform:none;margin-left:4px}
        .x{all:unset;cursor:pointer;width:22px;height:22px;display:grid;place-items:center;border-radius:50%;color:var(--dim);transition:background .12s,color .12s}
        .x:hover{background:#1c1c1f;color:#fff}
        .sm{margin-top:8px;font-size:11px;color:#cfcfd4}
        .ht{margin-top:8px;color:#5d5d62;font-size:10px}
        ${MEET_CSS}
        .mgs{max-height:260px}`;
      function ensure() {
        if (host && host.isConnected) return;
        host = document.createElement('div');
        host.dataset.fxTip = '';
        host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483002;';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = L(`<style>${CSS_M}</style><div class="mm"></div>`);
        box = root.querySelector('.mm');
        box.addEventListener('click', (e) => { if (e.target.closest('.x')) close(); });
        document.documentElement.appendChild(host);
      }
      function close() {
        if (!box || !box.classList.contains('on')) return;
        box.classList.remove('on');
        owner = null; anchor = null;
      }
      function open(p, met, el) {
        ensure();
        tip.hideNow();
        box.innerHTML = L(`<div class="hd"><span>Встречи с<b>${esc(p.nickname)}</b></span><button class="x" aria-label="Закрыть">✕</button></div>
          <div class="sm">${esc(seen.summary(met))}</div>${meetings(met.games)}
          <div class="ht">Нажмите на матч — он откроется в новой вкладке</div>`);
        const r = el.getBoundingClientRect(), w = 300, h = box.offsetHeight;
        const left = Math.min(Math.max(8, r.left), innerWidth - w - 8);
        const below = r.bottom + 8 + h <= innerHeight - 8;
        const top = below ? r.bottom + 8 : Math.max(8, r.top - h - 8);
        box.style.left = left + 'px';
        box.style.top = top + 'px';
        box.style.setProperty('--ox', Math.max(10, Math.min(w - 10, r.left + r.width / 2 - left)) + 'px');
        box.style.setProperty('--oy', below ? '0px' : '100%');
        owner = p; anchor = el;
        box.classList.remove('on');
        void box.offsetWidth;          // restart the animation from the closed state
        box.classList.add('on');
      }
      // click outside, Esc or page scroll closes it
      addEventListener('pointerdown', (e) => {
        if (!owner) return;
        const path = e.composedPath();
        if (path.includes(host) || (anchor && path.includes(anchor))) return;
        close();
      }, true);
      addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, true);
      addEventListener('scroll', (e) => { if (owner && e.target !== host) close(); }, { capture: true, passive: true });
      return {
        toggle(p, met, el) { if (owner === p && box?.classList.contains('on')) close(); else open(p, met, el); },
        get isOpen() { return !!owner; },
        close,
        remove() { if (host) host.remove(); host = null; owner = null; }
      };
    })();

    // ---- comments about a player: opens from the ОТЗЫВЫ chip; others' comments, yours, and a form when you
    // play this match with them (the server checks it). Writing needs "Войти через FACEIT" in the popup ----
    let myAcc = null;
    try { chrome.storage.local.get('fxAccount').then((r) => { myAcc = r.fxAccount || null; }).catch(() => {}); } catch { /* reloaded */ }
    const NOTE_ERR = {
      'sign in': 'Чтобы писать отзывы, войдите через FACEIT: попап расширения → «Войти через FACEIT». Так никто не сможет подписаться вашим ником.',
      'not in that match together': 'Писать можно только о тех, с кем вы играете в этом матче.',
      'too many today': 'На сегодня отзывов хватит — завтра можно снова.',
      'faceit unavailable': 'FACEIT сейчас не отвечает серверу — попробуйте через минуту.',
      'empty or too long': 'Отзыв — от 1 до 200 символов.'
    };
    const noteAsk = (msg) => new Promise((done) => {
      try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || { error: 'no answer' }); }); } catch { done({ error: 'no answer' }); }
    });
    const notesMenu = (() => {
      let host, box, owner = null, anchor = null, onChange = null;
      const CSS_N = `:host{all:initial}
        .mm{${TOKENS};position:fixed;box-sizing:border-box;width:320px;padding:14px;border-radius:16px;${GLASS_POP};border:1px solid rgba(255,255,255,.12);
          box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 18px 44px rgba(0,0,0,.6);color:var(--text);font:500 12px/1.35 ${MONO};
          opacity:0;transform:translateY(-8px) scale(.96);transform-origin:var(--ox,20px) var(--oy,0);pointer-events:none;
          transition:opacity .18s ease,transform .24s cubic-bezier(.2,.9,.25,1)}
        .mm.on{opacity:1;transform:none;pointer-events:auto}
        .hd{display:flex;align-items:center;gap:8px}
        .hd span{flex:1;font:400 8px/1 ${PIX};color:var(--dim);letter-spacing:.8px;text-transform:uppercase}
        .hd span b{color:#fff;font:700 12px/1 ${MONO};letter-spacing:0;text-transform:none;margin-left:4px}
        .x{all:unset;cursor:pointer;width:22px;height:22px;display:grid;place-items:center;border-radius:50%;color:var(--dim);transition:background .12s,color .12s}
        .x:hover{background:#1c1c1f;color:#fff}
        .ls{max-height:240px;overflow-y:auto;margin-top:10px;display:flex;flex-direction:column;gap:6px;scrollbar-width:thin;scrollbar-color:#2e2e33 transparent}
        .n{border:1px solid var(--line);border-radius:10px;padding:8px 9px;animation:fx-nin .35s ease both;animation-delay:calc(var(--i) * 50ms)}
        @keyframes fx-nin{from{opacity:0;transform:translateY(4px)}}
        .n.me{border-color:rgba(255,255,255,.3)}
        .nh{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--dim)}
        .nh a{color:#fff;font-weight:700;text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px}
        .nh a:hover{text-decoration:underline}
        .rl{font:400 6.5px/1 ${PIX};letter-spacing:.6px;padding:3px 5px;border-radius:99px;border:1px solid #3a3a3f;color:#cfcfd4}
        .rl.vs{border-color:rgba(255,59,48,.5);color:var(--red)}
        .nh i{margin-left:auto;font-style:normal}
        .nx{margin-top:5px;font-size:11.5px;color:#e6e6e8;white-space:pre-wrap;word-break:break-word}
        .na{all:unset;cursor:pointer;margin-top:5px;font-size:9.5px;color:#5d5d62}.na:hover{color:#fff}
        .em{margin-top:10px;color:#5d5d62;font-size:10.5px}
        .fm{margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)}
        textarea{box-sizing:border-box;width:100%;min-height:58px;resize:vertical;background:#0b0b0c;border:1px solid #2e2e33;border-radius:10px;color:#fff;font:500 11.5px/1.35 ${MONO};padding:8px;outline:none}
        textarea:focus{border-color:#fff}
        .fr{display:flex;align-items:center;gap:8px;margin-top:6px}
        .fr small{flex:1;color:#5d5d62;font-size:9.5px}
        .go{all:unset;cursor:pointer;font:400 7.5px/1 ${PIX};letter-spacing:.8px;padding:8px 12px;border-radius:99px;background:#fff;color:#000;transition:opacity .12s}
        .go[disabled]{opacity:.4;cursor:default}
        .er{margin-top:6px;color:var(--red);font-size:10px}
        .ht{margin-top:8px;color:#5d5d62;font-size:9.5px}`;
      function ensure() {
        if (host && host.isConnected) return;
        host = document.createElement('div');
        host.dataset.fxTip = '';
        host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483002;';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = L(`<style>${CSS_N}</style><div class="mm"></div>`);
        box = root.querySelector('.mm');
        box.addEventListener('click', onClick);
        box.addEventListener('input', (e) => {
          if (!e.target.matches('textarea')) return;
          const c = box.querySelector('.cnt');
          if (c) c.textContent = `${e.target.value.length}/200`;
        });
        document.documentElement.appendChild(host);
      }
      const when = (t) => { const d = new Date(t * 1000); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getFullYear()).slice(2)}`; };
      function draw(p, list, err) {
        const canWrite = !!(ctx.matchId && ctx.board?.mine && p.id && p.id !== myAcc?.id);
        const mine = list?.find((n) => n.a === myAcc?.id);
        box.innerHTML = L(`<div class="hd"><span>Отзывы о<b>${esc(p.nickname)}</b></span><button class="x" aria-label="Закрыть">✕</button></div>
          ${list == null ? '<div class="em">Загружаю…</div>' : list.length ? `<div class="ls">${list.map((n, i) => `<div class="n${n.a === myAcc?.id ? ' me' : ''}" style="--i:${i}">
            <div class="nh"><a href="https://www.faceit.com/ru/players/${encodeURIComponent(n.an)}" target="_blank" rel="noopener">${esc(n.an)}</a>
              ${n.rel ? `<span class="rl ${n.rel}">${n.rel === 'with' ? 'ВМЕСТЕ' : 'ПРОТИВ'}</span>` : ''}<i>${when(n.t)}</i></div>
            <div class="nx">${esc(n.x)}</div>
            ${n.a === myAcc?.id ? '<button class="na" data-act="del">удалить мой отзыв</button>' : myAcc?.id ? `<button class="na" data-act="report" data-a="${esc(n.a)}">пожаловаться</button>` : ''}</div>`).join('')}</div>`
            : '<div class="em">Отзывов пока нет.</div>'}
          ${canWrite ? `<div class="fm"><textarea maxlength="200" placeholder="${mine ? 'Новый отзыв заменит ваш прошлый' : 'Как играет, как общается…'}"></textarea>
            <div class="fr"><small class="cnt">0/200</small><button class="go">ОТПРАВИТЬ</button></div></div>` : ''}
          ${err ? `<div class="er">${esc(NOTE_ERR[err] || err)}</div>` : ''}
          <div class="ht">Отзывы видят все, у кого стоит FACEIT X. ${canWrite ? 'Писать можно о тех, с кем вы в этом матче.' : 'Написать можно из комнаты матча, где вы играли вместе.'} Оскорбления удаляются.</div>`);
      }
      async function load(p, err) {
        const r = await noteAsk({ type: 'notes:list', id: p.id });
        if (owner !== p) return;
        draw(p, r.list || [], err || (r.error && r.error !== 'bad id' ? r.error : ''));
      }
      async function onClick(e) {
        if (e.target.closest('.x')) return close();
        const p = owner;
        if (!p) return;
        const act = e.target.closest('[data-act]');
        if (act) {
          act.disabled = true;
          const r = await noteAsk({ type: 'notes:act', id: p.id, act: act.dataset.act, author: act.dataset.a || '' });
          if (act.dataset.act === 'report' && r.ok) act.textContent = 'жалоба отправлена';
          else { await load(p, r.error); onChange?.(); }
          return;
        }
        const go = e.target.closest('.go');
        if (go) {
          const text = box.querySelector('textarea')?.value.trim() || '';
          if (!text) return;
          go.disabled = true;
          const r = await noteAsk({ type: 'notes:add', id: p.id, match: ctx.matchId, text, tnick: p.nickname });
          await load(p, r.error);
          if (r.ok) onChange?.();
        }
      }
      function close() {
        if (!box || !box.classList.contains('on')) return;
        box.classList.remove('on');
        owner = null; anchor = null;
      }
      function open(p, el, changed) {
        ensure();
        tip.hideNow();
        meetMenu.close();
        owner = p; anchor = el; onChange = changed;
        draw(p, null, '');
        const r = el.getBoundingClientRect(), w = 320, h = Math.max(box.offsetHeight, 220);
        const left = Math.min(Math.max(8, r.left), innerWidth - w - 8);
        const below = r.bottom + 8 + h <= innerHeight - 8;
        box.style.left = left + 'px';
        box.style.top = (below ? r.bottom + 8 : Math.max(8, r.top - h - 8)) + 'px';
        box.style.setProperty('--ox', Math.max(10, Math.min(w - 10, r.left + r.width / 2 - left)) + 'px');
        box.style.setProperty('--oy', below ? '0px' : '100%');
        box.classList.remove('on');
        void box.offsetWidth;
        box.classList.add('on');
        load(p);
      }
      addEventListener('pointerdown', (e) => {
        if (!owner) return;
        const path = e.composedPath();
        if (path.includes(host) || (anchor && path.includes(anchor))) return;
        close();
      }, true);
      addEventListener('keydown', (e) => { if (e.key === 'Escape' && owner) close(); }, true);
      addEventListener('scroll', (e) => { if (owner && e.target !== host) close(); }, { capture: true, passive: true });
      return {
        toggle(p, el, changed) { if (owner === p && box?.classList.contains('on')) close(); else open(p, el, changed); },
        close,
        remove() { if (host) host.remove(); host = null; owner = null; }
      };
    })();

    // ---- your own note about a player: a small window by his widget (it was the browser's prompt) ----
    const noteBox = (() => {
      let host = null, owner = null, done = null;
      const CSS_B = `:host{all:initial}
        .mm{${TOKENS};position:fixed;box-sizing:border-box;width:300px;padding:14px;border-radius:16px;${GLASS_POP};border:1px solid rgba(255,255,255,.12);color:var(--text);font:500 12px/1.35 ${MONO}}
        .hd{display:flex;align-items:center;gap:6px;font:600 9.5px/1 ${SANS};letter-spacing:.5px;text-transform:uppercase;color:var(--dim)}
        .hd b{color:#fff;font:700 12px/1 ${MONO};letter-spacing:0;text-transform:none}
        textarea{box-sizing:border-box;width:100%;min-height:54px;margin-top:10px;resize:vertical;background:#0b0b0c;border:1px solid #2e2e33;border-radius:10px;color:#fff;font:500 11.5px/1.35 ${MONO};padding:8px;outline:none}
        textarea:focus{border-color:#fff}
        .fr{display:flex;align-items:center;gap:6px;margin-top:8px}
        .fr small{flex:1;color:#7d7d85;font-size:10px}
        button{all:unset;cursor:pointer;font:600 9.5px/1 ${SANS};letter-spacing:.5px;text-transform:uppercase;padding:8px 12px;border-radius:99px;background:#fff;color:#000}
        button.gh{background:transparent;color:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.2)}`;
      function close() { if (host) host.remove(); host = null; owner = null; }
      function save(text) { const p = owner, cb = done; close(); if (p && notes.set(p, text)) cb?.(); }
      function open(p, el, changed) {
        close();
        owner = p; done = changed;
        host = document.createElement('div');
        host.dataset.fxTip = '';
        host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483002;';
        const root = host.attachShadow({ mode: 'open' });
        const had = notes.get(p.id)?.text || '';
        root.innerHTML = `<style>${CSS_B}</style><div class="mm"><div class="hd">${T('Заметка о', 'Note on')}<b>${esc(p.nickname)}</b></div>
          <textarea maxlength="140" placeholder="${T('Что о нём помнить…', 'What to remember…')}"></textarea>
          <div class="fr"><small>${T('Видите только вы', 'Only you see it')} · <span class="n">0</span>/140</small>${had ? `<button class="gh" data-a="del">${T('Удалить', 'Delete')}</button>` : ''}<button data-a="ok">${T('Сохранить', 'Save')}</button></div></div>`;
        document.documentElement.appendChild(host);
        const box = root.querySelector('.mm'), ta = root.querySelector('textarea'), n = root.querySelector('.n');
        ta.value = had; n.textContent = String(had.length);
        ta.addEventListener('input', () => { n.textContent = String(ta.value.length); });
        // typing must not reach FACEIT's own hotkeys; Enter saves, Esc closes
        for (const t of ['keydown', 'keyup', 'keypress']) ta.addEventListener(t, (e) => {
          e.stopPropagation();
          if (t !== 'keydown') return;
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(ta.value); }
          else if (e.key === 'Escape') close();
        });
        root.addEventListener('click', (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'ok') save(ta.value); else if (a === 'del') save(''); });
        const r = el.getBoundingClientRect(), w = 300, h = box.offsetHeight;
        box.style.left = Math.min(Math.max(8, r.left), innerWidth - w - 8) + 'px';
        box.style.top = (r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - h - 8)) + 'px';
        ta.focus();
      }
      addEventListener('pointerdown', (e) => { if (owner && host && !e.composedPath().includes(host)) close(); }, true);
      return { open, close };
    })();

    const tip = (() => {
      let host, root, box;
      const TIP_CSS = `:host{all:initial}
        .t{${TOKENS};position:fixed;z-index:2147483001;box-sizing:border-box;width:280px;padding:16px;border-radius:18px;${GLASS_POP};border:1px solid rgba(255,255,255,.12);
          box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 16px 40px rgba(0,0,0,.6);color:var(--text);font:500 12px/1.35 ${MONO};font-variant-numeric:tabular-nums;pointer-events:none;opacity:0;transform:translateY(4px);transition:opacity .12s,transform .12s;
          max-height:calc(100vh - 16px);overflow-y:auto;scrollbar-width:thin;scrollbar-color:#2e2e33 transparent}
        .t.on{opacity:1;transform:none;pointer-events:auto}
        .h{display:flex;align-items:center;gap:8px}
        .h b{font-size:14px;font-weight:800;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .lv{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;border:1.5px solid #fff;font:400 10px/1 ${PIX};box-sizing:border-box}
        .e{color:var(--dim);font-weight:700}
        .cf{flex:none;width:18px;height:13px;border-radius:2px;object-fit:cover;box-shadow:0 0 0 1px rgba(255,255,255,.12)}
        .cf:not([src]){visibility:hidden}
        .rl{flex:none;font:400 8px/1 ${PIX};letter-spacing:.8px;text-transform:uppercase;padding:5px 8px;border-radius:99px;background:#fff;color:#000}
        .fls{display:flex;gap:4px;flex-wrap:wrap;margin-top:10px}
        .fl{font-size:10px;font-weight:700;padding:4px 8px;border-radius:99px;border:1px solid #3a3a3f;color:#ddd;text-transform:uppercase}
        .fl.bad,.fl.warn{border-color:rgba(255,59,48,.55);color:var(--red)}
        .fl.good{border-color:rgba(163,255,60,.55);color:var(--good)}
      .fl.good{border-color:rgba(163,255,60,.55);color:var(--good)}
        .g{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:12px}
        .c{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:8px 9px}
        .c i{display:block;font:400 8px/1 ${PIX};font-style:normal;color:var(--dim);text-transform:uppercase;letter-spacing:.8px;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .c b{font-size:14px;font-weight:800}
        .c small{color:var(--dim);font-weight:500;margin-left:3px;font-size:10px}
        .hi{color:var(--good)}
        .lo{color:var(--bad)}
        .dim{color:#6b6b70}
        .fm{display:flex;align-items:center;gap:4px;margin-top:12px}
        .fm span{font:400 8px/1 ${PIX};color:var(--dim);letter-spacing:.8px;margin-right:6px}
        .dots{display:flex;gap:4px}
        .dots u{width:7px;height:14px;border-radius:2px;background:var(--bad);opacity:.85}
        .dots u.w{background:var(--good);opacity:1}
        .ln{margin-top:10px;font-size:11px;color:#cfcfd4}
        .ln span{display:block;font:400 8px/1 ${PIX};color:var(--dim);letter-spacing:.8px;margin-bottom:4px}
        .ln.nt{color:#fff}
        ${MEET_CSS}
        .ft{margin-top:12px;color:#5d5d62;font-size:10.5px}`;

      function ensure() {
        if (host && host.isConnected) return;
        host = document.createElement('div');
        host.dataset.fxTip = '';
        host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483001;';
        root = host.attachShadow({ mode: 'open' });
        root.innerHTML = L(`<style>${TIP_CSS}</style><div class="t"></div>`);
        box = root.querySelector('.t');
        // the card is live: you can move onto it, scroll it and click a match
        box.addEventListener('mouseenter', () => clearTimeout(hideT));
        box.addEventListener('mouseleave', () => later(150));
        document.documentElement.appendChild(host);
      }
      let hideT = 0, owner = null;
      const now = () => { clearTimeout(hideT); if (box) { box.style.transition = 'none'; box.classList.remove('on'); void box.offsetWidth; box.style.transition = ''; } owner = null; };
      const later = (ms) => { clearTimeout(hideT); hideT = setTimeout(now, ms); };

      function html(p) {
        const r = p.recent, lt = p.lifetime || {}, ms = mapStat(p), x = extras(p), fs = fsOf(p);
        const cell = (label, value, cls = '', extra = '') => `<div class="c"><i>${esc(label)}</i><b class="${cls}">${value}${extra}</b></div>`;
        return `
          <div class="h">${skillSvg(p.level, 22) || `<span class="lv">${p.level ?? '?'}</span>`}<b>${esc(p.nickname)}</b>${badgeFor(p.nickname, 14)}${flagHtml(p.country)}${p.role ? `<span class="rl">${esc(p.role.label)}</span>` : ''}<span class="e">${p.elo ?? '—'} ELO</span></div>
          ${p.role ? `<div class="ln"><span>РОЛЬ · по ${p.role.n} матчам</span>${esc(p.role.label)} — ${esc(p.role.why.join(', '))}</div>` : ''}
          ${p.flags.length ? `<div class="fls">${p.flags.map((x) => `<span class="fl ${x.tone}">${esc(x.label)}</span>`).join('')}</div>` : ''}
          ${whyLines(p, 'ln')}
          ${p.frt ? `<div class="ln"><span>РЕЙТИНГ FACEIT · ${p.frt.n} матчей</span><b class="${nt(p.frt.rating, 1.1, 0.9)}">${f(p.frt.rating)}</b> · влияние на рез. <b class="${p.frt.swing > 0 ? 'hi' : p.frt.swing < 0 ? 'lo' : ''}">${swingTxt(p.frt.swing)}</b> · стабильность <b class="${p.frt.consistency == null ? '' : p.frt.consistency >= 0.66 ? 'hi' : p.frt.consistency < 0.33 ? 'lo' : ''}">${p.frt.consistency == null ? '—' : Math.round(p.frt.consistency * 100) + '%'}</b></div>` : ''}
          <div class="g">
            ${cell('K/D', f(r.kd), nt(r.kd, 1.15, 0.9))}
            ${cell('ADR', f(r.adr, 0), nt(r.adr, 85, 65))}
            ${cell('HS%', r.hs != null ? f(r.hs, 0) + '%' : '—')}
            ${cell('WIN%', r.n ? pc(r.wr) : '—', nt(r.wr, 0.58, 0.42))}
            ${cell('K/D/A', kda(r))}
            ${fs ? cell('Form', fs.score, fs.tone === 'good' ? 'hi' : fs.tone === 'bad' ? 'lo' : '', `<small>≈${fs.pred.toFixed(2)}</small>`) : cell('Rating', f(r.rating), nt(r.rating, 1.1, 0.9))}
            ${ms ? cell(ms.label, ms.value, ms.tone, `<small>${ms.matches}</small>`) : cell('Kills', f(r.avgKills, 1))}
            ${cell('Matches', lt.matches ?? '—')}
            ${cell('K/D all', f(lt.kd))}
          </div>
          ${r.form.length ? `<div class="fm"><span>LAST</span>${dots(r.form)}</div>` : ''}
          ${x.stack ? `<div class="ln"><span>ПАТИ</span>с ${esc(x.stack.mates.join(', '))} — ${x.stack.shared} общих матчей</div>` : ''}
          ${x.met ? `<div class="ln"><span>ВСТРЕЧИ · нажмите на матч, чтобы открыть</span>${esc(seen.summary(x.met))}${meetings(x.met.games)}</div>` : ''}
          ${x.note ? `<div class="ln nt"><span>ЗАМЕТКА</span>${esc(x.note.text)}</div>` : ''}
          <div class="ft">Последние ${r.n} матчей · ● победа ○ поражение, слева — последний${ms ? ` · ${esc(ms.label)}: ${ms.matches} матчей за всё время` : ''}${settings.notes ? ' · двойной клик по виджету — заметка' : ''}</div>`;
      }

      return {
        show(p, card) {
          if (meetMenu.isOpen) return; // the meetings menu is open — don't cover it
          ensure();
          clearTimeout(hideT);
          if (owner === p && box.classList.contains('on')) return; // already showing this one
          owner = p;
          box.innerHTML = L(html(p));
          box.scrollTop = 0;
          const cr = card.getBoundingClientRect(), w = 280, h = box.offsetHeight, gap = 10;
          let left = cr.right + gap;
          if (left + w > innerWidth - 8) left = cr.left - w - gap;
          if (left < 8) left = Math.min(Math.max(8, cr.left), innerWidth - w - 8);
          const top = Math.min(Math.max(8, cr.top + cr.height / 2 - h / 2), innerHeight - h - 8);
          box.style.left = left + 'px';
          box.style.top = top + 'px';
          box.classList.add('on');
        },
        // leaving the widget: give the mouse a moment to reach the card before it closes
        hide() { later(260); },
        hideNow: now,
        remove() { clearTimeout(hideT); if (host) host.remove(); host = null; owner = null; }
      };
    })();

    // ---- locating cards ----
    // climb from the nickname to the player card: the first reasonably sized box around it
    function findCard(el) {
      for (let n = el, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
        const w = n.offsetWidth, h = n.offsetHeight;
        if (w >= 180 && h >= 36 && h <= 110) return n;
      }
      return null;
    }

    const isRow = (el) => {
      const cs = getComputedStyle(el);
      return (/flex/.test(cs.display) && !/column/.test(cs.flexDirection)) ||
        (/grid/.test(cs.display) && cs.gridTemplateColumns.trim().split(/\s+/).length > 1);
    };

    // where the widget goes: right after the card, but first step out of a horizontal row that holds
    // only this player (avatar tile + card), so the widget lands below the whole row
    function slot(card) {
      let t = card;
      for (let i = 0; i < 4; i++) {
        const par = t.parentElement;
        if (!par || par === document.body || !isRow(par)) break;
        if ([...cards.values()].some((c) => c !== card && par.contains(c))) break;
        t = par;
      }
      return t;
    }

    function nickNodes() {
      const res = new Map(); // nick -> [elements]
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          const t = n.nodeValue.trim();
          if (!t || t.length > 40 || !byNick.has(t.toLowerCase())) return NodeFilter.FILTER_REJECT;
          const el = n.parentElement;
          if (!el || /^(SCRIPT|STYLE|TITLE|TEXTAREA|INPUT)$/.test(el.tagName)) return NodeFilter.FILTER_REJECT;
          if (el.closest('#faceit-x-root, [data-fx-strip], [data-fx-tip], [data-fx-board], [contenteditable="true"]')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      while (walker.nextNode()) {
        const n = walker.currentNode, k = n.nodeValue.trim().toLowerCase();
        (res.get(k) || res.set(k, []).get(k)).push(n.parentElement);
      }
      return res;
    }

    // a small country flag right before the nickname in FACEIT's own card
    function nickFlag(el, p) {
      if (!p.country) return;
      const prev = el.previousElementSibling;
      if (prev && prev.hasAttribute('data-fx-nickflag')) return;
      const t = document.createElement('span');
      t.innerHTML = L(flagHtml(p.country, ''));
      const img = t.firstElementChild;
      if (!img) return;
      img.setAttribute('data-fx-nickflag', '');
      img.style.cssText = 'display:inline-block;flex:none;width:16px;height:11px;margin-right:6px;border-radius:2px;object-fit:cover;vertical-align:middle;box-shadow:0 0 0 1px rgba(255,255,255,.14)';
      el.before(img);
    }

    function unplace(nick) {
      const prev = placed.get(nick);
      if (!prev) return;
      if (prev.host) {
        prev.host.remove();
        prev.host.removeEventListener('mouseenter', prev.enter);
        prev.host.removeEventListener('mouseleave', prev.leave);
      }
      placed.delete(nick);
    }

    // the room's overview tab: /room/<id> with nothing after it (Statistics etc. live on sub-paths)
    const isOverview = () => /\/room\/[^/]+\/?$/.test(location.pathname);

    function apply() {
      if (!settings.inlineStats || !byNick.size || !isOverview()) { inline.remove(); board.remove(); teamHeads.remove(); return; }
      const found = [];
      for (const [nick, els] of nickNodes()) {
        const p = byNick.get(nick);
        // the roster card is the one that also shows the player's ELO; chat lines etc. don't
        let card = null, nickEl = null;
        for (const el of els) {
          const c = findCard(el);
          if (!c) continue;
          if (p.elo != null && c.textContent.includes(String(p.elo))) { card = c; nickEl = el; break; }
          if (!card) { card = c; nickEl = el; }
        }
        if (!card) continue;
        nickFlag(nickEl, p);
        cards.set(nick, card);
        found.push([nick, p, card]);
      }
      // a horizontal strip of players (not the two roster columns): not our layout, stay out of it
      const tops = found.map(([, , c]) => Math.round(c.getBoundingClientRect().top / 6));
      if (found.length >= 4 && Math.max(...tops.map((v) => tops.filter((x) => x === v).length)) >= 4) { inline.remove(); board.remove(); teamHeads.remove(); return; }
      for (const [nick, p, card] of found) {
        const prev = placed.get(nick);
        if (prev && prev.card === card && (prev.failed || prev.host.isConnected)) {
          // FACEIT's rating came after the widget was drawn: draw it again with the rating
          if (prev.host && (prev.player !== p || prev.frt !== p.frt)) { prev.player = p; prev.frt = p.frt; prev.host.shadowRoot.innerHTML = L(`<style>${CSS}</style>${widget(p)}`); }
          if (prev.host) align(prev);
          continue;
        }
        unplace(nick);

        let host = document.createElement('div');
        host.dataset.fxStrip = nick;
        host.style.cssText = 'all:initial;display:block;box-sizing:border-box;margin:6px 0 12px;flex:none;align-self:flex-start;grid-column:1/-1;';
        host.attachShadow({ mode: 'open' }).innerHTML = L(`<style>${CSS}</style>${widget(p)}`);
        const at = slot(card);
        at.after(host);
        // the card sits in a layout we can't extend downwards: drop the widget
        const cr = card.getBoundingClientRect(), hr = host.getBoundingClientRect();
        if (hr.top < cr.bottom - 4 || cr.width < 160) { host.remove(); host = null; }
        else if (!shown.has(nick)) { shown.add(nick); appear(host); }

        // no detailed card on hover any more (2026-10-21, the user found it unneeded): the widget itself says enough
        const enter = () => {}, leave = () => tip.hide();
        const entry = { card, at, host, enter, leave, failed: !host, player: p, frt: p.frt };
        if (host) {
          // the "⟲ played together" chip: a menu with every shared match (click again — it closes)
          host.addEventListener('click', (e) => {
            // the PRO chip: the player's page on Liquipedia
            const pro = e.composedPath().find((n) => n.classList?.contains('pro'));
            if (pro && p.pro?.p) { e.preventDefault(); e.stopPropagation(); window.open(`https://liquipedia.net/counterstrike/${encodeURIComponent(p.pro.p.replace(/ /g, '_'))}`, '_blank', 'noopener'); return; }
            // the comments chip: read them, and write one in your own match
            const nt = e.composedPath().find((n) => n.classList?.contains('nt'));
            if (nt) {
              e.preventDefault(); e.stopPropagation();
              notesMenu.toggle(p, nt, async () => {
                const r = await noteAsk({ type: 'notes:count', id: p.id });
                p.notes = r?.data | 0;
                if (host?.isConnected) host.shadowRoot.innerHTML = L(`<style>${CSS}</style>${widget(p)}`);
              });
              return;
            }
            const chip = e.composedPath().find((n) => n.classList?.contains('met'));
            if (!chip) return;
            const met = seen.lookup(p, ctx.matchId);
            if (!met) return;
            e.preventDefault(); e.stopPropagation();
            meetMenu.toggle(p, met, chip);
          });
          // double click → your note about this player
          host.addEventListener('dblclick', (e) => {
            if (!settings.notes || p.loading) return;
            e.preventDefault(); tip.hideNow();
            noteBox.open(p, host, () => { if (host?.isConnected) host.shadowRoot.innerHTML = L(`<style>${CSS}</style>${widget(p)}`); });
          });
          align(entry);
        }
        placed.set(nick, entry);
      }
      board.place();
      teamHeads.place(ctx.board);
      vetoHints();
    }

    // ---- veto hints: on FACEIT's own map list (centre column) show how the map suits the left team ----
    function vetoHints() {
      const d = ctx.board, center = board.center();
      const want = settings.vetoHints && d?.advisor?.length && !d.picked && center;
      if (!want) { document.querySelectorAll('[data-fx-veto]').forEach((n) => n.remove()); return; }
      const byLabel = new Map(d.advisor.map((r) => [String(r.label).toLowerCase(), r]));
      const walker = document.createTreeWalker(center, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (byLabel.has(n.nodeValue.trim().toLowerCase()) && !n.parentElement.closest('[data-fx-board],[data-fx-veto],textarea,[contenteditable="true"]')
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
      });
      while (walker.nextNode()) {
        const n = walker.currentNode, r = byLabel.get(n.nodeValue.trim().toLowerCase()), el = n.parentElement;
        const diff = Math.round(r.a.wr * 100) - Math.round(r.b.wr * 100);
        const tag = r.tag ? (r.tag.label === 'Бан' ? 'BAN' : 'PICK') : '';
        const key = diff + tag;
        let host = [...el.children].find((c) => c.dataset?.fxVeto != null);
        if (host && host.dataset.fxVeto === key) continue;
        if (!host) {
          host = document.createElement('span');
          host.style.cssText = 'all:initial;display:inline-flex;vertical-align:middle;margin-left:8px;pointer-events:none;';
          host.attachShadow({ mode: 'open' });
          el.appendChild(host);
        }
        host.dataset.fxVeto = key;
        host.shadowRoot.innerHTML = L(`<style>.v{display:inline-flex;align-items:center;gap:5px;font:700 10px/1 ${MONO};color:#fff;padding:3px 7px;border-radius:99px;
          border:1px solid rgba(255,255,255,.16);background:rgba(10,10,12,.55);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);white-space:nowrap}.v.hi{color:#A3FF3C}.v.lo{color:#FF4D4D}.v i{font:700 9px/1 ${SANS};font-style:normal;letter-spacing:.5px}
          .v.ban{border-color:rgba(255,59,48,.6)}.v.ban i{color:#FF3B30}.v.pick{border-color:#fff}</style>
          <span class="v ${diff < 0 ? 'lo' : diff > 0 ? 'hi' : ''} ${tag.toLowerCase()}" aria-label="${esc(d.colA)} ${pct(r.a.wr)} · ${esc(d.colB)} ${pct(r.b.wr)}">${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${Math.abs(diff)}%${tag ? `<i>${tag === 'BAN' ? T('БАНЬ', 'BAN') : T('БЕРИ', 'PICK')}</i>` : ''}</span>`);
      }
    }

    // same left edge and width as the card itself, so the avatar tile doesn't hang over the widget
    function align({ card, at, host }) {
      const cr = card.getBoundingClientRect(), sr = at.getBoundingClientRect();
      const ml = Math.max(0, Math.round(cr.left - sr.left)) + 'px', w = Math.round(cr.width) + 'px';
      if (host.style.marginLeft !== ml) host.style.marginLeft = ml;
      if (host.style.width !== w) host.style.width = w;
    }

    // ---- Match Dashboard: a compact tabbed widget in the empty centre column between the rosters ----
    const board = (() => {
      let data = null, host = null, dirty = true, tab = null, tabFor = null, below = false, hoisted = null, hoistH = 0, noHoist = false;
      let hov = null, pin = null;   // the "why" row opened by a click (hov: none — opening is by click only)
      // only overflow:hidden/clip really cuts content off; a scroll container (auto/scroll) just scrolls —
      // FACEIT's whole page lives in one, and leaving it would squeeze the rosters
      const clipsContent = (el) => /hidden|clip/.test(getComputedStyle(el).overflowY);
      // is any part of the element cut off by an ancestor that hides overflow?
      // (FACEIT's page scrolls inside its own box, and the boxes around that one hide overflow at screen
      // height — content inside the scroller is not cut off by them, it's just further down: stop there)
      const scrolls = (el) => /auto|scroll/.test(getComputedStyle(el).overflowY);
      function clipped(el) {
        const r = el.getBoundingClientRect();
        for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
          if (scrolls(p)) return false;
          if (!clipsContent(p)) continue;
          if (r.bottom > p.getBoundingClientRect().bottom + 4) return true;
        }
        return false;
      }
      const BOARD_CSS = `:host{all:initial;display:block}
        .wrap{${TOKENS};box-sizing:border-box;color:var(--text);font:500 12px/1.35 ${MONO};font-variant-numeric:tabular-nums;
          ${GLASS};border:1px solid var(--line);border-radius:16px;padding:12px 14px 13px}
        .top{display:flex;align-items:center;gap:8px;margin-bottom:10px}
        .logo{font:700 11px/1 ${PIX};letter-spacing:1px}.logo i{font-style:normal;color:var(--red)}
        .st{font:600 9.5px/1 ${SANS};text-transform:uppercase;color:var(--dim);letter-spacing:.5px;padding:4px 8px;min-width:0;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--line);border-radius:99px;white-space:nowrap}
        .sp{flex:1}
        .ic{width:26px;height:26px;flex:none;border-radius:50%;border:1px solid var(--line);background:transparent;color:var(--dim);cursor:pointer;
          font:600 12px/1 ${MONO};display:grid;place-items:center;padding:0;transition:background .15s,color .15s,border-color .15s}
        .ic:hover{color:#fff;border-color:#3a3a3f}.ic.ok,.ic:active{background:var(--red);border-color:var(--red);color:#fff}
        .tabs{display:flex;gap:2px;border:1px solid var(--line);border-radius:99px;padding:3px;margin-bottom:12px}
        .tabs button{flex:1;border:0;background:transparent;color:var(--dim);font:600 9.5px/1 ${SANS};text-transform:uppercase;letter-spacing:.6px;padding:7px 2px;border-radius:99px;cursor:pointer;white-space:nowrap;transition:background .18s,color .18s}
        .tabs button:hover{color:#fff}
        .tabs button.on{background:#fff;color:#000}
        .fx-study{margin-top:12px;padding:8px 0 2px;border-top:1px solid rgba(255,255,255,.1);font-size:11px}
        .fx-study summary{cursor:pointer;color:var(--text)}
        .fx-study table{width:100%;border-collapse:collapse;margin:6px 0;font-variant-numeric:tabular-nums}
        .fx-study td,.fx-study th{padding:3px 2px;text-align:right;border-bottom:1px solid rgba(255,255,255,.07)}
        .fx-study td:first-child,.fx-study th:first-child{text-align:left}
        .fx-study h4{margin:9px 0 3px;font-size:11px}
        .pane{display:none}.pane.on{display:block}
        .lb{font:600 9.5px/1 ${SANS};color:var(--dim);letter-spacing:.5px;text-transform:uppercase}
        .names{display:flex;justify-content:space-between;gap:8px}
        .tn{font:700 10px/1.2 ${MONO};color:var(--dim);text-transform:uppercase;letter-spacing:.3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:48%}
        .tn em{font-style:normal;color:var(--red)}
        .vs{display:flex;justify-content:space-between;align-items:flex-end;margin-top:6px}
        .big{font:400 28px/1 ${PIX}}
        .big small{font-size:12px;color:var(--dim);margin-left:1px}
        .big.dim{color:#4d4d52}
        /* ШАНС (2026-11-09, "terminal" variant): a status line, the two shares big at the edges over a thin
           ticked rail, the factors as rows with a delta chip, sorted by weight, deciding ones above the minor */
        .cs-st{display:flex;justify-content:space-between;align-items:center;gap:8px;padding-bottom:10px;border-bottom:1px dashed var(--line);font-size:10.5px;color:#cfcfd4}
        .cs-st>span:first-child{min-width:0}
        .cs-st b{color:#fff}.cs-st b.ok{color:var(--good)}.cs-st b.miss{color:var(--red)}
        .cs-rc{margin-left:4px;padding:1px 6px;border:1px solid var(--line);border-radius:99px;font-size:9px;color:var(--dim);cursor:help;white-space:nowrap}
        .cs-eq{flex:none;font:600 9px/1 ${SANS};letter-spacing:.5px;text-transform:uppercase;padding:4px 7px;border:1px dashed #4a4a50;border-radius:99px;color:#ddd;white-space:nowrap}
        .cs-eq.up{border:1px solid var(--good);color:var(--good)}.cs-eq.down{border:1px solid var(--bad);color:var(--bad)}
        .cs-bal{padding:14px 0 4px}
        .cs-nums{display:flex;justify-content:space-between;align-items:flex-end}
        .cs-n{font:400 38px/.9 ${PIX};letter-spacing:-2px;color:#fff}
        .cs-n small{font-size:14px;letter-spacing:0;margin-left:2px;color:inherit}
        .cs-n.a{color:var(--good)}.cs-n.b{color:var(--bad)}
        .cs-who{display:flex;justify-content:space-between;gap:8px;margin:7px 0 9px}
        .cs-who .lb{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:48%}
        .cs-rail{position:relative;height:34px}
        .cs-lead{position:absolute;top:0;bottom:12px;border-radius:5px;opacity:.55;background-size:6px 6px}
        .cs-lead.l{left:0;background-image:radial-gradient(var(--good) .9px,transparent 1.2px);-webkit-mask:linear-gradient(270deg,transparent,#000 30%);mask:linear-gradient(270deg,transparent,#000 30%)}
        .cs-lead.r{right:0;background-image:radial-gradient(var(--bad) .9px,transparent 1.2px);-webkit-mask:linear-gradient(90deg,transparent,#000 30%);mask:linear-gradient(90deg,transparent,#000 30%)}
        .cs-ln{position:absolute;left:0;right:0;top:11px;height:1px;background:#3a3a40}
        .cs-tk{position:absolute;left:0;right:0;top:7px;height:9px;background:repeating-linear-gradient(90deg,#3a3a40 0 1px,transparent 1px 10%)}
        .cs-mid{position:absolute;left:50%;top:3px;width:1px;height:17px;background:#77777d}
        .cs-mk{position:absolute;top:0;width:2px;height:23px;background:#fff;transform:translateX(-1px);transition:left .7s cubic-bezier(.2,.8,.2,1)}
        .cs-mk::after{content:"";position:absolute;left:-4px;top:-5px;border:5px solid transparent;border-top-color:#fff}
        .cs-lab{position:absolute;top:26px;left:0;right:0;display:flex;justify-content:space-between;font-size:8.5px;color:#55555a}
        .cs-sec{display:flex;align-items:center;gap:8px;margin:12px 0 2px}
        .cs-sec hr{flex:1;margin:0;border:0;border-top:1px dashed #2c2c31}
        .wy.cs{border-bottom:1px solid #1a1a1d}
        .cs-rh{display:grid;grid-template-columns:46px minmax(0,1fr) 54px 6px;align-items:center;gap:9px;padding:8px 0}
        .cs-chip{font:800 10.5px/1 ${MONO};padding:5px 0;border-radius:6px;text-align:center;border:1px solid currentColor;white-space:nowrap}
        .cs-chip.a{color:var(--good)}.cs-chip.b{color:var(--bad)}
        .cs-chip.f.a{background:var(--good);border-color:var(--good);color:#000}.cs-chip.f.b{background:var(--bad);border-color:var(--bad);color:#000}
        .cs-t{min-width:0;font-size:11px;color:#e4e4e8}
        .cs-t span,.cs-t small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .cs-t small{font-size:9px;color:#5d5d62;margin-top:2px}
        .wy.minor .cs-t>span{color:#9a9aa0}
        .cs-sp{display:block;width:54px;height:18px;overflow:visible}
        .cs-ar{width:0;height:0;border:3.5px solid transparent;border-left-color:#5d5d62;border-right-width:0;transition:transform .35s}
        .wy.open .cs-ar{transform:rotate(90deg);border-left-color:#fff}
        .wy:not(.has) .cs-ar{visibility:hidden}
        .grow .wy.cs{animation:fx-csin .5s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--r,0) * 40ms)}
        @keyframes fx-csin{from{opacity:0;transform:translateY(4px)}}
        @media (prefers-reduced-motion:reduce){.grow .wy.cs{animation:none}.cs-mk{transition:none}}
        .kv{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
        .kv div{border:1px solid var(--line);border-radius:10px;padding:7px 8px;min-width:0}
        .kv b{display:block;font-size:12.5px;font-weight:700;margin-top:6px;white-space:nowrap}
        .kv em{display:block;font-style:normal;font-size:11px;color:#5d5d62;margin-top:2px;white-space:nowrap}
        .fx{display:grid;grid-template-columns:minmax(0,1fr) 71px 36px;align-items:center;gap:8px;margin-top:9px;font-size:11px;color:#cfcfd4}
        .fx span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .fx b{text-align:right;color:#fff;font-size:11px}
        .fx.dim,.fx.dim b{color:var(--dim)}
        .wh{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-top:2px;padding-top:10px;border-top:1px dashed var(--line)}
        .wh em{font:500 10px/1 ${MONO};font-style:normal;color:#5d5d62;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .fx.why{grid-template-columns:minmax(0,1fr) 92px 34px;margin-top:8px}
        .fx.why b.hi{color:var(--good)}.fx.why b.lo{color:var(--bad)}
        .fx .wb{position:relative;overflow:visible;height:6px;border-radius:3px;background:#1c1c20}
        .wb::after{content:"";position:absolute;left:50%;top:-3px;bottom:-3px;width:1px;background:#3a3a3f}
        .wb i{position:absolute;top:0;bottom:0;border-radius:3px}
        .wb i.a{background:var(--good)}.wb i.b{background:var(--bad)}
        /* the bars grow out of the centre line when the pane opens (fill) */
        .wb i.a{transform-origin:right}.wb i.b{transform-origin:left}
        .grow .wb i{animation:fx-wgrow .9s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--r,0) * 90ms)}
        @keyframes fx-wgrow{from{transform:scaleX(0)}}
        /* a row's details: it opens downwards, the players slide in one by one, their bars grow */
        .wy{border-radius:8px;margin:0 -6px;padding:0 6px;transition:background .4s}
        .wy.has{cursor:pointer}
        .wy.has .fx.why span::after{content:"";display:inline-block;width:0;height:0;margin-left:6px;vertical-align:1px;border:3px solid transparent;border-left-color:#5d5d62;border-right-width:0;transition:transform .45s}
        .wy.open{background:rgba(255,255,255,.035)}
        .wy.open .fx.why span::after{transform:rotate(90deg);border-left-color:#fff}
        .wd{display:grid;grid-template-rows:0fr;transition:grid-template-rows .5s cubic-bezier(.2,.8,.2,1)}
        .wd>div{overflow:hidden;min-height:0}
        .wy.open .wd{grid-template-rows:1fr}
        .wu{display:flex;justify-content:space-between;gap:8px;padding:9px 2px 0;font:600 9px/1 ${SANS};letter-spacing:.5px;text-transform:uppercase;color:#5d5d62}
        .wu b{color:#cfcfd4;font-weight:400}
        .wg{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:7px 0 9px}
        .wc{min-width:0;padding:8px 9px 9px;border:1px solid #1f1f23;border-radius:9px;background:rgba(255,255,255,.02)}
        .wt{display:flex;justify-content:space-between;gap:6px;padding-bottom:5px;margin-bottom:2px;border-bottom:1px dashed var(--line);font:600 9px/1 ${SANS};letter-spacing:.5px;text-transform:uppercase;color:var(--dim)}
        .wt span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wt b{color:#fff;font-weight:400;font-size:9px}
        .wp{margin-top:8px;opacity:0;transform:translateY(5px);transition:opacity .4s,transform .45s cubic-bezier(.2,.8,.2,1);transition-delay:0s}
        .wy.open .wp{opacity:1;transform:none;}.wy.open .wp.no{opacity:.4}.wy.open .wp{transition-delay:calc(var(--i) * 45ms + 100ms)}
        .wp div{display:flex;justify-content:space-between;gap:6px;font-size:10px;color:#cfcfd4}
        .wp>div{align-items:center}.wp span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.wp b{color:#fff;font-size:10px;font-weight:700;white-space:nowrap;padding:2px 6px;border-radius:99px;background:rgba(255,255,255,.05);font-variant-numeric:tabular-nums}
        .wp u{display:block;height:2px;margin-top:4px;border-radius:2px;background:#232327;text-decoration:none;overflow:hidden}
        .wp u i{display:block;height:100%;width:0;border-radius:2px;background:#6a6a70;transition:width .8s cubic-bezier(.2,.8,.2,1);transition-delay:0s}
        .wp u i.a{background:var(--good)}.wp u i.b{background:var(--bad)}.wp b.a{color:var(--good);background:rgba(163,255,60,.1)}.wp b.b{color:var(--bad);background:rgba(255,77,77,.1)}.wt b.a{color:var(--good)}.wt b.b{color:var(--bad)}
        .wy.open .wp u i{width:var(--w);transition-delay:calc(var(--i) * 45ms + 220ms)}
        .wp em{display:block;margin-top:3px;font-style:normal;font-size:8.5px;color:#5d5d62;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .wy.now .wd,.wy.now .wp,.wy.now .wp u i{transition:none!important}
        @media (prefers-reduced-motion:reduce){.wd,.wp,.wp u i{transition:none!important}.grow .wb i{animation:none}}
        .adv{display:flex;align-items:center;justify-content:center;gap:2px}
        .adv u{width:5px;height:10px;border-radius:2px;background:#2a2a2e}
        .adv u.a{background:var(--good)}.adv u.b{background:var(--bad)}
        .adv s{width:1px;height:10px;background:#3a3a3f;margin:0 3px}
        .res{display:flex;align-items:center;gap:6px;margin-top:12px;padding-top:10px;border-top:1px dashed var(--line);font-size:11px;color:#cfcfd4}
        .res::before{content:"";width:6px;height:6px;border-radius:50%;background:#4a4a4f;flex:none}
        .res.ok::before{background:#fff}.res.miss::before{background:var(--red)}
        .res.top{margin:0 0 10px;padding:0 0 9px;border-top:0;border-bottom:1px dashed var(--line)}
        .res .rc{margin-left:6px;padding:1px 6px;border:1px solid var(--line);border-radius:99px;font-size:9.5px;color:var(--dim);cursor:help}
        .res b{color:#fff}.res.miss b.v{color:var(--red)}
        .acc{margin-top:8px;font-size:10.5px;color:#5d5d62}
        .vd{display:flex;align-items:center;gap:6px;margin:0 0 8px;font-size:9.5px;color:#7a7a80}
        .vd b{font:400 6.5px/1 ${PIX};letter-spacing:.6px;text-transform:uppercase;padding:3px 6px;border-radius:99px;border:1px solid #3a3a3f;color:#fff;white-space:nowrap}
        .vd.up b{background:#fff;color:#000;border-color:#fff}
        .vd.down b{border-color:rgba(255,59,48,.6);color:var(--red)}
        .acc b{color:#fff}
        .mh,.mr{display:grid;grid-template-columns:minmax(0,1fr) 34px 71px 34px;gap:6px;align-items:center}
        .mh{padding:0 8px 6px}.mh span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .mh .r,.mr .r{text-align:right}.mh .m{text-align:center}
        .mr{padding:7px 8px;border:1px solid var(--line);border-radius:10px;margin-top:4px}
        .mr.on{border-color:rgba(255,59,48,.65);background:rgba(255,59,48,.05)}
        .nm{min-width:0}
        .mn{display:block;font:700 9.5px/1 ${PIX};letter-spacing:.5px;text-transform:uppercase;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .tg{display:flex;align-items:center;gap:4px;margin-top:4px;font:600 9px/1 ${SANS};letter-spacing:.5px;color:#ddd}
        .tg.ban{color:var(--dim)}
        .tg.play{color:var(--red)}
        .tg.play::after{content:"";width:5px;height:5px;border-radius:50%;background:var(--red);box-shadow:0 0 6px var(--red)}
        .mr .v{font-weight:700;font-size:11.5px;white-space:nowrap}
        .cmp{display:grid;grid-template-columns:1fr 64px 1fr;align-items:center;padding:6px 0;border-top:1px dashed var(--line)}
        .cmp.hd{border-top:0;padding-top:0}
        .cmp i{font:600 9.5px/1 ${SANS};font-style:normal;color:var(--dim);letter-spacing:.8px;text-align:center;text-transform:uppercase;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .cmp b{font-weight:700;font-size:12.5px;white-space:nowrap}.cmp b.r{text-align:right}
        .cmp b small{font-size:9.5px;color:var(--dim);font-weight:500;margin-left:3px}
        .cmp.hd b{font:700 10px/1.2 ${MONO};color:var(--dim);text-transform:uppercase;overflow:hidden;text-overflow:ellipsis}
        .hi{color:var(--good)}
        .lo{color:var(--bad)}
        .note{margin-top:10px;font-size:10.5px;color:#7d7d85}
        .pties{margin-top:10px;padding-top:9px;border-top:1px dashed var(--line)}
        .pty{margin-top:7px;font-size:11px;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .pty .lb{display:block;margin-bottom:3px}
        .pty em{font-style:normal;color:var(--dim)}
        .rh{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin-bottom:10px}
        .rh .res{font:800 15px/1 ${MONO};margin:0;padding:0;border:0;display:inline;color:inherit}
        .rh .res::before{display:none}
        .rc{font:700 10.5px/1 ${MONO};padding:5px 8px;border-radius:99px;border:1px solid var(--line);white-space:nowrap}
        .rc.hi{border-color:rgba(163,255,60,.45)}.rc.lo{border-color:rgba(255,77,77,.5)}
        .rme{display:flex;align-items:baseline;gap:10px;margin:4px 0 10px}
        .rme b{font:800 26px/1 ${MONO}}
        .rme span{font-size:11px;color:var(--dim)}
        .rl{margin:0 0 12px;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:11px;color:#cfcfd4}
        .rl li{position:relative;padding-left:14px}
        .rl li::before{content:"\\25CF";position:absolute;left:0;top:0;width:9px;text-align:center;font-size:7px;line-height:16px;color:#4a4a4f}
        .rl li.hi::before{content:"\\25B2";color:var(--good)}.rl li.lo::before{content:"\\25BC";color:var(--bad)}
        .rb{display:grid;grid-template-columns:minmax(0,1fr) 78px 34px;gap:8px;align-items:center;margin-top:6px;font-size:11px}
        .rb span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#cfcfd4}
        .rb.me span{color:#fff;font-weight:700}
        .rb u{display:block;height:6px;border-radius:99px;background:#2a2a2e;position:relative;text-decoration:none}
        .rb u i{position:absolute;inset:0 auto 0 0;border-radius:99px;background:#e6e6e8}
        .rb.me u i{background:var(--good)}
        .rb b{text-align:right}
        .tg.opp{color:#ffd27a}.tg.opp.keep{color:#9ad4ff}`;

      // two-sided bar: dots grow from the centre toward the side that has the edge (left white, right grey)
      const twoSided = (x, full) => {
        const k = Math.round(Math.min(1, Math.abs(x) / full) * 5);
        const side = (left) => Array.from({ length: 5 }, (_, i) => {
          const on = left ? x > 0 && i >= 5 - k : x < 0 && i < k;
          return `<u class="${on ? (left ? 'a' : 'b') : ''}"></u>`;
        }).join('');
        return `<span class="adv">${side(true)}<s></s>${side(false)}</span>`;
      };
      const COMP_HINT = {
        elo: 'Разница среднего ELO — то, по чему FACEIT подбирает матч',
        own: 'Рейтинг последних матчей против обычного рейтинга самого игрока (не против 1.00), плюс винрейт, рост ELO, перерыв в игре',
        smurf: 'Подозрение на смурфа: игрок сильнее, чем его ELO успел показать',
        party: 'Игроки, которые зашли вместе (пати), играют слаженнее',
        weak: 'Самый слабый игрок тянет команду вниз сильнее, чем видно по среднему',
        star: 'Игрок с ELO заметно выше среднего в лобби тянет матч сильнее, чем видно по среднему ELO команды',
        map: 'Винрейт игроков на этой карте',
        hot: 'Кто играет последние 10 матчей лучше или хуже своего обычного уровня'
      };
      const signed = (pp) => (pp > 0 ? '+' : pp < 0 ? '−' : '±') + Math.abs(pp) + '%';
      const plural = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'матч' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'матча' : 'матчей');

      // the line above the chance: on the left how it ended and whether the forecast got it (a finished
      // match) or what the edge rests on (before / during it); on the right a chip with how big the edge is
      function statusRow(fc, mine, nameA, nameB) {
        const p = fc.p, top = fc.comps.slice().sort((x, y) => Math.abs(y.pp) - Math.abs(x.pp))[0];
        let tone = '', text;
        if (p >= 0.62) { tone = 'up'; text = mine ? 'Явный перевес' : `Перевес: ${nameA}`; }
        else if (p >= 0.54) { tone = 'up'; text = mine ? 'Небольшой перевес' : `Сильнее: ${nameA}`; }
        else if (p > 0.46) text = 'Ровный матч';
        else if (p > 0.38) { tone = 'down'; text = mine ? 'Соперник сильнее' : `Сильнее: ${nameB}`; }
        else { tone = 'down'; text = mine ? 'Тяжёлый матч' : `Перевес: ${nameB}`; }
        const chip = `<span class="cs-eq ${tone}">${esc(text)}</span>`;
        if (fc.finished && typeof fc.aWon === 'boolean') {
          const end = mine ? (fc.aWon ? 'победа' : 'поражение') : `выиграли ${esc(fc.aWon ? nameA : nameB)}`;
          const even = Math.abs(p - 0.5) < 0.03, right = (p >= 0.5) === fc.aWon, pc = Math.round(p * 100);
          // the number shown before the match, or (the room wasn't opened then) one recounted from the stats as they were
          const how = fc.before ? '' : ` <span class="cs-rc" title="Комнату не открывали до матча — шанс пересчитан по статистике, какой она была до игры">пересчитан</span>`;
          const say = even ? 'почти 50/50' : `<b class="${right ? 'ok' : 'miss'}">${right ? 'угадал' : 'ошибся'}</b>`;
          return `<div class="cs-st"><span>Итог: <b>${end}</b> · прогноз ${pc}% — ${say}${how}</span>${chip}</div>`;
        }
        const why = !tone ? 'ни одна сторона заметно не сильнее'
          : top && Math.abs(top.pp) >= 2 ? `главное — ${/^[А-ЯЁA-Z][а-яёa-z]/.test(top.label) ? top.label[0].toLowerCase() + top.label.slice(1) : top.label}` : 'перевес из мелочей';
        const thin = fc.conf != null && fc.conf < 0.7 ? ' · мало данных' : '';
        return `<div class="cs-st"><span>${esc(why + thin)}</span>${chip}</div>`;
      }

      // under a "why" row, on a click: what it is made of, player by player —
      // the K/D on this map against his usual one, the last 24 h, the last 30 matches, ELO… Each team's
      // average on top; the little bars are in proportion to the largest value of the ten
      const f2 = (v) => (v != null && Number.isFinite(v) ? v.toFixed(2) : '—');
      const f0 = (v) => (v != null && Number.isFinite(v) ? String(Math.round(v)) : '—');
      const sgn0 = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v));
      function pieces(key, p, mapKey) {
        const rows = p.recentRows || [], at = p.at || Date.now(), lt = p.lifetime || {}, lm = mapKey ? lt.maps?.[mapKey] : null;
        const of = (rs) => (rs.length ? { n: rs.length, kd: FX.avg(rs.map((r) => r.kd)), adr: FX.avg(rs.map((r) => r.adr)), k: FX.avg(rs.map((r) => r.kills)) } : null);
        const edge = () => FX.playerEdge(p) || {};
        switch (key) {
          case 'map': return lm?.matches ? { x: lm.wr * 100, v: `${Math.round(lm.wr * 100)}%`, s: `${lm.matches} ${plural(lm.matches)}` } : { x: null, v: '—', s: 'не играл' };
          case 'mapkd': return lm?.kd > 0 ? { x: lm.kd, v: f2(lm.kd), s: `обычно ${f2(lt.kd)} · ${lm.matches} ${plural(lm.matches)}` } : { x: null, v: '—', s: 'не играл' };
          case 'd24': case 'day': {
            const t = of(rows.filter((r) => r.date && at - r.date < 864e5 && r.date < at));
            return t ? { x: t.kd, v: f2(t.kd), s: `${t.n} ${plural(t.n)} · ${f0(t.k)} уб. · ADR ${f0(t.adr)}` } : { x: null, v: '—', s: 'не играл' };
          }
          case 'r30': {
            const t = of(rows.slice(0, 30));
            return t ? { x: t.kd, v: f2(t.kd), s: `${t.n} ${plural(t.n)} · ${f0(t.k)} уб. · ADR ${f0(t.adr)}` } : { x: null, v: '—', s: 'нет матчей' };
          }
          case 'under': return lt.kd != null ? { x: lt.kd, v: f2(lt.kd), s: `ADR ${f0(lt.adr)}` } : { x: null, v: '—', s: '' };
          case 'own': case 'form': { const e = edge(); return { x: e.form || 0, d: true, v: `${sgn0(e.form || 0)} ELO`, s: 'игра к своей норме' }; }
          case 'hot': { const e = edge(); return { x: e.hot || 0, d: true, v: `${sgn0(e.hot || 0)} ELO`, s: 'последние 10 матчей' }; }
          case 'smurf': { const e = edge(); return { x: e.smurf || 0, d: true, v: e.smurf ? `${sgn0(e.smurf)} ELO` : '—', s: e.smurf ? 'сильнее своего ELO' : 'не похож' }; }
          // the deep lifetime stats (FACEIT's own counters), as the forecast reads them
          case 'util': { const d = lt.deep; return d?.xm >= 10 ? { x: d.util, v: d.util.toFixed(1), s: `${d.xm} ${plural(d.xm)}` } : { x: null, v: '—', s: 'мало матчей' }; }
          case 'flash': { const d = lt.deep; return d?.xm >= 10 ? { x: d.flashed, v: d.flashed.toFixed(2), s: d.flashOk != null ? `удачных ${Math.round(d.flashOk * 100)}% · ${d.xm} ${plural(d.xm)}` : `${d.xm} ${plural(d.xm)}` } : { x: null, v: '—', s: 'мало матчей' }; }
          case 'entry': { const d = lt.deep; return d?.entryN >= 30 ? { x: d.entry * 100, v: `${Math.round(d.entry * 100)}%`, s: `из ${d.entryN} первых дуэлей` } : { x: null, v: '—', s: 'мало дуэлей' }; }
          case 'clutch': { const d = lt.deep; return d?.clutchN >= 15 ? { x: d.clutch * 100, v: `${Math.round(d.clutch * 100)}%`, s: `из ${d.clutchN} клатчей 1v1–1v2` } : { x: null, v: '—', s: 'мало клатчей' }; }
          case 'awp': { const d = lt.deep; return d?.awp != null && d.xm >= 30 ? { x: d.awp * 100, v: `${Math.round(d.awp * 100)}%`, s: d.awp >= 0.2 ? 'снайпер' : 'убийств с AWP' } : { x: null, v: '—', s: 'мало матчей' }; }
          // losses in a row in the session right before the match (as the forecast's tilt term counts them)
          case 'tilt': {
            let lost = 0;
            for (let i = 0; i < rows.length; i++) {
              const r = rows[i], prev = i ? rows[i - 1].date : at;
              if (!r.date || r.win || prev - r.date > 2 * 3600e3 || r.date >= at) break;
              lost++;
            }
            const x = lost >= 2 ? -20 * Math.min(lost, 6) : 0;
            return { x, d: true, v: lost ? `${lost} ${lost === 1 ? 'поражение' : lost < 5 ? 'поражения' : 'поражений'}` : 'нет', s: lost >= 2 ? `${sgn0(x)} ELO в прогнозе` : 'серии нет' };
          }          case 'ext': { const o = FX.extOne(p, mapKey); return o != null ? { x: o, v: f0(o), s: 'K/D, ADR, убийства, карта, ELO' } : { x: null, v: '—', s: 'нет матчей' }; }
          // the line-up terms: each player against his team's average ELO (filled in by whyMore)
          case 'spread': case 'top': case 'weak': case 'star': return p.elo != null ? { x: p.elo, v: String(p.elo), s: '' } : { x: null, v: '—', s: '' };
          case 'elo': return p.elo != null ? { x: p.elo, v: String(p.elo), s: '' } : { x: null, v: '—', s: '' };
          default: return null;
        }
      }
      // what each row's numbers are, and how they are written
      const UNIT = { map: 'победы на карте', mapkd: 'K/D на карте', d24: 'K/D за 24 часа', day: 'K/D за 24 часа', r30: 'K/D за 30 матчей', under: 'K/D за всё время',
        own: 'ELO к своей норме', form: 'ELO к своей норме', hot: 'ELO за 10 матчей', smurf: 'ELO сверх своего',
        util: 'урон гранатами за раунд', flash: 'ослеплено врагов за раунд', entry: 'выигранные первые дуэли', clutch: 'выигранные клатчи',
        awp: 'доля убийств с AWP', ext: 'оценка игрока у EXT', tilt: 'поражений подряд перед матчем', elo: 'ELO', spread: 'ELO · разброс в команде', top: 'ELO · лучший над средним',
        weak: 'ELO · самый слабый', star: 'ELO' };
      const PCT = ['map', 'entry', 'clutch', 'awp'], DEC2 = ['mapkd', 'd24', 'day', 'r30', 'under', 'flash'];
      const fmt = (key, v) => (v == null ? '—' : PCT.includes(key) ? `${Math.round(v)}%` : DEC2.includes(key) ? f2(v) : key === 'util' ? v.toFixed(1) : f0(v));
      const LINEUP = ['spread', 'top', 'weak', 'star'];
      function whyMore(key) {
        const { fA, fB, picked, mine, nameA, nameB } = data;
        if (!fA || !fB || !pieces(key, fA[0] || {}, picked?.key)) return '';
        // each team best first, the players without the number last
        const sides = [[fA, mine ? 'Мы' : nameA], [fB, mine ? 'Они' : nameB]].map(([T, name]) => ({ name, list: T.map((p) => ({ p, ...pieces(key, p, picked?.key) }))
          .sort((a, b) => (b.x ?? -1e9) - (a.x ?? -1e9)) }));
        const all = sides.flatMap((s) => s.list).filter((r) => r.x != null);
        if (!all.length) return '';
        const lineup = LINEUP.includes(key);
        const div = all.some((r) => r.d), lo = div ? 0 : Math.min(...all.map((r) => r.x)) * 0.8;
        const top = Math.max(1e-9, ...all.map((r) => Math.abs(r.x - lo)));
        const lobby = FX.avg(all.map((r) => r.x)), band = Math.abs(lobby) * 0.02;
        const means = sides.map((s) => FX.avg(s.list.filter((r) => r.x != null).map((r) => r.x)));
        // a line-up term: each player against his own team's average, the team by its spread / best / weakest
        if (lineup) sides.forEach((s, si) => s.list.forEach((r) => { if (r.x != null) { r.g = r.x - means[si]; r.s = `${sgn0(r.g)} к среднему команды`; } }));
        const teamNum = (s, si) => {
          const xs = s.list.filter((r) => r.x != null).map((r) => r.x);
          if (!xs.length) return null;
          if (key === 'spread') return Math.sqrt(FX.avg(xs.map((x) => (x - means[si]) ** 2)));
          if (key === 'top') return Math.max(...xs) - means[si];
          if (key === 'weak') return Math.min(...xs);
          return means[si];
        };
        const nums = sides.map(teamNum);
        // green — better than the lobby's average (of the ten), red — worse; within 2 % of it — neither
        // (a line-up term: above or below the player's own team; a signed one: by its sign)
        const tone = (r) => (r.x == null ? '' : lineup ? (r.g > 0 ? 'a' : r.g < 0 ? 'b' : '') : div ? (r.x > 0 ? 'a' : r.x < 0 ? 'b' : '')
          : r.x > lobby + band ? 'a' : r.x < lobby - band ? 'b' : '');
        let i = 0;
        const col = (s, si) => {
          const n = nums[si], o = nums[1 - si];
          const head = n == null ? '—' : key === 'spread' ? `±${f0(n)}` : key === 'top' ? `+${f0(n)}` : div ? `${sgn0(n)} ELO` : fmt(key, n);
          // the more even team is the better one for "spread"
          const better = key === 'spread' ? n < o : n > o;
          const ht = n == null || o == null || Math.abs(n - o) < 1e-9 ? '' : better ? 'a' : 'b';
          return `<div class="wc"><div class="wt"><span>${esc(s.name)}</span><b class="${ht}">${esc(head)}</b></div>${s.list.map((r) => {
            const w = r.x == null ? 0 : (Math.abs(r.x - lo) / top) * 100, t = tone(r);
            return `<div class="wp${r.x == null ? ' no' : ''}" style="--i:${i++}"><div><span>${esc(r.p.nickname || '?')}</span><b class="${t}">${esc(r.v)}</b></div>`
              + `<u><i class="${t}" style="--w:${w.toFixed(1)}%"></i></u>${r.s ? `<em>${esc(r.s)}</em>` : ''}</div>`;
          }).join('')}</div>`;
        };
        // what the numbers are, and the lobby's average they are coloured against
        const lob = div || lineup ? '' : `ср. лобби <b>${fmt(key, lobby)}</b>`;
        return `<div class="wd"><div><div class="wu"><span>${esc(UNIT[key] || 'ELO')}</span><span>${lob}</span></div><div class="wg">${sides.map(col).join('')}</div></div></div>`;
      }

      // the micro chart at the right of a factor: the ten players, ours on the left, theirs on the right; a
      // bar's height is the player's number for this factor (as in its details), green above the lobby's
      // average (a line-up term: above his team's; a signed one: by its sign), red below. A factor with no
      // per-player numbers gets a small two-sided bar of its pp instead
      function micro(key, pp) {
        const { fA, fB, picked } = data;
        const W = 54, H = 18;
        const flat = () => {
          const w = Math.min(1, Math.abs(pp) / 10) * (W / 2 - 2);
          return `<svg class="cs-sp" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="${W / 2}" x2="${W / 2}" y1="2" y2="${H - 2}" stroke="#3a3a3f"/>`
            + `<rect x="${pp > 0 ? W / 2 - w : W / 2}" y="${H / 2 - 2}" width="${w.toFixed(1)}" height="4" rx="2" fill="${pp > 0 ? 'var(--good)' : 'var(--bad)'}"/></svg>`;
        };
        if (!fA || !fB || !pieces(key, fA[0] || {}, picked?.key)) return flat();
        const teams = [fA.slice(0, 5), fB.slice(0, 5)].map((T) => T.map((p) => pieces(key, p, picked?.key)));
        const xs = teams.flat().map((v) => v?.x).filter((x) => x != null && Number.isFinite(x));
        if (!xs.length) return flat();
        const div = teams.flat().some((v) => v?.d), lineup = LINEUP.includes(key);
        const lo = div ? 0 : Math.min(...xs) * 0.8, top = Math.max(1e-9, ...xs.map((x) => Math.abs(x - lo)));
        const lobby = FX.avg(xs), band = Math.abs(lobby) * 0.02;
        const means = teams.map((T) => FX.avg(T.map((v) => v?.x).filter((x) => x != null)));
        const tone = (x, ti) => (lineup ? (x > means[ti] ? 'var(--good)' : x < means[ti] ? 'var(--bad)' : '#6a6a70')
          : div ? (x > 0 ? 'var(--good)' : x < 0 ? 'var(--bad)' : '#6a6a70')
          : x > lobby + band ? 'var(--good)' : x < lobby - band ? 'var(--bad)' : '#6a6a70');
        const bars = teams.flatMap((T, ti) => T.map((v, i) => {
          const x0 = ti * 28 + i * 5, x = v?.x;
          if (x == null || !Number.isFinite(x)) return `<rect x="${x0}" y="${H - 2}" width="4" height="2" rx="1" fill="#2a2a2e"/>`;
          const h = 2 + (H - 2) * Math.min(1, Math.abs(x - lo) / top);
          return `<rect x="${x0}" y="${(H - h).toFixed(1)}" width="4" height="${h.toFixed(1)}" rx="1" fill="${tone(x, ti)}"/>`;
        })).join('');
        return `<svg class="cs-sp" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="26" x2="26" y1="0" y2="${H}" stroke="#3a3a3f" stroke-dasharray="2 2"/>${bars}</svg>`;
      }

      // why this percentage: every part of the forecast, the strongest first, as a row with a chip of how
      // far it moves the chance on its own (filled — a strong one, 3 % and more), what it counts and for
      // whom, the ten players' micro chart. The deciding ones (2 % and more) above a dashed line, the rest below
      function factors(fc, mine, nameA, nameB) {
        const rows = fc.comps.filter((c) => Math.abs(c.pp) >= 1).sort((x, y) => Math.abs(y.pp) - Math.abs(x.pp));
        if (!rows.length) return '<div class="note">Все факторы почти равны — шансы около 50/50.</div>';
        const who = (pp) => (pp > 0 ? (mine ? 'за нас' : `за ${nameA}`) : (mine ? 'за них' : `за ${nameB}`));
        let i = 0;
        const row = (c, minor) => {
          const more = whyMore(c.key), a = Math.abs(c.pp);
          const sub = who(c.pp) + (UNIT[c.key] ? ` · ${UNIT[c.key]}` : '');
          return `<div class="wy cs${more ? ' has' : ''}${minor ? ' minor' : ''}" data-k="${esc(c.key)}" style="--r:${i++}">`
            + `<div class="cs-rh" aria-label="${esc(COMP_HINT[c.key] || c.label)} — ${esc(who(c.pp))}">`
            + `<span class="cs-chip ${a >= 3 ? 'f ' : ''}${c.pp > 0 ? 'a' : 'b'}">${signed(c.pp)}</span>`
            + `<span class="cs-t"><span>${esc(c.label)}</span><small>${esc(sub)}</small></span>${micro(c.key, c.pp)}<i class="cs-ar"></i></div>${more}</div>`;
        };
        const key = rows.filter((c) => Math.abs(c.pp) >= 2), minor = rows.filter((c) => Math.abs(c.pp) < 2);
        const sec = (label, n) => `<div class="cs-sec"><span class="lb">${label}</span><hr><span class="lb">${n}</span></div>`;
        return (key.length ? sec('Решающие · ≥2%', key.length) + key.map((c) => row(c, false)).join('') : '')
          + (minor.length ? sec('Второстепенные · &lt;2%', minor.length) + minor.map((c) => row(c, true)).join('') : '')
          + `<div class="note">Чип — насколько фактор сам по себе сдвигает шанс от 50% (залитый — от 3%). Справа — 10 игроков: слева ${mine ? 'наши' : esc(nameA)}, справа ${mine ? 'их' : esc(nameB)}, высота — значение фактора. Нажмите на строку — подробно по игрокам.</div>`;
      }

      // your finished match: the result, your game against your own usual one, who carried, the forecast
      function recapPane() {
        const r = data.recap;
        const sg = (v, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;
        const even = Math.abs(r.p - 0.5) < 0.05, right = (r.p >= 0.5) === r.win;
        // how close it was, by the score: a 11:13 miss is a coin toss, a 3:13 one a real miss
        const [sa, sb] = String(r.score || '').split(':').map(Number);
        const margin = Number.isFinite(sa) && Number.isFinite(sb) ? Math.abs(sa - sb) : null;
        const by = margin == null ? '' : margin <= 3 ? 'close' : margin >= 6 ? 'clear' : '';
        const pTxt = `прогноз ${Math.round(r.p * 100)}%`;
        const fcText = even ? `${pTxt} — равный матч${by === 'close' ? ', так и вышло' : by === 'clear' ? ', но вышло без борьбы' : ''}`
          : right ? `${pTxt} — сбылся${by === 'close' ? ', но на грани' : by === 'clear' ? ' уверенно' : ''}`
          : `${pTxt} — не сбылся${by === 'close' ? ', но матч был равным — почти угадал' : by === 'clear' ? ' — настоящий промах' : ''}`;
        const lines = [];
        if (r.diff != null) {
          const d = r.diff;
          lines.push(`<li class="${d >= 0.05 ? 'hi' : d <= -0.05 ? 'lo' : ''}">${Math.abs(d) < 0.05 ? 'На своём обычном уровне' : d > 0 ? `Лучше своей нормы на ${d.toFixed(2)}` : `Хуже своей нормы на ${(-d).toFixed(2)}`}${r.best >= 5 ? ` — лучший матч за последние ${r.best + 1}` : r.worst >= 5 ? ` — худший за последние ${r.worst + 1}` : ''}</li>`);
        }
        if (r.adr != null && r.adr0 != null) { const d = r.adr - r.adr0; lines.push(`<li class="${d >= 8 ? 'hi' : d <= -8 ? 'lo' : ''}">ADR ${Math.round(r.adr)} — обычно ${Math.round(r.adr0)}</li>`); }
        if (r.kd != null && r.kd0 != null) { const d = r.kd - r.kd0; lines.push(`<li class="${d >= 0.15 ? 'hi' : d <= -0.15 ? 'lo' : ''}">K/D ${r.kd.toFixed(2)} — обычно ${r.kd0.toFixed(2)}</li>`); }
        const top = Math.max(1.6, ...r.team.map((x) => x.rt));
        const bars = r.team.map((x) => `<div class="rb ${x.me ? 'me' : ''}"><span>${esc(x.nick)}</span><u><i style="width:${Math.max(4, Math.min(100, (x.rt / top) * 100)).toFixed(0)}%"></i></u><b>${x.rt.toFixed(2)}</b></div>`).join('');
        return `<div class="pane ${tab === 'recap' ? 'on' : ''}" data-pane="recap">
          <div class="rh"><span class="res ${r.win ? 'hi' : 'lo'}">${r.win ? 'ПОБЕДА' : 'ПОРАЖЕНИЕ'}${r.score ? ' ' + esc(r.score) : ''}</span>
            ${r.map ? `<span class="rc">${esc(r.map)}</span>` : ''}
            ${r.delta != null ? `<span class="rc ${r.delta > 0 ? 'hi' : 'lo'}">${sg(r.delta)} ELO</span>` : ''}</div>
          <div class="lb">Ваш рейтинг</div>
          <div class="rme"><b class="${r.diff != null ? (r.diff >= 0.05 ? 'hi' : r.diff <= -0.05 ? 'lo' : '') : ''}">${r.rt != null ? r.rt.toFixed(2) : '—'}</b>${r.norm != null ? `<span>обычно ${r.norm.toFixed(2)}</span>` : ''}</div>
          ${lines.length ? `<ul class="rl">${lines.join('')}</ul>` : ''}
          <div class="lb">Кто вытащил</div>
          ${bars}
          <div class="res ${even ? '' : right ? 'ok' : 'miss'}"><span><b class="v">${fcText}</b></span></div>
          <div class="note">${r.faceit
            ? `Рейтинг FACEIT — тот же, что в таблице матча.${r.faceitNorm ? ` «Обычно» — ваши ${r.n} ${plural(r.n)} до этого.` : ' У прошлых матчей его мало, поэтому «лучше / хуже нормы» — по нашей оценке.'}`
            : `Рейтинга FACEIT пока нет — это наша оценка из K/D/A, ADR и раундов (расходится с ним на ~0.07). «Обычно» — ваши ${r.n} ${plural(r.n)} до этого.`}</div>
        </div>`;
      }

      // the chance: the two shares big at the edges, a thin rail with a tick every 10 % and a marker at
      // ours, the leading side's part of the rail dotted in its colour (ours green, theirs red)
      function balance(pA, a, b) {
        const pB = 100 - pA, lead = pA > 50 ? 'a' : pA < 50 ? 'b' : '';
        const dots = lead === 'a' ? `<div class="cs-lead l" style="right:${pB}%"></div>` : lead === 'b' ? `<div class="cs-lead r" style="left:${pA}%"></div>` : '';
        return `<div class="cs-bal" role="img" aria-label="${esc(a)} ${pA}%, ${esc(b)} ${pB}%">
          <div class="cs-nums"><span class="cs-n ${lead === 'a' ? 'a' : ''}" data-to="${pA}">${pA}<small>%</small></span><span class="cs-n ${lead === 'b' ? 'b' : ''}" data-to="${pB}">${pB}<small>%</small></span></div>
          <div class="cs-who"><span class="lb">${esc(a)}${lead === 'a' ? ' · впереди' : ''}</span><span class="lb">${esc(b)}${lead === 'b' ? ' · впереди' : ''}</span></div>
          <div class="cs-rail">${dots}<div class="cs-ln"></div><div class="cs-tk"></div><div class="cs-mid"></div><div class="cs-mk" data-to="${pA}" style="left:${pA}%"></div>
            <div class="cs-lab"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div></div>
        </div>`;
      }

      function studyPane() {
        const s = window.FXForecastStudy.summary();
        const label = T('Проверка прогнозов', 'Forecast track record');
        if (!s.total) return `<details class="fx-study"><summary>${label}</summary><div class="note">${T('Ждём результаты матчей, открытых до старта после выбора карты.', 'Waiting for results from rooms viewed after the map pick and before the start.')}${s.waiting ? ` · ${T('в ожидании', 'pending')} ${s.waiting}` : ''}</div></details>`;
        const stats = (name, m) => `<tr><td>${name}</td><td>${m.n}</td><td>${pct(m.accuracy, 1)}</td><td>${m.brier.toFixed(3)}</td><td>${m.loss.toFixed(3)}</td></tr>`;
        const exact = T('Точная', 'Exact');
        const table = (rows) => `<table><thead><tr><th>${T('Модель', 'Model')}</th><th>N</th><th>${T('Угадано', 'Correct')}</th><th>Brier</th><th>Log loss</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
        const variants = [
          [T('Калибровка', 'Calibration'), s.calibrated],
          [T('Поправка на соперников', 'Opponent adjustment'), s.adjusted]
        ].filter(([, v]) => v.variant).map(([name, v]) => `<h4>${name}</h4>${table([stats(exact, v.exact), stats(name, v.variant)])}`).join('');
        const bins = s.calibration.map((b) => `<tr><td>${pct(b.from)}–${pct(b.to)}</td><td>${b.n}</td><td>${pct(b.predicted, 1)}</td><td>${pct(b.actual, 1)}</td></tr>`).join('');
        return `<details class="fx-study"><summary>${label} · ${s.total}</summary>
          ${table([stats(exact, s.all.exact), stats(T('Только ELO', 'ELO only'), s.all.elo)])}
          ${s.paired.faceit ? `<h4>${T('Матчи с прогнозом FACEIT', 'Matches with a FACEIT prediction')}</h4>${table([stats(exact, s.paired.exact), stats(T('Только ELO', 'ELO only'), s.paired.elo), stats('FACEIT', s.paired.faceit)])}` : ''}
          <h4>${T('Как часто выигрывает фаворит', 'How often the favorite wins')}</h4>
          <table><thead><tr><th>${T('Диапазон', 'Range')}</th><th>N</th><th>${T('Прогноз', 'Forecast')}</th><th>${T('По факту', 'Actual')}</th></tr></thead><tbody>${bins}</tbody></table>
          ${variants}
          ${!s.adjusted.variant ? `<div class="note">${T('Матчей с данными о соперниках', 'Matches with opponent data')} · ${s.difficulty}. ${T('Для подбора поправки нужно 80 предыдущих результатов.', 'The adjustment is fitted after 80 earlier results.')}</div>` : ''}
        </details>`;
      }

      function winPane() {
        const { nameA, nameB, mine, fc } = data;
        const pA = Math.round(fc.p * 100);
        return `<div class="pane ${tab === 'win' ? 'on' : ''}" data-pane="win">
          ${statusRow(fc, mine, nameA, nameB)}
          ${balance(pA, mine ? 'Мы' : nameA, mine ? 'Они' : nameB)}
          ${factors(fc, mine, nameA, nameB)}
          ${studyPane()}
        </div>`;
      }

      function mapsPane() {
        const { advisor, picked, colA, colB } = data;
        if (!advisor.length) return `<div class="pane ${tab === 'maps' ? 'on' : ''}" data-pane="maps"><div class="note">Мап-пул ещё не известен.</div></div>`;
        return `<div class="pane ${tab === 'maps' ? 'on' : ''}" data-pane="maps">
          <div class="mh lb"><span>Карта</span><span>${esc(colA)}</span><span class="m">перевес</span><span class="r">${esc(colB)}</span></div>
          ${advisor.map((r) => {
            const isPick = picked && r.map === picked.key;
            const opp = !isPick && data.oppVeto?.[r.map];
            const tag = (isPick ? `<span class="tg play">${T('ИГРАЕМ', 'PLAYING')}</span>`
              : r.tag ? `<span class="tg ${r.tag.label === 'Бан' ? 'ban' : ''}">${r.tag.label === 'Бан' ? T('БАНЬ', 'BAN') : T('БЕРИ', 'PICK')}</span>` : '')
              + (opp ? `<span class="tg opp ${opp === 'keep' ? 'keep' : ''}">${opp === 'keep' ? 'ИХ КАРТА' : 'ИХ БАН?'}</span>` : '');
            return `<div class="mr ${isPick ? 'on' : ''}">
              <span class="nm"><span class="mn">${esc(r.label)}</span>${tag}</span>
              <span class="v" aria-label="${r.a.matches} матчей на всех · ${r.a.unplayed} мало играли">${pct(r.a.wr)}</span>
              ${twoSided(r.adv, 0.125)}
              <span class="v r" aria-label="${r.b.matches} матчей на всех · ${r.b.unplayed} мало играли">${pct(r.b.wr)}</span>
            </div>`;
          }).join('')}
          <div class="note">% побед команды на карте (с поправкой на малую выборку). Наведите на число — сколько матчей сыграно.${data.oppVeto && Object.keys(data.oppVeto).length ? ' «ИХ БАН?» — карты, которые соперники играют реже всего (обычно их и банят), «ИХ КАРТА» — которые играют чаще всего.' : ''}</div>
        </div>`;
      }

      function teamsPane() {
        const { A, B, nameA, nameB } = data;
        const av = (T, k) => FX.avg(T.map((p) => p.recent[k]));
        const ta = mapInfo ? FX.teamMapScore(A, mapInfo.key) : null, tb = mapInfo ? FX.teamMapScore(B, mapInfo.key) : null;
        const rows = [
          ['ELO', FX.avg(A.map((p) => p.elo)), FX.avg(B.map((p) => p.elo)), (v) => Math.round(v)],
          ['K/D', av(A, 'kd'), av(B, 'kd'), (v) => v.toFixed(2)],
          ['ADR', av(A, 'adr'), av(B, 'adr'), (v) => v.toFixed(0)],
          ['HS%', av(A, 'hs'), av(B, 'hs'), (v) => v.toFixed(0) + '%'],
          [T('Победы', 'Win%'), av(A, 'wr'), av(B, 'wr'), (v) => Math.round(v * 100) + '%'],
          [T('Рейтинг', 'Rating'), av(A, 'rating'), av(B, 'rating'), (v) => v.toFixed(2)]
        ];
        if (ta && tb) rows.push([mapInfo.label, ta.rawWr, tb.rawWr, (v) => Math.round(v * 100) + '%']);
        const val = (v, fmtV) => (v == null || !Number.isFinite(v) ? '—' : fmtV(v));
        return `<div class="pane ${tab === 'teams' ? 'on' : ''}" data-pane="teams">
          <div class="cmp hd"><b>${esc(nameA)}</b><i></i><b class="r">${esc(nameB)}</b></div>
          ${rows.map(([label, a, b, fmtV]) => {
            const ok = a != null && b != null && Number.isFinite(a) && Number.isFinite(b) && fmtV(a) !== fmtV(b);
            const ca = ok ? (a > b ? 'hi' : 'lo') : '', cb = ok ? (b > a ? 'hi' : 'lo') : '';
            return `<div class="cmp"><b class="${ca}">${val(a, fmtV)}</b><i>${esc(label)}</i><b class="r ${cb}">${val(b, fmtV)}</b></div>`;
          }).join('')}
          ${settings.stacks ? partiesHtml() : ''}
          <div class="note">Средние за последние ${data.n} матчей · <span class="hi">зелёный</span> — лучше соперника</div>
        </div>`;
      }

      function partiesHtml() {
        const line = (name, groups) => groups.map((g) => `<div class="pty"><span class="lb">${esc(name)}</span>◆ ${g.players.map((p) => esc(p.nickname)).join(' + ')} <em>· ${g.shared} общих</em></div>`).join('');
        const html = line(data.nameA, data.stacksA || []) + line(data.nameB, data.stacksB || []);
        return html ? `<div class="pties"><div class="lb">Пати (играют вместе)</div>${html}</div>` : '';
      }

      // FACEIT's state of the match, in words
      const STATE = { VOTING: ['Идёт вето', 'Veto'], CAPTAIN_PICK: ['Выбор игроков', 'Captains pick'], CHECK_IN: ['Подтверждение', 'Check-in'], CONFIGURING: ['Запуск сервера', 'Server starting'],
        READY: ['Сервер готов', 'Server ready'], ONGOING: ['Идёт матч', 'Live'], FINISHED: ['Матч завершён', 'Finished'], CANCELLED: ['Отменён', 'Cancelled'], ABORTED: ['Отменён', 'Cancelled'],
        SCHEDULED: ['Запланирован', 'Scheduled'], SUBSTITUTION: ['Замена игрока', 'Substitution'], MANUAL_RESULT: ['Ждём результат', 'Awaiting result'] };
      const stateText = (s) => { const w = STATE[String(s).toUpperCase()]; return w ? T(w[0], w[1]) : String(s); };
      function html() {
        const { status, matchId } = data;
        if (tabFor !== matchId) { tabFor = matchId; tab = data.recap ? 'recap' : /^VOTING$/i.test(String(status)) ? 'maps' : 'win'; }
        if (tab === 'recap' && !data.recap) tab = 'win';
        const t = (k, label) => `<button class="${tab === k ? 'on' : ''}" data-tab="${k}">${label}</button>`;
        return `<style>${BOARD_CSS}</style><div class="wrap">
          <div class="top"><span class="logo">FACEIT<i>X</i></span>${status ? `<span class="st">${esc(stateText(status))}</span>` : ''}<span class="sp"></span>
            <button class="ic" data-copy aria-label="Скопировать отчёт по матчу">⧉</button></div>
          <div class="tabs">${data.recap ? t('recap', 'ИТОГ') : ''}${t('win', 'ШАНС')}${t('maps', 'КАРТЫ')}${t('teams', 'КОМАНДЫ')}</div>
          ${data.recap ? recapPane() : ''}${winPane()}${mapsPane()}${teamsPane()}
        </div>`;
      }

      // Where the dashboard goes. FACEIT's room is three columns: roster | centre (server, map, buttons) | roster.
      // The centre column is the child of the rosters' common box that sits between the two roster columns;
      // if there is none (other layout), fall back to a narrow block centred below the rosters.
      function anchor() {
        const first = (T) => T.map((p) => cards.get(String(p.nickname).toLowerCase())).find((c) => c && c.isConnected);
        const ca = first(data.A), cb = first(data.B);
        if (!ca || !cb) return null;
        let box = ca;
        while (box && !box.contains(cb)) box = box.parentElement;
        if (!box || box === document.body || box === document.documentElement) return null;
        if (!below) {
          const kids = [...box.children];
          const ia = kids.findIndex((k) => k.contains(ca)), ib = kids.findIndex((k) => k.contains(cb));
          if (ia >= 0 && ib >= 0 && Math.abs(ia - ib) >= 2) {
            const mid = kids.slice(Math.min(ia, ib) + 1, Math.max(ia, ib))
              .filter((k) => k.dataset?.fxBoard == null && k.offsetWidth >= 220)
              .sort((x, y) => y.offsetWidth - x.offsetWidth)[0];
            if (mid) return { el: mid, center: true };
          }
        }
        while (box.parentElement && box.parentElement !== document.body && isRow(box.parentElement)) box = box.parentElement;
        // don't land inside a box that clips its content (the dashboard would be cut off at the bottom)
        while (box.parentElement && box.parentElement !== document.body && clipsContent(box.parentElement)) box = box.parentElement;
        if (hoisted?.isConnected && hoisted.contains(box)) box = hoisted;
        return { el: box, center: false };
      }

      // the chance bar slides from 50/50 to the forecast and the numbers inside it run alongside
      function fill(pane) {
        const mk = pane?.querySelector('.cs-mk');
        if (!mk) return;
        const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
        // the factor rows come in one after another
        if (!still) { pane.classList.remove('grow'); void pane.offsetWidth; pane.classList.add('grow'); }
        // the marker: from 50 to the forecast
        if (!still) {
          mk.style.transition = 'none'; mk.style.left = '50%';
          void mk.offsetWidth;
          mk.style.transition = ''; mk.style.left = `${mk.dataset.to}%`;
        }
        const nums = [...pane.querySelectorAll('.cs-n[data-to]')];
        if (!nums.length || still) return;
        const t0 = performance.now(), dur = 600;
        const step = (t) => {
          const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
          for (const el of nums) if (el.firstChild) el.firstChild.nodeValue = String(Math.round(50 + (+el.dataset.to - 50) * e));
          if (k < 1) requestAnimationFrame(step);
        };
        step(t0); // start from 50 right away, no flash of the final number
      }

      // the open "why" row: the one clicked (a click again closes it); `now` — after a redraw, open at once
      function setOpen(root, now) {
        if (!root) return;
        const ws = [...root.querySelectorAll('.wy.has')];
        for (const w of ws) {
          const on = w.dataset.k === hov || w.dataset.k === pin;
          if (now && on) w.classList.add('now');
          w.classList.toggle('open', on);
        }
        if (now) requestAnimationFrame(() => requestAnimationFrame(() => ws.forEach((w) => w.classList.remove('now'))));
      }

      async function onClick(e) {
        const wy = e.target.closest('.wy.has');
        if (wy) { pin = pin === wy.dataset.k ? null : wy.dataset.k; setOpen(host.shadowRoot); return; }
        const tb = e.target.closest('[data-tab]');
        if (tb) {
          if (tab === tb.dataset.tab) return;
          tab = host.__tab = tb.dataset.tab;
          const root = host.shadowRoot;
          root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === tb));
          root.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
          appear(root.querySelector('.pane.on'));
          fill(root.querySelector('.pane.on'));
          host.__html = null; // the stored markup has the old tab selected
          return;
        }
        const btn = e.target.closest('[data-copy]');
        if (!btn || !lastReport) return;
        try {
          await navigator.clipboard.writeText(L(lastReport));
          btn.classList.add('ok'); btn.textContent = L('✓');
          setTimeout(() => { btn.classList.remove('ok'); btn.textContent = L('⧉'); }, 1200);
        } catch { /* clipboard blocked */ }
      }

      return {
        update(d) { data = d && d.A && d.B ? d : null; dirty = true; },
        place() {
          if (!data) return this.remove();
          // the centre column may be narrow only for a moment (page still loading): try it again later
          if (below && Date.now() - below > 4000) below = false;
          const at = anchor();
          if (!at) return;
          const ok = host && host.isConnected && (at.center ? host.parentElement === at.el : host.previousElementSibling === at.el);
          if (!ok) {
            if (host) host.remove();
            host = document.createElement('div');
            host.dataset.fxBoard = '';
            host.style.cssText = 'all:initial;display:block;box-sizing:border-box;width:100%;' +
              (at.center ? 'margin:16px 0 0;align-self:stretch;' : 'max-width:360px;margin:18px auto 12px;');
            const sr = host.attachShadow({ mode: 'open' });
            sr.addEventListener('click', onClick);
            hov = pin = null;
            if (at.center) at.el.appendChild(host); else at.el.after(host);
            appear(host);
            dirty = true;
          }
          if (dirty) {
            const h = html();
            dirty = false;
            // fresh numbers redraw quietly; only a switched tab (or the first draw) gets the soft fade
            if (host.__html !== h) {
              const switched = host.__tab !== tab;
              const studyOpen = host.shadowRoot.querySelector('.fx-study')?.open;
              host.shadowRoot.innerHTML = L(h);
              if (studyOpen) host.shadowRoot.querySelector('.fx-study').open = true;
              host.__html = h; host.__tab = tab;
              setOpen(host.shadowRoot, true);   // a row that was open stays open through fresh numbers
              if (switched) {
                appear(host.shadowRoot.querySelector('.pane.on'));
                fill(host.shadowRoot.querySelector('.pane.on')); // the chance fills up once, not on every refresh
              }
            }
          }
          // the centre column turned out to be clipped or too narrow: use the block below the rosters instead
          if (at.center && !below) {
            const r = host.getBoundingClientRect();
            if (r.width < 220 || r.height < 40 || clipped(host)) { below = Date.now(); host.remove(); host = null; return this.place(); }
          }
          // below the rosters but still cut off by some ancestor: hoist it out of that ancestor, next to it
          if (!at.center && !noHoist && !hoisted && clipped(host)) {
            let p = host.parentElement;
            while (p && p.parentElement && p.parentElement !== document.body && !clipsContent(p)) p = p.parentElement;
            while (p && p.parentElement && p.parentElement !== document.body && clipsContent(p)) p = p.parentElement;
            if (p && p !== host.parentElement) { hoisted = p; hoistH = p.getBoundingClientRect().height; host.remove(); host = null; return this.place(); }
          }
          // never at FACEIT's expense: if the box we stepped out of got squeezed by us, go back inside it
          if (hoisted && at.el === hoisted && hoisted.getBoundingClientRect().height < hoistH - 2) {
            hoisted = null; noHoist = true; host.remove(); host = null; return this.place();
          }
        },
        remove() { if (host) host.remove(); host = null; below = false; hoisted = null; noHoist = false; },
        // FACEIT's centre column (where the veto list lives), if the dashboard found one
        center() { return host?.isConnected && !below ? host.parentElement : null; }
      };
    })();

    // ---- team heads: average ELO and skill level of each team, above its roster column ----
    // The level icon is FACEIT's own: its SkillIcon <svg> is copied from a player card on the page (all ten
    // digits and the ring are inside it) and switched to the team's level. If the page has none yet, a plain ring is drawn.
    const teamHeads = (() => {
      const LEVELS = [[1, 100, 500], [2, 501, 750], [3, 751, 900], [4, 901, 1050], [5, 1051, 1200], [6, 1201, 1350], [7, 1351, 1530], [8, 1531, 1750], [9, 1751, 2000], [10, 2001, 99999]];
      const levelOf = (elo) => {
        const r = LEVELS.find(([, a, b]) => elo >= a && elo <= b) || (elo < 100 ? LEVELS[0] : LEVELS[9]);
        return { level: r[0], progress: r[0] === 10 ? 1 : Math.min(1, Math.max(0, (elo - r[1]) / (r[2] - r[1] + 1))) };
      };
      const pageIcons = skillIcons;

      function icon(level) {
        const own = skillSvg(level, 34);
        if (own) return { svg: own, css: '' };
        // no FACEIT icon on the page yet: a ring like theirs — filled up to the level, not the progress inside it
        const color = SKILL_TIER(level);
        return { svg: `<svg class="lv-svg" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="12" fill="#060606"/>
          <path d="M6.5 18.4A8.4 8.4 0 1 1 17.5 18.4" stroke="#3a3a3a" stroke-width="2.4"/>
          <path d="M6.5 18.4A8.4 8.4 0 1 1 17.5 18.4" stroke="${color}" stroke-width="2.4" pathLength="10" stroke-dasharray="${(level * 0.99).toFixed(2)},10000"/>
          <text x="12" y="12.5" text-anchor="middle" dominant-baseline="central" font="700 8px sans-serif" font-size="8" font-weight="700" fill="${color}">${level}</text></svg>`,
        css: '.lv-svg{width:34px;height:34px;display:block;flex:none}' };
      }

      // the column that holds exactly this team's cards (nothing from the other team, no centre column)
      function column(team, other) {
        const mine = team.map((p) => cards.get(String(p.nickname).toLowerCase())).filter((c) => c && c.isConnected);
        const theirs = other.map((p) => cards.get(String(p.nickname).toLowerCase())).filter((c) => c && c.isConnected);
        if (mine.length < 3 || !theirs.length) return null;
        let col = mine[0];
        while (col && !mine.every((c) => col.contains(c))) col = col.parentElement;
        while (col && col.parentElement && col.parentElement !== document.body && !theirs.some((c) => col.parentElement.contains(c))) col = col.parentElement;
        if (!col || col === document.body || theirs.some((c) => col.contains(c))) return null;
        const cs = getComputedStyle(col);
        // only stack into plain vertical columns: prepending inside a row/grid would reshuffle FACEIT's layout
        if (cs.display === 'grid' || cs.display === 'inline-grid' || ((cs.display === 'flex' || cs.display === 'inline-flex') && !cs.flexDirection.startsWith('column'))) return null;
        return col;
      }

      const sig = new Map(); // col -> what was drawn last, so unchanged heads aren't rebuilt on every page mutation
      // eloT / eloO: the players as they were when the match was played (a finished match: before it),
      // so the head agrees with FACEIT's cards and the forecast; the column is found by the live roster
      function head(team, other, name, uid, eloT = team, eloO = other) {
        const col = column(team, other);
        if (!col) return;
        const elos = eloT.map((p) => p.elo).filter((v) => v != null && Number.isFinite(v));
        if (!elos.length) return;
        const avg = Math.round(elos.reduce((s, v) => s + v, 0) / elos.length);
        const oElos = eloO.map((p) => p.elo).filter((v) => v != null && Number.isFinite(v));
        const diff = oElos.length ? avg - Math.round(oElos.reduce((s, v) => s + v, 0) / oElos.length) : 0;
        const { level } = levelOf(avg);
        const key = [avg, diff, level, name, pageIcons().length ? 1 : 0].join('|');
        let host = col.querySelector(':scope > [data-fx-head]');
        if (host && sig.get(host) === key && col.firstElementChild === host) return;
        if (!host) {
          host = document.createElement('div');
          host.dataset.fxHead = uid;
          host.style.cssText = 'all:initial;display:block;box-sizing:border-box;width:100%;margin:0 0 12px;';
          host.attachShadow({ mode: 'open' });
          col.insertBefore(host, col.firstChild);
          appear(host);
        }
        if (col.firstElementChild !== host) col.insertBefore(host, col.firstChild);
        const ic = icon(level);
        host.shadowRoot.innerHTML = L(`<style>${ic.css}
          .h{${TOKENS};box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:8px 14px 8px 10px;border-radius:14px;
            background:var(--card);border:1px solid var(--line);color:var(--text);font:700 13px/1 ${MONO}}
          .t{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}
          .t i{font:600 9.5px/1 ${SANS};letter-spacing:.5px;color:var(--dim);font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .t b{font:800 20px/1 ${MONO};font-variant-numeric:tabular-nums}
          .d{font:700 12px/1 ${MONO};padding:5px 8px;border-radius:99px;border:1px solid var(--line);flex:none}
          .d.hi{color:var(--good);border-color:rgba(163,255,60,.5)}.d.lo{color:var(--bad);border-color:rgba(255,77,77,.5)}
        </style><div class="h" aria-label="Средний ELO команды и соответствующий ему уровень скилла">${ic.svg}
          <div class="t"><i>${esc(String(name || 'КОМАНДА').toUpperCase())} · СР. ELO</i><b>${avg}</b></div>
          ${diff ? `<span class="d ${diff > 0 ? 'hi' : 'lo'}">${diff > 0 ? '+' : '−'}${Math.abs(diff)}</span>` : ''}</div>`);
        sig.set(host, key);
      }

      return {
        place(d) {
          if (!d?.A || !d?.B) return this.remove();
          head(d.A, d.B, d.nameA, 'ta', d.fA || d.A, d.fB || d.B);
          head(d.B, d.A, d.nameB, 'tb', d.fB || d.B, d.fA || d.A);
        },
        remove() { document.querySelectorAll('[data-fx-head]').forEach((n) => n.remove()); }
      };
    })();

    const schedule = FXSched(apply, 250, 600);

    return {
      set(list, picked, match) {
        byNick.clear(); cards.clear();
        for (const p of list) byNick.set(String(p.nickname).toLowerCase(), p);
        mapInfo = picked ? { key: picked.key, label: picked.label || picked.key } : null;
        ctx = { matchId: match?.matchId, stackOf: match?.stackOf, board: match };
        board.update(match);
        this.refresh();
        if (!observer) {
          observer = new MutationObserver(schedule);
          observer.observe(document.body, { childList: true, subtree: true });
          window.addEventListener('resize', schedule);
          window.addEventListener('fx:frt', schedule);   // a player's FACEIT rating arrived late
          document.addEventListener('mousedown', tip.hide, true); // a click opens FACEIT's menu: get out of its way
        }
      },
      // rosters are known, stats are not yet: put shimmering blanks under the cards meanwhile
      loading(roster) { this.set(roster.map((r) => Object.assign(FX.buildPlayer({ fallback: r }), { loading: true })), null, null); },
      refresh() { this.remove(); apply(); },
      redraw() {
        board.update(ctx.board);
        for (const [nick, e] of placed) { const p = byNick.get(nick); if (e.host && p) e.host.shadowRoot.innerHTML = L(`<style>${CSS}</style>${widget(p)}`); }
        apply();
      },
      remove() {
        [...placed.keys()].forEach(unplace);
        document.querySelectorAll('[data-fx-strip], [data-fx-nickflag]').forEach((n) => n.remove());
        tip.hide();
      },
      clear() {
        byNick.clear(); cards.clear(); shown.clear(); mapInfo = null; ctx = {}; this.remove(); tip.remove(); meetMenu.remove(); notesMenu.remove(); noteBox.close(); board.remove(); board.update(null); teamHeads.remove();
        document.querySelectorAll('[data-fx-veto]').forEach((n) => n.remove());
        if (observer) { observer.disconnect(); observer = null; window.removeEventListener('resize', schedule); window.removeEventListener('fx:frt', schedule); document.removeEventListener('mousedown', tip.hide, true); }
      }
    };
  })();

  // ---------- shared renderers ----------
  // why a player got the smurf mark / the form arrow — plain lines under the chips
  function whyLines(p, cls) {
    const out = [];
    const sm = p.flags.find((f) => f.key === 'smurf');
    if (sm && sm.hint) out.push(`<div class="${cls}"><span>${esc(sm.label.toUpperCase())} · ПОЧЕМУ</span>${esc(sm.hint)}</div>`);
    const tr = p.flags.find((f) => f.key === 'formup' || f.key === 'formdown');
    if (tr) out.push(`<div class="${cls}"><span>ФОРМА · ${tr.key === 'formup' ? 'ИГРАЕТ ЛУЧШЕ ОБЫЧНОГО' : 'ИГРАЕТ ХУЖЕ ОБЫЧНОГО'}</span>${esc(tr.hint)}</div>`);
    return out.join('');
  }

  // ---------- forecast track record ----------
  // The chance a room showed before its match is kept here (matchId → the chance and its rows, from the
  // side of the team that was on the left): a finished room shows that very number again, not one
  // recounted from the stats as they were then. Nothing of it leaves this browser.
  const preds = (() => {
    const KEY = 'fxPreds', MAX = 400;
    let data = {};
    const area = () => { try { return chrome.storage?.local || null; } catch { return null; } };
    try {
      area()?.get(KEY, (v) => {
        // older versions kept each match's terms and result for the server's learning: only the shown chance stays
        let slim = false;
        for (const [m, r] of Object.entries(v?.[KEY] || {})) {
          if (r && !r.post && Number.isFinite(r.p) && Array.isArray(r.a) && !(m in data)) data[m] = { t: r.t, a: r.a, p: r.p, c: r.c || [] };
          if (!r || r.x || r.post || 'logit' in r) slim = true;
        }
        if (slim) save();
      });
    } catch { /* storage unavailable */ }

    function save() {
      const ids = Object.keys(data);
      if (ids.length > MAX) ids.sort((x, y) => data[x].t - data[y].t).slice(0, ids.length - MAX).forEach((id) => delete data[id]);
      try { area()?.set({ [KEY]: data }); } catch { /* extension reloaded */ }
    }

    return {
      // `shown`: the chance and its rows as the room shows them before the match
      record(matchId, aIds, shown) {
        if (!matchId || !Number.isFinite(shown?.p)) return;
        const p = Math.round(shown.p * 1000) / 1000;
        const c = (shown.comps || []).map((x) => [x.key, x.label, Math.round(x.p * 1000) / 1000]);
        const prev = data[matchId];
        if (prev && prev.p === p && JSON.stringify(prev.c) === JSON.stringify(c)) return;
        data[matchId] = { t: Date.now(), a: aIds.filter(Boolean), p, c };
        save();
      },
      // the forecast this browser showed before the match, from team A's side (null: none was made)
      before(matchId, aIds, bIds) {
        const rec = data[matchId];
        if (!rec || !Number.isFinite(rec.p)) return null;
        const overlap = (ids) => ids.filter((id) => rec.a.includes(id)).length;
        const inA = overlap(aIds), inB = overlap(bIds);
        if (inA === inB) return null;
        const flip = inB > inA;
        return { p: flip ? 1 - rec.p : rec.p, t: rec.t,
          comps: (rec.c || []).map(([key, label, cp]) => { const q = flip ? 1 - cp : cp; return { key, label, p: q, pp: Math.round((q - 0.5) * 100) }; }) };
      }
    };
  })();

  // ---------- MATCH ROOM ----------
  let pollTimer = null;
  const stopPoll = () => { clearTimeout(pollTimer); pollTimer = null; };


  function getPool(match, all) {
    const ents = match?.voting?.entities || [];
    if (ents.length >= 3) {
      return ents.map((e) => ({
        key: FX.normMap(e.class_name || e.game_map_id || e.name),
        label: e.name || e.class_name,
        img: e.image_sm || e.image_lg || null,
        ids: [e.guid, e.game_map_id, e.class_name, e.name].filter(Boolean).map(FX.normMap)
      }));
    }
    // fallback: the most-played maps across all 10 players
    const tally = {};
    for (const p of all) for (const [k, m] of Object.entries(p.lifetime?.maps || {})) {
      tally[k] = tally[k] || { key: k, label: m.label, img: m.img, n: 0, ids: [k] };
      tally[k].n += m.matches;
    }
    return Object.values(tally).sort((a, b) => b.n - a.n).slice(0, 7);
  }

  function pickedMap(match, pool) {
    const pick = match?.voting?.pick;
    const raw = Array.isArray(pick) ? pick[0] : pick;
    if (!raw) return null;
    const n = FX.normMap(raw);
    return pool.find((m) => m.ids?.includes(n) || m.key === n) || { key: n, label: raw, ids: [n] };
  }

  function orderTeams(match) {
    const f1 = match.teams?.faction1, f2 = match.teams?.faction2;
    const me = settings.myNickname.trim().toLowerCase();
    const inF2 = me && (f2?.roster || []).some((r) => r.nickname?.toLowerCase() === me);
    const [a, b] = inF2 ? [f2, f1] : [f1, f2];
    const mine = me && (a?.roster || []).some((r) => r.nickname?.toLowerCase() === me);
    return { a, b, mine, swapped: inF2 };
  }

  // hand the room state to automation.js (auto-copy connect, auto-veto, position to chat)
  function announce(matchId, match, picked, advisor) {
    const { a, mine } = orderTeams(match);
    const me = settings.myNickname.trim().toLowerCase();
    const myRow = mine ? (a.roster || []).find((r) => r.nickname?.toLowerCase() === me) : null;
    picked = picked || match.picked;
    window.dispatchEvent(new CustomEvent('fx:room', { detail: {
      matchId,
      status: match.status,
      connect: match.connect,
      picked: picked ? { key: picked.key, label: picked.label } : null,
      // the map pool of the veto (the early position message writes only the maps still in it)
      pool: (match.voting?.entities || []).map((e) => ({
        key: FX.normMap(e.class_name || e.game_map_id || e.name),
        label: e.name || e.class_name || '',
        ids: [e.guid, e.game_map_id, e.class_name, e.name].filter(Boolean).map(FX.normMap)
      })),
      inMatch: !!mine,
      teamName: mine ? a?.name || '' : '',
      teamId: mine ? a?.id || '' : '',     // the team chat room is team-<match>_<this id>
      isCaptain: !!(myRow && a.leader && a.leader === myRow.player_id),
      // map advisor from MY team's point of view (only meaningful when inMatch); empty until stats load
      advisor: (advisor || []).map((r) => ({ key: r.map, label: r.label, adv: r.adv }))
    } }));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // again: a redraw once late players arrived (no blanks this time, and at most twice)
  async function loadRoom(matchId, token, again = 0, retried = false) {
    let match;
    // urgent: past the request queue — automation (position to chat) waits for this one answer
    try { match = await FXApi.match(matchId, 15, true); }
    catch (e) {
      if (!retried && (e?.code === 'RATE_LIMIT' || e?.code === 'NETWORK')) { await sleep(3000); if (token === router.token) return loadRoom(matchId, token, again, true); return; }
      if (token === router.token) ui.error(e);
      return;
    }
    if (token !== router.token) return;
    // automation (position to chat, connect) needs only the match itself — don't make it wait for 10 players' stats
    announce(matchId, match);

    const { a, b } = orderTeams(match);
    const rosterA = a?.roster || [], rosterB = b?.roster || [];
    if (!rosterA.length || !rosterB.length) { schedulePoll(matchId, token, match); return; } // rosters not formed yet

    try { if (settings.inlineStats && !again) inline.loading([...rosterA, ...rosterB]); } catch { /* blanks are only cosmetic */ }
    // FACEIT may make a player wait (its limit is per account: another tab collecting, a burst of
    // profiles). The room doesn't wait for the slowest one: after SLOW the ones still loading are drawn
    // from the roster (name, ELO), and once they arrive the room is drawn again
    const SLOW = 5e3;
    let late = 0;
    const loads = [];
    const settle = (roster) => Promise.all(roster.map((r) => {
      const pr = loadPlayer(r.player_id, r);
      loads.push(pr);
      const fallback = (e) => { if (e?.code === 'BLOCKED') throw e; return FX.buildPlayer({ fallback: r }); };
      return Promise.race([pr.catch(fallback), sleep(SLOW).then(() => { late++; return FX.buildPlayer({ fallback: r }); })]);
    }));
    let A, B;
    try { [A, B] = await Promise.all([settle(rosterA), settle(rosterB)]); }
    catch (e) { if (token === router.token) { inline.clear(); ui.error(e); } return; }
    if (token !== router.token) return;

    const state = { matchId, match, A, B };
    renderRoom(state);
    schedulePoll(matchId, token, match, state);
    if (late && again < 2) {
      // the late ones keep loading (loadPlayer keeps them): the whole room again once they are in
      Promise.allSettled(loads).then(() => { if (token === router.token) loadRoom(matchId, token, again + 1); });
    }
  }

  function schedulePoll(matchId, token, match, state) {
    stopPoll();
    const status = String(match?.status || '');
    const hasPick = !!(match?.voting?.pick || []).length;
    // while I'm playing an ongoing match, keep polling until the server connect data shows up
    const waitConnect = /^ONGOING$/i.test(status) && !match?.connect && orderTeams(match).mine;
    const live = /^ONGOING$/i.test(status);
    if (!LIVE_STATUSES.test(status) && hasPick && !waitConnect && !live) return;
    if (/^(FINISHED|CANCELLED|ABORTED)$/i.test(status)) return;
    const delay = /^VOTING$/i.test(status) ? 2000 : live && !waitConnect ? 60000 : 10000;
    pollTimer = setTimeout(async () => {
      if (token !== router.token) return;
      try {
        const m = await FXApi.match(matchId, 0);
        if (token !== router.token) return;
        // the match has just ended: the players' stats now hold it — read them again (FACEIT may need a
        // minute to count it, so once more a little later), without the grey blanks
        if (/^FINISHED$/i.test(m.status) && !/^FINISHED$/i.test(String(match.status))) {
          const again = () => { if (token !== router.token) return; players.clear(); FXApi.clearCache(); loadRoom(matchId, token, 1); };
          again(); setTimeout(again, 60e3);
          return;
        }
        const rosterIds = (game, side) => (game.teams?.[side]?.roster || []).map((r) => r.player_id).sort().join(',');
        const sides = ['faction1', 'faction2'];
        if (sides.some((side) => rosterIds(m, side) !== rosterIds(match, side))) return loadRoom(matchId, token);
        const changed = m.status !== match.status || m.connect !== match.connect
          || JSON.stringify(m.voting?.pick) !== JSON.stringify(match.voting?.pick)
          || sides.some((side) => m.teams?.[side]?.winProbability !== match.teams?.[side]?.winProbability);
        if (changed) { if (!state) return loadRoom(matchId, token); state.match = m; renderRoom(state); }
        schedulePoll(matchId, token, m, state);
      } catch { schedulePoll(matchId, token, match, state); }
    }, delay);
  }

  function renderRoom({ matchId, match, A, B }) {
    const { a, b, mine, swapped } = orderTeams(match);
    const all = [...A, ...B];
    const pool = getPool(match, all);
    const picked = pickedMap(match, pool);
    // finished match: forecast from the stats as they were BEFORE it (no hindsight), and read the
    // real result from the players' own match history
    const finished = /^FINISHED$/i.test(String(match.status || ''));
    let fA = A, fB = B, aWon = null;
    if (finished) {
      if (match.winner && (match.winner === a?.id || match.winner === b?.id)) aWon = match.winner === a.id;
      else if (/^faction[12]$/.test(match.winner || '')) aWon = (match.winner === 'faction1') !== !!swapped;
      const pre = (T, inA) => T.map((p) => {
        const roster = inA ? a?.roster : b?.roster;
        const entry = roster?.find((r) => r.player_id === p.id);
        const { player, row } = FX.asOf(p, matchId, entry?.elo);
        if (row?.resultKnown && aWon == null) aWon = inA ? row.win : !row.win;
        return row ? player : FX.buildPlayer({ fallback: entry || {
          player_id: p.id, nickname: p.nickname, avatar: p.avatar
        } });
      });
      fA = pre(A, true); fB = pre(B, false);
    }
    // parties: per team, from shared recent matches (same match, same result)
    const sA = FX.stacks(fA, matchId), sB = FX.stacks(fB, matchId);
    const fc = FX.forecast(fA, fB, picked?.key, { stacksA: sA.groups, stacksB: sB.groups });
    fc.finished = finished; fc.aWon = aWon;
    if (/^(CHECK_IN|VOTING|CONFIGURING|READY|SCHEDULED|CAPTAIN_PICK)$/i.test(match.status)
      && (!match.startedAt || Date.now() < match.startedAt)) preds.record(matchId, A.map((p) => p.id), fc);
    void window.FXForecastStudy.observe({ id: matchId, match, A, B, a, b, aIsFaction1: !swapped, p: fc.p, map: picked?.key, mine }).catch(() => {});
    // a finished match judged by the very number shown before it, when this browser saw the room then
    const was = finished ? preds.before(matchId, A.map((p) => p.id), B.map((p) => p.id)) : null;
    if (was) {
      fc.p = was.p;
      fc.before = true;
      if (was.comps.length) fc.comps = was.comps;
    }
    const short = (n, d) => String(n || d).replace(/^team_/i, '');
    const nameA = short(a?.name, 'Команда A'), nameB = short(b?.name, 'Команда B');
    const colA = mine ? 'Мы' : nameA, colB = mine ? 'Они' : nameB;
    const advisor = pool.length ? FX.mapAdvisor(A, B, pool) : [];
    const recap = finished && mine && aWon != null ? recapOf(A, matchId, fc) : null;
    const oppVeto = mine && !picked ? oppVetoOf(advisor) : null;

    lastReport = buildReport({ nameA, nameB, A, B, fc, picked, advisor });
    // everything about the room lives on the page: the Match Dashboard and the widgets under the cards
    const stackOf = new Map([...sA.of, ...sB.of]);
    inline.set(all, picked, {
      stackOf, stacksA: sA.groups, stacksB: sB.groups,
      matchId, A, B, fA, fB, nameA, nameB, colA, colB, mine, fc, advisor, picked, recap, oppVeto,
      status: match.status, n: Math.max(0, ...all.map((x) => x.recent.n || 0))
    });

    // pull your latest matches for the "played before" chips; redraw the widgets once new ones arrive
    const redrawSeen = () => { if (router.key === 'room:' + matchId) inline.redraw(); };
    seen.sync(redrawSeen).then(redrawSeen);
    if (recap) faceitRt.upgrade(recap, redrawSeen);

    announce(matchId, match, picked, advisor);
  }

  // your finished match, from the ten players' own histories (each has this match as a row): your rating
  // against the matches before it, everyone's rating on your team, the forecast made before the match
  function recapOf(T, matchId, fc) {
    const me = settings.myNickname.trim().toLowerCase();
    const all = T.map((p) => ({ p, ...FX.asOf(p, matchId) }));
    const mineRow = all.find((x) => String(x.p.nickname || '').toLowerCase() === me);
    if (!mineRow?.row) return null;
    const r = mineRow.row, rt = FX.matchRating(r);
    const before = (mineRow.player.recentRows || []).slice(0, 30);
    const past = before.map((x) => FX.matchRating(x)).filter((v) => v != null && Number.isFinite(v));
    const run = (better) => { let k = 0; while (k < past.length && (better ? past[k] < rt : past[k] > rt)) k++; return k; };
    const team = all.map((x) => ({ id: x.p.id, nick: x.p.nickname, me: x === mineRow, rt: x.row ? FX.matchRating(x.row) : null }))
      .filter((x) => x.rt != null && Number.isFinite(x.rt)).sort((a, b) => b.rt - a.rt);
    const score = String(r.score || '').replace(/\s*\/\s*/, ':');
    const norm = past.length >= 5 ? FX.avg(past) : null;
    const recap = {
      win: !!r.win, score, map: r.mapRaw ? String(r.mapRaw).replace(/^(de|cs)_/i, '').replace(/^./, (c) => c.toUpperCase()) : '',
      delta: r.eloDelta, rt, norm, diff: rt != null && norm != null ? rt - norm : null, n: past.length,
      adr: r.adr, adr0: before.length >= 5 ? FX.avg(before.map((x) => x.adr)) : null,
      kd: r.kd, kd0: before.length >= 5 ? FX.avg(before.map((x) => x.kd)) : null,
      best: rt != null ? run(true) : 0, worst: rt != null ? run(false) : 0, team, p: fc.p,
      matchId, myId: mineRow.p.id, pastIds: before.map((x) => x.matchId).filter(Boolean), faceit: false
    };
    const known = faceitRt.now.get(matchId);
    if (known) faceitRt.apply(recap, known);
    return recap;
  }

  // FACEIT's own match rating (the scoreboard's "Рейтинг") replaces our estimate in the recap once FACEIT
  // has computed it. "Обычно" then needs your past matches on the same scale: each is asked once and kept
  // (a finished match's rating never changes) — { matchId: your rating, 0 = FACEIT has none }
  const faceitRt = (() => {
    const KEY = 'fxRtMine';
    const now = new Map();      // matchId -> { playerId: rating } of the recapped matches
    let store = null;
    const load = () => store || (store = new Promise((done) => {
      try { chrome.storage.local.get(KEY, (v) => { void chrome.runtime.lastError; done(v?.[KEY] || {}); }); } catch { done({}); }
    }));
    let mine = {};
    load().then((s) => { mine = s; });
    function apply(r, rts) {
      if (rts[r.myId] == null) return;
      r.team = r.team.map((x) => ({ ...x, rt: rts[x.id] ?? x.rt })).sort((a, b) => b.rt - a.rt);
      const est = r.rt;
      r.rt = rts[r.myId]; r.faceit = true;
      const past = r.pastIds.slice(0, 30).map((id) => mine[id]).filter((v) => v > 0);
      if (past.length >= 5) {
        r.norm = FX.avg(past); r.n = past.length; r.diff = r.rt - r.norm; r.faceitNorm = true;
        const run = (better) => { let k = 0; while (k < past.length && (better ? past[k] < r.rt : past[k] > r.rt)) k++; return k; };
        r.best = run(true); r.worst = run(false);
      } else {
        // not enough of your past matches on FACEIT's scale yet: "better / worse than usual" stays ours
        // (our estimate against our usual), the usual number itself is not shown next to FACEIT's
        r.diff = est != null && r.norm != null ? est - r.norm : null; r.norm = null;
      }
    }
    async function fetchPast(ids, myId) {
      const s = await load();
      const todo = ids.slice(0, 30).filter((id) => !(id in s));
      let i = 0, got = 0;
      const worker = async () => {
        while (i < todo.length) {
          const id = todo[i++];
          try { const v = await FXApi.faceitRatings(id, 86400); s[id] = v?.[myId] || 0; got++; }
          catch (e) { if (e?.code === 'NOT_FOUND') { s[id] = 0; got++; } }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (!got) return;
      const keys = Object.keys(s);
      if (keys.length > 400) keys.slice(0, keys.length - 400).forEach((k) => delete s[k]);
      mine = s;
      try { chrome.storage.local.set({ [KEY]: s }); } catch { /* extension reloaded */ }
    }
    // the recap is on the page with our estimate: ask FACEIT, then redraw with its numbers
    async function upgrade(r, redraw) {
      if (r.faceit) return;
      let rts = null;
      try { rts = await FXApi.faceitRatings(r.matchId); } catch { return; }
      if (!rts || rts[r.myId] == null) return;
      now.set(r.matchId, rts);
      if (now.size > 20) now.delete(now.keys().next().value);
      await fetchPast(r.pastIds, r.myId).catch(() => {});
      apply(r, rts);
      redraw();
    }
    return { now, apply, upgrade };
  })();

  // what the opponents (team B when it's your match) will likely do in the veto: the maps they play the
  // least are the ones teams like theirs ban, the ones they play the most they keep. By their matches on
  // each map against an even share of the pool; at most two of each, the clearest ones
  function oppVetoOf(advisor) {
    if (advisor.length < 4) return null;
    const total = advisor.reduce((s, r) => s + (r.b.matches || 0), 0);
    if (total < 100) return null;
    const even = 1 / advisor.length;
    const share = advisor.map((r) => ({ map: r.map, s: (r.b.matches || 0) / total }));
    const out = {};
    share.filter((x) => x.s < even * 0.6).sort((x, y) => x.s - y.s).slice(0, 2).forEach((x) => { out[x.map] = 'ban'; });
    share.filter((x) => x.s > even * 1.4).sort((x, y) => y.s - x.s).slice(0, 2).forEach((x) => { out[x.map] = 'keep'; });
    return Object.keys(out).length ? out : null;
  }

  function buildReport({ nameA, nameB, A, B, fc, picked, advisor }) {
    const line = (p) => `  ${p.nickname} — ${p.elo ?? '?'} ELO, K/D ${fmt(p.recent.kd)}, ADR ${fmt(p.recent.adr, 0)}, WR ${pct(p.recent.n ? p.recent.wr : null)}${p.flags.length ? ' [' + p.flags.map((f) => f.label).join(', ') + ']' : ''}`;
    return [
      `FACEIT X — ${nameA} ${Math.round(fc.p * 100)}% vs ${100 - Math.round(fc.p * 100)}% ${nameB}`,
      `Средний ELO: ${Math.round(fc.eloA || 0)} vs ${Math.round(fc.eloB || 0)} (победа +${fc.gain} / поражение −${fc.loss})`,
      picked ? `Карта: ${picked.label}` : (advisor.length ? `Пик: ${advisor.filter((r) => r.tag?.label === 'Пик').map((r) => r.label).join(', ') || '—'} | Бан: ${advisor.filter((r) => r.tag?.label === 'Бан').map((r) => r.label).join(', ') || '—'}` : ''),
      `${nameA}:`, ...A.map(line),
      `${nameB}:`, ...B.map(line)
    ].filter(Boolean).join('\n');
  }

  // ---------- PROFILE ----------
  async function loadWithLong(nick, token) {
    const info = await FXApi.userByNick(nick, 60);
    if (token !== router.token) return null;
    // 100 matches for the honest check of the form forecast (falls back to the usual sample)
    const [p, long] = await Promise.all([
      loadPlayer(info.player_id, info),
      FXApi.recent(info.player_id, 100, 90).then(FX.parseRecent).catch(() => null)
    ]);
    if (token !== router.token) return null;
    p.longRows = long;
    return p;
  }
  async function loadProfile(nick, token) {
    if (!settings.profileCard) return;
    try {
      const p = await loadWithLong(nick, token);
      if (p) profileCard.set(p);
    } catch (e) {
      // a profile that can't be read just gets no card; only FACEIT's security check is worth a word
      if (token === router.token && e?.code === 'BLOCKED') ui.error(e);
    }
  }

  // "how is it counted" — the long explanations stay one click away
  const more = (text) => `<details class="more"><summary>Как это считается</summary><p>${text}</p></details>`;

  // FX form: our own 0..100 form score — the number, what it means, the last matches behind it, and how
  // the last 10 compare with the player's own usual level (the same per-match rating on both sides)
  function formPart(p) {
    const fs = fsOf(p);
    if (!fs) return null;
    const why = [];
    const older = (p.longRows || []).slice(10).map(FX.matchRating).filter((v) => v != null);
    const last = FX.avg(fs.ratings);
    if (older.length >= 30 && last != null) {
      const base = FX.avg(older), d = last - base;
      why.push(`<li class="${d >= 0.05 ? 'good' : d <= -0.05 ? 'bad' : ''}">Последние ${fs.ratings.length}: рейтинг ${last.toFixed(2)}, ваш обычный (${older.length} матчей до них) — ${base.toFixed(2)}: ${Math.abs(d) < 0.05 ? 'на своём уровне' : d > 0 ? 'лучше обычного' : 'хуже обычного'}</li>`);
    }
    why.push(`<li>Рейтинг по матчам ≈${fs.ew.toFixed(2)} за ${fs.n} матчей — свежие весят больше (матч 10 игр назад — вдвое меньше)</li>`);
    if (fs.hotStreak) why.push(`<li class="bad">${fs.wins} побед из ${fs.lastN} — ELO вырос, лобби станут сильнее: на таких сериях дальше играют чуть хуже</li>`);
    else if (fs.lastN >= 6 && fs.wins / fs.lastN <= 0.3) why.push(`<li class="good">${fs.wins} побед из ${fs.lastN} — ELO упал, лобби станут слабее</li>`);
    if (fs.n < 30) why.push(`<li class="dim">Матчей мало (${fs.n}) — оценка ближе к средней</li>`);
    // per-match rating, oldest -> newest, around the ordinary-lobby line
    const rt = fs.ratings.slice().reverse(), w = 360, h = 56, lo = 0.4, hi = 1.8, n = rt.length, bw = w / n;
    const y = (v) => h - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * h, base = y(1.08);
    const bars = rt.map((v, i) => { const top = Math.min(y(v), base), bh = Math.max(1.5, Math.abs(y(v) - base));
      return `<rect x="${(i * bw + bw * 0.2).toFixed(1)}" y="${top.toFixed(1)}" width="${(bw * 0.6).toFixed(1)}" height="${bh.toFixed(1)}" class="${v >= 1.08 ? 'hi' : ''}"><title>${v.toFixed(2)}</title></rect>`; }).join('');
    return {
      key: 'form',
      tile: `<i>Форма FX</i><b class="${fs.tone}">${fs.score}<small>/100</small></b><span>${fs.grade} форма</span>`,
      pane: `<div>
          <div class="scale"><i style="left:${fs.score}%"></i></div>
          <div class="chart"><div class="h"><span>Рейтинг за последние ${n} матчей · линия = обычный игрок</span><span>сейчас →</span></div>
            <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line class="base" x1="0" x2="${w}" y1="${base.toFixed(1)}" y2="${base.toFixed(1)}"/>${bars}</svg></div>
        </div>
        <div>
          <div class="lead">Ждём рейтинг <b>≈${fs.pred.toFixed(2)}</b> в ближайших ~10 матчах · обычный игрок лобби ≈1.08</div>
          <ul class="list">${why.join('')}</ul>
        </div>
        ${more('Форма FX — какой рейтинг (по шкале FACEIT) мы ждём от игрока в ближайших матчах: 50 — как обычный игрок своего лобби, 85+ — сильнейшие 5%, 15 и ниже — слабейшие 5%. Формула подобрана на реальных историях FACEIT: 41 игрок, 860 проверок «30 матчей до → следующие 10». Рейтинг матча считаем сами из K/D/A, ADR и раундов — от рейтинга FACEIT отличается в среднем на ~0.07.')}`
    };
  }

  // Where the ELO goes in ~20 matches: driven by the same form score, checked on this player's own last
  // 100 matches (the drift is toned down if it didn't come true there, the range is as wide as the real
  // swings were). The chart: the ELO so far, then the fan of the next 20 matches.
  function outlookOf(p) {
    const long = p.longRows && p.longRows.length >= 60 ? p.longRows : null;
    const bt = long ? FX.formBacktest(long) : null;
    const noEdge = !!bt && !bt.betterK;
    const o = FX.formOutlook(p, 20, { rows: long ? long.slice(0, 30) : null, k: noEdge ? 0 : bt?.k, spread: bt?.spread, sigmaK: bt?.sigmaK });
    return o && o.projected != null ? { o, bt, noEdge, long } : null;
  }
  function outlookPart(p) {
    const r = outlookOf(p);
    if (!r) return null;
    const { o, bt, noEdge, long } = r;
    const d = o.delta;
    const dText = Math.abs(d) < 15 ? 'примерно на месте' : `${d > 0 ? '+' : '−'}${Math.abs(d)} ELO`;
    const word = { up: '↗ РОСТ', down: '↘ СПАД', flat: '→ РОВНО' }[o.verdict];
    // the chart: past ELO (solid), the next 20 matches (a fan that widens like luck does: √matches)
    const past = o.elos.length >= 2 ? o.elos : [o.elo, o.elo];
    const H = o.horizon, steps = past.length - 1 + H, w = 360, h = 96;
    const next = o.level?.next ? o.elo + o.level.toNext : null;
    // the middle line is an average, and an average of luck is flat. What the next 20 matches really look
    // like: your own ELO changes replayed in runs of 5 in a row (so win and loss streaks stay as they
    // were), centred on the forecast — 300 such futures, and the ones that ended low, in the middle and
    // high are drawn thin inside the fan. Seeded by the player, so the same paths come back every redraw
    let seed = [...String(p.id || p.nickname || 'fx')].reduce((s, c) => (s * 31 + c.charCodeAt(0)) >>> 0, 7) || 1;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const per = o.per || 25, wp = o.expWr ?? 0.5;
    const real = (o.pts || []).map((x) => x.d).filter((d) => Number.isFinite(d) && d !== 0 && Math.abs(d) < 60);
    const mean = real.length ? FX.avg(real) : 0, step = (o.projected - o.elo) / H;
    const steps20 = () => {
      if (real.length < 10) return Array.from({ length: H }, () => (rnd() < wp ? 1 : -1) * per);
      const out = [];
      while (out.length < H) { const i = Math.floor(rnd() * real.length); for (let k = 0; k < 5 && out.length < H; k++) out.push(real[(i + k) % real.length] - mean + step); }
      return out;
    };
    const runs = Array.from({ length: 300 }, () => steps20().reduce((path, d) => (path.push(path[path.length - 1] + d), path), [o.elo]))
      .sort((a, b) => a[H] - b[H]);
    const ways = [0.1, 0.5, 0.9].map((q) => runs[Math.floor(q * (runs.length - 1))]);
    let lo = Math.min(...past, o.low, ...ways.flat()), hi = Math.max(...past, o.high, ...ways.flat());
    if (next != null && next - hi < (hi - lo) * 0.25) hi = Math.max(hi, next);
    const pad = (hi - lo) * 0.08 || 10; lo -= pad; hi += pad;
    const X = (i) => (i / steps) * w, Y = (e) => h - ((e - lo) / (hi - lo)) * h;
    const now = past.length - 1;
    const line = past.map((e, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(e).toFixed(1)}`).join('');
    const up = [], dn = [];
    for (let j = 0; j <= H; j++) {
      const c = o.elo + (o.projected - o.elo) * (j / H), s = (o.high - o.projected) * Math.sqrt(j / H);
      up.push(`${X(now + j).toFixed(1)},${Y(c + s).toFixed(1)}`); dn.unshift(`${X(now + j).toFixed(1)},${Y(c - s).toFixed(1)}`);
    }
    const wayPath = (path) => path.map((e, j) => `${j ? 'L' : 'M'}${X(now + j).toFixed(1)},${Y(e).toFixed(1)}`).join('');
    // hover: one tip per step — a past match (its ELO, change, result, map, day) or a step of the forecast
    const tip = (k, e, body) => {
      const x = (X(k) / w) * 100, yy = (Y(e) / h) * 100;
      return `<div class="tip ${x > 62 ? 'r' : x < 38 ? 'l' : ''} ${yy < 45 ? 'b' : ''}" data-k="${k}" style="--x:${x.toFixed(2)}%;--y:${yy.toFixed(2)}%"><div>${body}</div></div>`;
    };
    const pts = o.pts?.length >= 2 ? o.pts : null;
    const day = (t) => (t ? new Date(t).toLocaleDateString(window.FXL?.lang === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short' }) : '');
    const mapOf = (m) => String(m || '').replace(/^(de|cs)_/i, '').replace(/^./, (c) => c.toUpperCase());
    const tips = (pts || past.map((elo) => ({ elo }))).map((m, k) => tip(k, m.elo, `<b>${Math.round(m.elo)} ELO</b>${
      m.d ? ` <em class="${m.d > 0 ? 'up' : 'down'}">${m.d > 0 ? '+' : '−'}${Math.abs(Math.round(m.d))}</em>` : ''}${
      m.win != null && pts ? `<small>${m.win ? 'Победа' : 'Поражение'}${m.score ? ` ${esc(m.score)}` : ''}${m.map ? ` · ${esc(mapOf(m.map))}` : ''}${m.date ? ` · ${day(m.date)}` : ''}</small>` : ''}${
      k === now ? '<small>сейчас</small>' : `<small>${now - k} ${now - k === 1 ? 'матч' : now - k < 5 ? 'матча' : 'матчей'} назад</small>`}`)).join('')
      + Array.from({ length: H }, (_, i) => {
        const j = i + 1, c = o.elo + (o.projected - o.elo) * (j / H), s = (o.high - o.projected) * Math.sqrt(j / H);
        return tip(now + j, c, `<b>≈ ${Math.round(c)} ELO</b><small>через ${j} ${j === 1 ? 'матч' : j < 5 ? 'матча' : 'матчей'} · прогноз</small><small>8 из 10: ${Math.round(c - s)}–${Math.round(c + s)}</small>`);
      }).join('');
    const chart = `<div class="chart"><div class="h"><span>ELO: ${past.length} матчей и ${H} вперёд · тонкие — возможные пути</span><span>${next != null && next <= hi ? `пунктир — ${o.level.level + 1} уровень (${next})` : ''}</span></div>
      <div class="plot" data-steps="${steps}"><i class="dot"></i>${tips}
      <svg class="elo" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        ${next != null && next <= hi ? `<line class="lvl" x1="0" x2="${w}" y1="${Y(next).toFixed(1)}" y2="${Y(next).toFixed(1)}"/>` : ''}
        <polygon class="cone" points="${up.join(' ')} ${dn.join(' ')}"/>
        ${ways.map((x) => `<path class="way" d="${wayPath(x)}"/>`).join('')}
        <line class="nowl" x1="${X(now).toFixed(1)}" x2="${X(now).toFixed(1)}" y1="0" y2="${h}"/>
        <path class="past" d="${line}"/>
        <line class="mid ${o.verdict}" x1="${X(now).toFixed(1)}" y1="${Y(o.elo).toFixed(1)}" x2="${w}" y2="${Y(o.projected).toFixed(1)}"/>
      </svg></div></div>`;
    // what the next level takes, in plain wins: every win over a loss is ~"per" ELO
    const wins = next != null && o.level.toNext > 0 ? Math.max(1, Math.ceil(o.level.toNext / per)) : 0;
    const winWord = wins % 10 === 1 && wins % 100 !== 11 ? 'победа' : wins % 10 >= 2 && wins % 10 <= 4 && (wins % 100 < 10 || wins % 100 >= 20) ? 'победы' : 'побед';
    const need = wins ? `<br>до ${o.level.level + 1} ур.: +${Math.round(o.level.toNext)} ELO ≈ на ${wins} ${winWord} больше, чем поражений` : '';
    const eta = o.eta
      ? `<div class="box">Шанс ${o.eta.down ? 'опуститься' : 'дойти'} до <b>${o.eta.level} уровня</b> за ${o.eta.within} матчей — <b>${Math.round(o.eta.p * 100)}%</b></div>` : '';
    const check = !bt ? '<div class="box dash">Проверки на вашей истории нет — нужно хотя бы 60 матчей.</div>'
      : noEdge ? `<div class="box dash"><b>Проверка на ваших ${long.length} матчах:</b> угадать, куда пойдёт ELO, на вашей истории не получалось — поэтому прогноз «на месте», а диапазон взят по вашим реальным колебаниям.</div>`
      : bt.maeK > bt.mae0 - 10 ? `<div class="box dash"><b>Проверка на ваших ${long.length} матчах:</b> прогноз ошибался в среднем на ±${Math.round(bt.maeK)} ELO, а «ELO не изменится» — на ±${Math.round(bt.mae0)}: почти одно и то же. 20 матчей решает везение, поэтому средняя линия почти ровная — смотрите на диапазон и тонкие линии.</div>`
      : `<div class="box dash ok"><b>Проверка на ваших ${long.length} матчах:</b> прогноз ошибался в среднем на ±${Math.round(bt.maeK)} ELO, а «ELO не изменится» — на ±${Math.round(bt.mae0)}. Диапазон взят по вашим реальным колебаниям.</div>`;
    return {
      key: 'outlook',
      // the tile leads with what can be counted: the chance of the next level (the ELO's direction over 20
      // matches is luck — the check above shows it). At level 10 there is no next one: the outlook stays
      tile: o.up && wins
        ? `<i>Шанс ${o.up.level} ур. · ${o.up.within} матчей</i><b style="color:${FXUI.chance(o.up.p).c}">${Math.round(o.up.p * 100)}%</b><span>+${Math.round(o.up.need)} ELO ≈ на ${wins} ${winWord} больше, чем поражений</span>`
        : `<i>Прогноз ELO · ${o.horizon} матчей</i><b class="${o.verdict}">${word}</b><span>≈ ${o.projected} · 8 из 10: ${o.low}–${o.high}</span>`,
      pane: `<div>
          <div class="proj"><b>≈ ${o.projected}</b><span>через ~${o.horizon} матчей · ${dText}<br>8 из 10: ${o.low}–${o.high}${need}</span></div>
          ${chart}
        </div>
        <div>
          ${eta}
          <ul class="list">${o.factors.map((x) => `<li class="${x.tone}">${esc(x.text)}</li>`).join('')}</ul>
          ${check}
        </div>
        ${more(`Прогноз строится на форме FX: ожидаемый рейтинг даёт шанс победы (вы — пятая часть команды: +0.10 рейтинга ≈ +5% побед), шанс — ELO за матч, а ELO со временем тянется к вашему реальному уровню. Двадцать матчей — это в основном везение, поэтому главное — диапазон: он подогнан по вашей истории так, чтобы туда попадали 8 из 10 реальных исходов. Прошлый рост или падение ELO сами по себе на прогноз не влияют — на проверках они не помогали.`)}`
    };
  }

  // ---------- the FACEIT X card on FACEIT's own profile page ----------
  // What FACEIT itself doesn't show: our form score and the ELO outlook, plus the role and the smurf
  // mark. It sits in the overview's column of cards, right above "recent matches" —
  // found by that card's table of room links, not by classes or text, so it works in every FACEIT
  // language — and comes back whenever FACEIT redraws the page. The tiles on top are the tabs.
  const OVERVIEW_RE = /\/players\/[^/?#]+(?:\/cs2)?\/?$/i;
  const profileCard = (() => {
    const CSS = `:host{all:initial;display:block}
      .card{${TOKENS};container-type:inline-size;box-sizing:border-box;${GLASS};border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:18px 20px 20px;
        color:var(--text);font:500 12.5px/1.45 ${MONO};font-variant-numeric:tabular-nums}
      .top{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
      .logo{font:700 12px/1 ${PIX};letter-spacing:1px;margin-right:6px}.logo i{font-style:normal;color:var(--red)}
      .chip{font:700 10px/1 ${MONO};text-transform:uppercase;padding:4px 8px;border-radius:99px;border:1px solid #3a3a3f;color:#ddd;white-space:nowrap;cursor:default}
      .chip.role{background:#fff;border-color:#fff;color:#000}
      .chip.good{color:var(--good)}.chip.bad,.chip.warn{border-color:rgba(255,59,48,.55);color:var(--red)}
      .why{margin-top:8px;font-size:11.5px;color:#9a9aa0}.why b{color:#fff}
      .why span{display:block;margin-bottom:2px;color:#fff;font-size:9.5px;font-weight:700;letter-spacing:.4px}
      .tiles{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:8px;margin-top:14px}
      .tile{all:unset;box-sizing:border-box;cursor:pointer;min-width:0;display:flex;flex-direction:column;gap:8px;padding:12px 14px;
        border:1px solid var(--line);border-radius:12px;transition:border-color .15s,background .15s}
      .tile:hover{border-color:#3a3a3f}
      .tile.on{border-color:#fff;background:rgba(255,255,255,.035)}
      .tile:focus-visible{outline:2px solid var(--red);outline-offset:2px}
      .tile i{font:400 7.5px/1 ${PIX};font-style:normal;letter-spacing:.8px;color:var(--dim);text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .tile b{font:400 22px/1 ${PIX};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .tile b small{font:500 11px/1 ${MONO};color:var(--dim);margin-left:3px}
      .tile span{font-size:11px;color:#9a9aa0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .tile b.good,.tile b.up{color:var(--good)}.tile b.bad,.tile b.down{color:var(--red)}
      .pane{display:none;margin-top:16px;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:14px 28px;align-items:start}
      .pane.on{display:grid}
      .more{grid-column:1/-1}
      @container (max-width:620px){.pane{grid-template-columns:minmax(0,1fr)}.tile{padding:10px}.tile b{font-size:15px}.tile span{display:none}}
      .lead{font-size:12px;color:#cfcfd4;margin:0 0 10px}.lead b{color:#fff}
      .proj + .lead{margin-top:10px}
      .scale{position:relative;height:6px;margin:4px 2px 0;border-radius:99px;background:linear-gradient(90deg,var(--red),#3a3a3f 40%,#3a3a3f 60%,var(--good))}
      .scale i{position:absolute;top:50%;width:12px;height:12px;margin-left:-6px;border-radius:50%;background:#fff;border:2px solid #0a0a0a;transform:translateY(-50%);box-sizing:border-box}
      .chart{margin-top:14px}
      .chart .h{display:flex;justify-content:space-between;gap:8px;font:400 7.5px/1.2 ${PIX};color:var(--dim);letter-spacing:.8px;margin-bottom:6px}
      .chart svg{width:100%;height:56px;display:block}
      .chart .base{stroke:#3a3a3f;stroke-width:1;stroke-dasharray:3 3;vector-effect:non-scaling-stroke}
      .chart .tr{stroke-width:2;vector-effect:non-scaling-stroke}
      .chart .tr.up{stroke:var(--good)}.chart .tr.down{stroke:var(--red)}.chart .tr.flat{stroke:#fff}
      .chart rect{fill:#3a3a3f}.chart rect.hi{fill:#cfcfd4}
      .chart svg.elo{height:110px}
      .elo .past{fill:none;stroke:#e6e6e8;stroke-width:1.6;vector-effect:non-scaling-stroke;stroke-linejoin:round}
      .elo .cone{fill:rgba(255,255,255,.07)}
      .elo .way{fill:none;stroke:rgba(230,230,232,.32);stroke-width:1;vector-effect:non-scaling-stroke;stroke-linejoin:round}
      .elo .mid{stroke:#fff;stroke-width:1.4;stroke-dasharray:4 4;vector-effect:non-scaling-stroke}
      .elo .mid.up{stroke:var(--good)}.elo .mid.down{stroke:var(--red)}
      .elo .nowl{stroke:#2a2a2e;stroke-width:1;vector-effect:non-scaling-stroke}
      .elo .lvl{stroke:var(--good);stroke-opacity:.55;stroke-width:1;stroke-dasharray:2 4;vector-effect:non-scaling-stroke}
      .plot{position:relative;cursor:crosshair}
      .plot .dot{position:absolute;left:var(--x);top:var(--y);width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;background:#fff;border:2px solid #0a0a0a;box-sizing:border-box;pointer-events:none;display:none;z-index:1}
      .plot .dot.on{display:block}
      .plot .tip{position:absolute;left:var(--x);top:var(--y);transform:translate(-50%,calc(-100% - 10px));pointer-events:none;display:none;z-index:2}
      .plot .tip.l{transform:translate(-12px,calc(-100% - 10px))}.plot .tip.r{transform:translate(calc(-100% + 12px),calc(-100% - 10px))}
      .plot .tip.b{transform:translate(-50%,10px)}.plot .tip.l.b{transform:translate(-12px,10px)}.plot .tip.r.b{transform:translate(calc(-100% + 12px),10px)}
      .plot .tip.on{display:block}
      .plot .tip > div{white-space:nowrap;padding:7px 9px;border-radius:10px;background:rgba(14,14,16,.92);border:1px solid #3a3a3f;box-shadow:0 8px 24px rgba(0,0,0,.5);font-size:11px;color:#fff}
      .plot .tip small{display:block;color:#9a9aa0;font-size:10px;margin-top:2px}
      .plot .tip em{font-style:normal;font-weight:700}.plot .tip em.up{color:var(--good)}.plot .tip em.down{color:var(--red)}
      .proj{display:flex;align-items:baseline;gap:12px}
      .proj b{font-size:22px;font-weight:800;white-space:nowrap}
      .proj span{font-size:11px;color:var(--dim)}
      .list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:#cfcfd4}
      .list li{display:flex;gap:8px;align-items:baseline}
      .list li::before{content:"●";font-size:8px;color:#4a4a4f;flex:none}
      .list li.good::before{content:"▲";color:var(--good)}
      .list li.bad::before{content:"▼";color:var(--red)}
      .list li.dim{color:var(--dim)}
      .box{margin-bottom:10px;padding:9px 11px;border:1px solid var(--line);border-radius:12px;font-size:11.5px;color:#cfcfd4}
      .box b{color:#fff}
      .box.dash{border-style:dashed;font-size:10.5px;line-height:1.5;color:#9a9aa0;margin:10px 0 0}
      .box.ok{border-color:rgba(163,255,60,.35)}.box.bad{border-color:rgba(255,59,48,.45)}
      .kvs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
      .kv{border:1px solid var(--line);border-radius:12px;padding:9px 10px;min-width:0}
      .kv i{display:block;font:400 7.5px/1.2 ${PIX};font-style:normal;color:var(--dim);letter-spacing:.8px;text-transform:uppercase;margin-bottom:7px}
      .kv b{font-size:14px;white-space:nowrap}.kv b small{font-size:10px;color:var(--dim);font-weight:500;margin-left:4px}
      .kv.bad b{color:var(--red)}
      .pane > .box.dash{margin:0}
      .more summary{cursor:pointer;width:max-content;font:400 7.5px/1 ${PIX};letter-spacing:.8px;text-transform:uppercase;color:var(--dim);list-style:none}
      .more summary::-webkit-details-marker{display:none}
      .more summary::before{content:"+ "}.more[open] summary::before{content:"− "}
      .more summary:hover{color:#fff}
      .more p{margin:8px 0 0;font-size:10.5px;line-height:1.5;color:#6f6f75;max-width:880px}`;

    let p = null, host = null, observer = null, tab = 'form', drawn = '';
    const schedule = FXSched(place, 250, 600);

    function html() {
      const parts = [formPart(p), outlookPart(p)].filter(Boolean);
      const chips = (p.role ? `<span class="chip role">${esc(p.role.label)}</span>` : '')
        + p.flags.filter((f) => f.key !== 'formup' && f.key !== 'formdown').map((f) => `<span class="chip ${f.tone}" title="${esc(f.hint || '')}">${esc(f.label)}</span>`).join('');
      if (!parts.length && !chips) return '';
      const sm = p.flags.find((f) => f.key === 'smurf');
      if (!parts.some((x) => x.key === tab)) tab = parts[0]?.key;
      return `<style>${CSS}</style><section class="card" aria-label="FACEIT X">
        <div class="top"><span class="logo">FACEIT<i>X</i></span>${chips}</div>
        ${p.role ? `<div class="why"><b>${esc(p.role.label)}</b> по последним ${p.role.n} матчам: ${esc(p.role.why.join(', '))}</div>` : ''}
        ${sm?.hint ? `<div class="why"><span>${esc(sm.label.toUpperCase())} · ПОЧЕМУ</span>${esc(sm.hint)}</div>` : ''}
        ${parts.length ? `<div class="tiles" style="--n:${parts.length}" role="tablist">${parts.map((x) =>
          `<button class="tile ${x.key === tab ? 'on' : ''}" role="tab" aria-selected="${x.key === tab}" data-tab="${x.key}">${x.tile}</button>`).join('')}</div>
        ${parts.map((x) => `<div class="pane ${x.key === tab ? 'on' : ''}" role="tabpanel" data-pane="${x.key}">${x.pane}</div>`).join('')}` : ''}
      </section>`;
    }

    function onClick(e) {
      const t = e.target.closest('[data-tab]');
      if (!t) return;
      tab = t.dataset.tab;
      host.shadowRoot.querySelectorAll('[data-tab]').forEach((b) => { b.classList.toggle('on', b === t); b.setAttribute('aria-selected', String(b === t)); });
      host.shadowRoot.querySelectorAll('[data-pane]').forEach((x) => x.classList.toggle('on', x.dataset.pane === tab));
    }

    // the ELO chart's hover: the step under the pointer shows its dot and tip
    function onMove(e) {
      const plot = e.target.closest?.('.plot');
      const old = host.shadowRoot.querySelectorAll('.plot .on');
      if (!plot) { old.forEach((x) => x.classList.remove('on')); return; }
      const r = plot.getBoundingClientRect(), steps = Number(plot.dataset.steps) || 1;
      const k = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * steps);
      const t = plot.querySelector(`.tip[data-k="${k}"]`), dot = plot.querySelector('.dot');
      old.forEach((x) => { if (x !== t && x !== dot) x.classList.remove('on'); });
      if (!t) { dot.classList.remove('on'); return; }
      t.classList.add('on');
      dot.style.cssText = t.style.cssText;
      dot.classList.add('on');
    }
    function onLeave() { host?.shadowRoot.querySelectorAll('.plot .on').forEach((x) => x.classList.remove('on')); }

    // FACEIT's "recent matches" card: the box with rounded corners around the table of room links,
    // standing in a vertical column of cards
    function anchor() {
      const row = [...document.querySelectorAll('a[href*="/room/"]')].find((a) => getComputedStyle(a).display === 'table-row');
      for (let el = row; el && el.parentElement && el.parentElement !== document.body; el = el.parentElement) {
        const cs = getComputedStyle(el.parentElement);
        if (/flex/.test(cs.display) && cs.flexDirection.startsWith('column') && parseFloat(getComputedStyle(el).borderTopLeftRadius) >= 6) return el;
      }
      return null;
    }

    function place() {
      if (!host) return;
      if (!OVERVIEW_RE.test(location.pathname)) { host.remove(); return; }
      const card = anchor();
      if (!card || host.nextElementSibling === card) return;
      const first = !host.isConnected;
      card.parentElement.insertBefore(host, card);
      if (first) appear(host);
    }

    return {
      // the address changed (FACEIT's own tabs: Итоги → История матчей): off the page right away,
      // not after the next look at the page
      route() { if (host?.isConnected && !OVERVIEW_RE.test(location.pathname)) host.remove(); },
      set(player) {
        p = player;
        const out = html();
        if (!out) return this.clear();
        if (!host) {
          host = document.createElement('div');
          host.dataset.fxProfile = '';
          host.style.cssText = 'all:initial;display:block;';
          const root = host.attachShadow({ mode: 'open' });
          root.addEventListener('click', onClick);
          root.addEventListener('pointermove', onMove);
          host.addEventListener('pointerleave', onLeave);
        }
        // the same content again is not redrawn: the open tab and "how is it counted" stay as they are
        if (out !== drawn) { drawn = out; host.shadowRoot.innerHTML = L(out); }
        place();
        if (!observer) {
          observer = new MutationObserver(schedule);
          observer.observe(document.body, { childList: true, subtree: true });
        }
      },
      clear() {
        observer?.disconnect(); observer = null;
        host?.remove(); host = null; p = null; drawn = '';
      }
    };
  })();

  // ---------- the chips on FACEIT's matchmaking page ----------
  // FACEIT's own ELO banner (1 768 · +233 to level 10) says how far the next level is, not how likely it is.
  // Beside the arrow: the chance of the next level — the same walk the profile card uses (form -> win
  // chance -> ELO per match, luck over 50 matches) — and the session so far (matches played back to back),
  // with what the player's own history says about going on after a run of losses. Hover explains both.
  const MM_RE = /^\/(?:[a-z]{2}(?:-[a-z]+)?\/)?matchmaking\/?$/i;
  const ru = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
  const levelChip = (() => {
    const CSS = `${FXUI.CSS}
      .fx{display:inline-flex;align-items:center;gap:8px;margin-left:12px}
      .lv b,.pop .ttl b.pc{color:var(--pc);text-shadow:0 0 10px var(--pcg)}`;

    let p = null, host = null, observer = null, drawn = '';
    const schedule = FXSched(place, 250, 600);
    const pct = (x) => (x < 0.01 ? '&lt;1%' : x > 0.99 ? '&gt;99%' : Math.round(x * 100) + '%');
    const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(Math.round(n))}`;

    function levelPart() {
      const r = outlookOf(p);
      const u = r?.o.up;
      if (!u) return '';
      const { o, noEdge } = r, d = Math.round(o.drift * 10) / 10;
      const c = FXUI.chance(u.p);
      const need = Math.round(u.need);
      return `<span class="chip lv" style="--pc:${c.c};--pcg:${c.glow}" tabindex="0" role="button" data-pop="fx-lv" aria-label="Шанс ${u.level} ур.">Шанс ${u.level} ур. <b>${pct(u.p)}</b><em>i</em></span>
        <div class="pop" id="fx-lv" role="tooltip" style="--pc:${c.c};--pcg:${c.glow}">
          <div class="ttl">Шанс дойти до <b>${u.level} уровня</b> за ${u.within} матчей — <b class="pc">${pct(u.p)}</b></div>
          <ul class="list">
            <li>Нужно ещё <b>+${need} ELO</b> (порог ${Math.round(o.elo + need)})</li>
            <li>Форма FX ${o.fs.score}/100 — ждём ~${Math.round(o.expWr * 100)}% побед, в среднем ${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(1)} ELO за матч</li>
            ${noEdge ? '<li class="dim">На вашей истории угадать, куда пойдёт ELO, не получалось — поэтому ждём «на месте», а шанс даёт только размах ваших колебаний</li>' : ''}
          </ul>
          <p>Это вероятность, а не обещание: ${u.within} матчей — в основном везение, а ELO ещё и тянется к вашему реальному уровню. Шанс считаем по форме и вашим реальным колебаниям ELO.</p>
        </div>`;
    }

    // today: the matches since midnight (as "ELO за сегодня" by the avatar)
    function sessionPart() {
      const rows = p.longRows?.length ? p.longRows : p.recentRows || [];
      const long = p.tiltRows?.length ? p.tiltRows : rows;   // up to 300 matches for the tilt numbers
      const s = FX.session(rows);
      if (!s) return '';
      const lines = [];
      let tone = '', warn = false;
      const { win, n: run } = s.streak;
      if (!win && run >= 2) {
        const k = Math.min(run, 3), t = FX.tilt(long, k);
        const lost = `${k} поражений подряд`;   // "после 2 / 3 поражений подряд"
        // the answer first — will the next match go worse? — then the numbers it rests on
        if (t.after >= 8 && t.wr != null) {
          const a = Math.round(t.afterWr * 100), b = Math.round(t.wr * 100);
          const nums = `После ${lost} вы выигрываете <b>${a}%</b>, обычно <b>${b}%</b> (${t.after} ${ru(t.after, 'такой матч', 'таких матча', 'таких матчей')} из ваших последних ${t.n})`;
          // 20 such matches still swing ±11% by luck alone: only a clear drop is called tilt
          if (t.after >= 20 && a <= b - 8) {
            warn = true;
            lines.push('<li class="warn"><b>Следующая игра: форма, скорее всего, просядет</b></li>', `<li>${nums}</li>`, '<li>Перерыв минут на 20 обычно помогает больше, чем ещё один матч</li>');
          } else if (t.after >= 20 && a >= b - 2) {
            lines.push('<li class="good"><b>Следующая игра: форма не упадёт</b></li>', `<li>${nums}</li>`, '<li class="dim">Серия — просто невезение, можно играть дальше</li>');
          } else if (t.after >= 20) {
            lines.push('<li><b>Следующая игра: форма почти не меняется</b></li>', `<li>${nums}</li>`, '<li class="dim">Разница небольшая — это может быть и случайность</li>');
          } else {
            lines.push(`<li class="${a >= b - 2 ? 'good' : ''}"><b>Следующая игра: ${a >= b - 2 ? 'похоже, форма не упадёт' : 'форма может немного просесть'}</b></li>`, `<li>${nums}</li>`,
              `<li class="dim">Но таких матчей пока мало — это ещё не точно</li>`);
          }
        } else {
          lines.push(`<li class="dim"><b>Следующая игра: пока не понять</b> — после ${lost} у вас было всего ${t.after} ${ru(t.after, 'матч', 'матча', 'матчей')} из последних ${t.n}</li>`);
        }
      } else if (win && run >= 3) {
        lines.push(`<li class="good">${run} ${ru(run, 'победа', 'победы', 'побед')} подряд — ELO растёт, и лобби станут сильнее</li>`);
      }
      tone = warn ? 'warn' : '';
      const dots = s.rows.slice(0, 10).reverse().map((x) => `<i class="${x.win ? 'w' : 'l'}">${x.win ? 'W' : 'L'}</i>`).join('');
      const eloCls = s.elo > 0 ? 'good' : s.elo < 0 ? 'bad' : 'dim';
      return `<span class="chip ${tone}" tabindex="0" role="button" data-pop="fx-ss" aria-label="Сегодня">${warn ? '<b class="warn">!</b>' : ''}Сегодня <b>${s.wins}–${s.losses}</b> <b class="${eloCls}">${signed(s.elo)}</b><em>i</em></span>
        <div class="pop" id="fx-ss" role="tooltip">
          <div class="ttl">Сегодня: ${s.n} ${ru(s.n, 'матч', 'матча', 'матчей')} · ${s.wins}–${s.losses} · <b class="${eloCls}">${signed(s.elo)} ELO</b></div>
          <div class="dots">${dots}</div>
          ${lines.length ? `<ul class="list">${lines.join('')}</ul>` : ''}
          <p>Матчи с полуночи — как «ELO за сегодня» у аватарки. Подсказки — по вашим последним ${long.length} матчам.</p>
        </div>`;
    }

    function html() {
      const parts = (settings.levelChip ? levelPart() : '') + (settings.tilt ? sessionPart() : '');
      return parts ? `<style>${CSS}</style><span class="fx">${parts}</span>` : '';
    }

    function place() {
      if (!host) return;
      if (!MM_RE.test(location.pathname)) { host.remove(); return; }
      const slot = document.querySelector('[class*="levelUpDownWrapper"]');
      if (slot) { if (slot.lastElementChild !== host) slot.appendChild(host); return; }
      const row = document.querySelector('[class*="eloRow"]'), rank = row?.querySelector('[class*="rankRow"]');
      if (row && rank && rank.previousElementSibling !== host) row.insertBefore(host, rank);
    }

    return {
      route() { if (host?.isConnected && !MM_RE.test(location.pathname)) host.remove(); },
      set(player) {
        p = player;
        const out = html();
        if (!out) return this.clear();
        // the banner's own button wraps the slot: FXUI.host keeps clicks and keys from reaching it
        if (!host) host = FXUI.host('span', { fxLevel: '' });
        if (out !== drawn) { drawn = out; host.shadowRoot.innerHTML = L(out); }
        place();
        if (!observer) {
          observer = new MutationObserver(schedule);
          observer.observe(document.body, { childList: true, subtree: true });
        }
      },
      clear() {
        observer?.disconnect(); observer = null;
        host?.remove(); host = null; p = null; drawn = '';
      }
    };
  })();

  // the banner on the matchmaking page belongs to the signed-in player
  async function loadLevel(token) {
    const nick = settings.myNickname.trim();
    if (!(settings.levelChip || settings.tilt) || !nick) return;
    try {
      const p = await loadWithLong(nick, token);
      if (!p) return;
      levelChip.set(p);
      // the tilt numbers want more than 100 matches: two more pages, then the chips again
      if (settings.tilt) {
        const long = await FXApi.history(p.id, 3).then(FX.parseRecent).catch(() => null);
        if (long?.length > (p.longRows?.length || 0) && token === router.token) { p.tiltRows = long; levelChip.set(p); }
      }
    } catch { /* no chip without data */ }
  }

  // ---------- router (FACEIT is an SPA) ----------
  const router = {
    key: null,
    token: 0,
    check() {
      const path = location.pathname;
      let m, key = null, run = null;
      if ((m = path.match(ROOM_RE))) { const id = m[1]; key = 'room:' + id; run = (t) => loadRoom(id, t); }
      else if ((m = path.match(PLAYER_RE))) { const nick = decodeURIComponent(m[1]); key = 'player:' + nick.toLowerCase(); run = (t) => loadProfile(nick, t); }
      else if (MM_RE.test(path)) { key = 'level'; run = (t) => loadLevel(t); }
      profileCard.route();
      levelChip.route();
      if (key === this.key) return;
      this.key = key; this.run = run;
      stopPoll();
      lastReport = '';
      inline.clear();
      profileCard.clear();
      levelChip.clear();
      ui.clear();
      window.dispatchEvent(new CustomEvent('fx:room', { detail: null }));
      if (!key) { this.token++; return; }
      this.reload();
    },
    reload() { if (this.run) { stopPoll(); this.run(++this.token); } }
  };

  // ---------- boot ----------
  // After the extension is reloaded/updated, this copy keeps running in already open tabs but loses
  // access to chrome.* ("orphaned"). Then we clean up our UI and stop; the fresh copy starts on page reload.
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  let tickTimer = null;
  function shutdown() {
    clearInterval(tickTimer);
    stopPoll();
    router.token++;
    router.key = null;
    try { inline.clear(); profileCard.clear(); levelChip.clear(); } catch { /* page already changed */ }
    ui.clear();
  }

  // the collector of past matches (removed with the forecast's training, 2026-11-06) kept its cache in this
  // site's IndexedDB: dropped once
  try {
    chrome.storage.local.get('fxTrainerGone', (v) => {
      if (v?.fxTrainerGone) return;
      const r = indexedDB.deleteDatabase('fx-trainer');
      r.onsuccess = () => { try { chrome.storage.local.set({ fxTrainerGone: 1 }); } catch { /* extension reloaded */ } };
    });
  } catch { /* storage unavailable */ }

  chrome.storage.sync.get(DEFAULTS, (s) => {
    settings = { ...DEFAULTS, ...s };
    router.check();
    if (!String(settings.myNickname || '').trim()) {
      FXApi.me().then((me) => {
        if (!me?.nickname || String(settings.myNickname || '').trim()) return;
        settings.myNickname = me.nickname; players.clear(); router.reload();
      }).catch(() => {});
    }
    tickTimer = setInterval(() => (alive() ? router.check() : shutdown()), 600);
    // FACEIT moves between its pages without reloading: react to the address change itself
    // (Chrome's Navigation API; elsewhere the 600 ms check above)
    try { window.navigation?.addEventListener('currententrychange', () => { if (alive()) router.check(); }); } catch { /* no Navigation API */ }
    addEventListener('popstate', () => { if (alive()) router.check(); });
  });

  window.addEventListener('fx:forecastStudy', () => {
    if (router.key?.startsWith('room:')) inline.redraw();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) settings[k] = newValue;
    if (changes.sampleSize || changes.myNickname || changes.seenDepth || changes.seenHistory) { players.clear(); router.reload(); }
    else if (changes.inlineStats || changes.stacks || changes.notes || changes.vetoHints) inline.refresh();
    if (changes.profileCard) { profileCard.clear(); if (router.key?.startsWith('player:')) router.reload(); }
    if (changes.levelChip || changes.tilt) { levelChip.clear(); if (router.key === 'level') router.reload(); }
  });
})();
