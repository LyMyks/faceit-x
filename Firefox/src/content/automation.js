// FACEIT X — room automation: auto-copy server connect, auto map veto (captain only),
// and posting your per-map position to the room chat. Driven by the `fx:room` event from main.js.
// FACEIT's markup is class-hashed, so every DOM lookup here goes by visible text / roles, never classes.
(() => {
  'use strict';
  if (window.__faceitXAuto) return;
  window.__faceitXAuto = true;

  const DEFAULTS = {
    autoCopyConnect: true,
    autoVeto: false,
    autoChat: false,
    chatEarly: 0,       // write the positions during the veto once this many maps are left (0 — after the pick)
    positions: {},
    vetoMode: 'stats',
    vetoOrder: []
  };
  let s = { ...DEFAULTS };
  chrome.storage.sync.get(DEFAULTS, (v) => { s = { ...DEFAULTS, ...v }; });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(c)) if (k in DEFAULTS) s[k] = newValue ?? DEFAULTS[k];
  });

  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const OURS = '#faceit-x-root, [data-fx-strip], [data-fx-toast]';

  // one-shot memory per match that survives page reloads and other tabs of the same room
  const once = {
    has(kind, id) { try { return localStorage.getItem(`fx:${kind}:${id}`) === '1'; } catch { return false; } },
    set(kind, id) { try { localStorage.setItem(`fx:${kind}:${id}`, '1'); } catch { /* storage blocked */ } },
    del(kind, id) { try { localStorage.removeItem(`fx:${kind}:${id}`); } catch { /* storage blocked */ } }
  };
  // forget matches older than a few days (keys are tiny, but don't let them pile up forever)
  try {
    const seenAt = JSON.parse(localStorage.getItem('fx:once:t') || '{}'), now = Date.now();
    for (const k of Object.keys(localStorage)) if (/^fx:(copy|chat|nocopy):/.test(k) && !seenAt[k]) seenAt[k] = now;
    for (const [k, t] of Object.entries(seenAt)) if (now - t > 3 * 864e5) { localStorage.removeItem(k); delete seenAt[k]; }
    localStorage.setItem('fx:once:t', JSON.stringify(seenAt));
  } catch { /* storage blocked */ }

  // ---------- toast (Nothing style) + system notification when the tab isn't in front ----------
  const toast = (() => {
    let host, box;
    function ensure() {
      if (host?.isConnected) return;
      host = document.createElement('div');
      host.dataset.fxToast = '';
      host.style.cssText = 'all:initial;position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483001;';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = L(`<style>
        .t{display:flex;align-items:center;gap:12px;margin-top:8px;padding:12px 16px;border-radius:16px;background:rgba(16,16,19,.72);-webkit-backdrop-filter:blur(20px) saturate(1.5);backdrop-filter:blur(20px) saturate(1.5);color:#fff;
           border:1px solid rgba(255,255,255,.13);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 12px 36px rgba(0,0,0,.55);font:500 12.5px/1.45 "JetBrains Mono",ui-monospace,Consolas,monospace;max-width:560px;
           animation:in .28s cubic-bezier(.2,.9,.25,1);transition:opacity .2s ease,transform .2s ease}
        .t.out{opacity:0;transform:translateY(8px) scale(.98)}
        @keyframes in{from{opacity:0;transform:translateY(14px) scale(.98)}}
        @media (prefers-reduced-motion:reduce){.t{animation:none;transition:none}}
        .t.ok{border-color:rgba(163,255,60,.6)}
        .x{font:700 10px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px;flex:none}.x i{font-style:normal;color:#FF3B30}
        .t b{color:#fff} code{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.13);padding:2px 6px;border-radius:6px;font-size:12px;color:#A3FF3C}
        small{color:#777}
        button{flex:none;border:1px solid rgba(255,255,255,.13);border-radius:99px;padding:7px 12px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;
          font:400 9px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}
        button:active{background:#FF3B30;border-color:#FF3B30}
        button.cl{width:26px;height:26px;padding:0;margin-left:-4px;display:grid;place-items:center;font:600 11px/1 "JetBrains Mono",monospace;letter-spacing:0;color:#999;background:transparent;border-color:transparent}
        button.cl:hover{color:#fff;background:rgba(255,255,255,.08)}
        button.cl:active{background:rgba(255,255,255,.14);border-color:transparent}
      </style><div class="w"></div>`);
      box = root.querySelector('.w');
      document.documentElement.appendChild(host);
    }
    return {
      show(html, ms = 5000, action, cls = '') {
        ensure();
        const el = document.createElement('div');
        el.className = 't ' + cls;
        el.innerHTML = L(`<span class="x">FX<i>●</i></span><div>${html}</div>`);
        if (action) {
          const b = document.createElement('button');
          b.textContent = L(action.label);
          b.onclick = () => { action.onClick(); if (!action.keep) gone(el); };
          el.appendChild(b);
        }
        // every toast can be closed at once (in a hidden tab its timer may run late)
        const x = document.createElement('button');
        x.className = 'cl';
        x.title = L('Закрыть');
        x.setAttribute('aria-label', L('Закрыть'));
        x.textContent = '✕';
        x.onclick = () => gone(el);
        el.appendChild(x);
        box.appendChild(el);
        setTimeout(() => gone(el), ms);
        // el.remove() from outside (a toast that's no longer true) also fades out
        el.remove = () => gone(el);
        return el;
      }
    };
  })();
  // a toast fades out, then leaves the page (a timer too: in a background tab transitions may not run)
  function gone(el) {
    if (!el.isConnected || el.classList.contains('out')) return;
    el.classList.add('out');
    const bye = () => Element.prototype.remove.call(el);
    el.addEventListener('transitionend', bye, { once: true });
    setTimeout(bye, 260);
  }

  // Windows/macOS notification via the service worker — visible even while you're in CS2
  function notify(title, message) {
    try { chrome.runtime.sendMessage({ type: 'notify', title: L(title), message: L(message) }, () => void chrome.runtime.lastError); } catch { /* reloaded */ }
  }
  // ---------- state ----------
  let room = null;
  // a pick FACEIT reported before the room was known here (fx:pick came first): used once the room arrives,
  // instead of waiting for the next 5 s fallback poll
  let earlyPick = null;
  window.addEventListener('fx:room', (e) => {
    const next = e.detail;
    if (next?.matchId !== room?.matchId) chatTries = 0;
    else if (next && !next.picked && room.picked) next.picked = room.picked; // keep a pick we already polled
    if (next && !next.picked && earlyPick?.matchId === next.matchId) next.picked = earlyPick.picked;
    room = next; tick();
  });
  // The ticker runs in a Worker: while you're in CS2 the FACEIT tab is hidden, and Chrome slows a hidden
  // tab's own timers down to once a minute after a few minutes — a Worker's timer keeps its pace.
  // The chat check runs every 0.5 s, the rest every second. Falls back to a plain interval.
  let ticks = 0;
  const onTick = () => { ticks++; tick(ticks % 2 === 0); };
  let worker = null, timer = null;
  try {
    worker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 500)'], { type: 'text/javascript' })));
    worker.onmessage = onTick;
    worker.onerror = () => { worker?.terminate(); worker = null; if (!timer) timer = setInterval(onTick, 500); };
  } catch { worker = null; }
  if (!worker) timer = setInterval(onTick, 500);
  const stopTicker = () => { worker?.terminate(); worker = null; clearInterval(timer); timer = null; };

  // FACEIT's own live update (nethook.js): a veto step in this room. If the message itself carries
  // the picked map, it's used right away; otherwise the match is asked for at once, not on the next poll
  document.addEventListener('fx:ws', (e) => {
    if (!room || room.picked || !s.autoChat) return;
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d.ids?.includes(room.matchId)) return;
    const maps = d.veto ? vetoMaps(d.veto) : null;
    if (maps) noteDrops(room.matchId, maps);
    const pick = d.veto && typeof FXApi !== 'undefined' ? vetoPick(d.veto) : null;
    if (pick) { room.picked = pick; tryChat(); return; }
    pollPick(room.matchId, true);
  });
  // nethook.js: the site itself just learned the picked map (its veto history / match response)
  document.addEventListener('fx:pick', (e) => {
    if (room?.picked) return;
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d?.matchId || !d.guid) return;
    const key = String(d.guid).toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
    if (!key) return;
    const picked = { key, label: key[0].toUpperCase() + key.slice(1) };
    if (!room || d.matchId !== room.matchId) { earlyPick = { matchId: d.matchId, picked }; return; }
    room.picked = picked;
    if (s.autoChat) tryChat();
  });
  // the maps banned so far, from FACEIT's own veto history (nethook.js) and its live veto pushes:
  // normalised ids of the dropped maps, for the early position message
  let drops = { id: null, set: new Set() };
  const normId = (x) => String(x || '').toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
  const DROP_RE = /drop|ban/i;
  function noteDrops(id, maps) {
    if (drops.id !== id) drops = { id, set: new Set() };
    const before = drops.set.size;
    for (const m of maps) if (m?.guid && DROP_RE.test(String(m.status || ''))) drops.set.add(normId(m.guid));
    if (drops.set.size !== before && room?.matchId === id && !room.picked && s.autoChat && s.chatEarly > 0) tryChat();
  }
  document.addEventListener('fx:veto', (e) => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (d?.matchId && Array.isArray(d.maps)) noteDrops(d.matchId, d.maps);
  });
  // the same states inside a pushed veto message: an object with entity_type "map" and its entities
  function vetoMaps(text) {
    let found = null;
    const walk = (o, depth) => {
      if (found || !o || typeof o !== 'object' || depth > 8) return;
      if (o.entity_type === 'map' && Array.isArray(o.entities)) { found = o.entities; return; }
      for (const v of Object.values(o)) walk(v, depth + 1);
    };
    try { walk(JSON.parse(text), 0); } catch { /* not JSON */ }
    return found;
  }
  // the early message: "mirage: con, ancient: B" — the maps still in the veto that have a position set,
  // once no more than `chatEarly` of them are left (null while it's too early or nothing to say)
  function earlyMsg() {
    const n = Number(s.chatEarly) || 0;
    if (!n || drops.id !== room.matchId || !room.pool?.length) return null;
    const left = room.pool.filter((m) => !m.ids.some((x) => drops.set.has(x)));
    if (left.length < 2 || left.length > n || left.length === room.pool.length) return null;
    const parts = left.map((m) => {
      const pos = String((s.positions || {})[m.key] || '').trim();
      return pos ? `${String(m.label || m.key).toLowerCase()}: ${pos}` : null;
    }).filter(Boolean);
    return parts.length ? parts.join(', ') : null;
  }
  // the map vote inside a pushed message: an object under "map" with a non-empty pick and the entities
  function vetoPick(text) {
    let found = null;
    const walk = (o, depth) => {
      if (found || !o || typeof o !== 'object' || depth > 8) return;
      const m = o.map;
      if (m && typeof m === 'object' && Array.isArray(m.entities) && (Array.isArray(m.pick) ? m.pick.length : m.pick)) { found = FXApi.pickOf(m); return; }
      for (const v of Object.values(o)) walk(v, depth + 1);
    };
    try { walk(JSON.parse(text), 0); } catch { /* not JSON */ }
    return found;
  }

  function tick(full = true) {
    // extension reloaded: this copy is orphaned, settings are stale — stop acting
    let alive = false;
    try { alive = !!chrome.runtime?.id; } catch { /* orphaned */ }
    if (!alive) { stopTicker(); room = null; return; }
    if (!room || !location.pathname.includes(room.matchId)) return;
    if (s.autoChat) tryChat();
    if (!full) return;
    if (s.autoCopyConnect) tryCopy();
    if (s.autoVeto) tryVeto();
  }

  // ---------- auto-copy server connect ----------
  // FACEIT shows the server in different shapes: steam://connect/IP:PORT/PASS, steam://rungameid/730//+connect%20IP:PORT…,
  // a "connect IP:PORT; password X" line in a dropdown, or just the value of a read-only input / copy button.
  const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const ADDR = '((?:\\d{1,3}\\.){3}\\d{1,3}:\\d{2,5}|[a-z0-9-]+(?:\\.[a-z0-9-]+)+:\\d{2,5})';

  function parseConnect(raw) {
    const s = safeDecode(safeDecode(String(raw || '')));
    const m = s.match(new RegExp('connect[\\s/+:]+' + ADDR, 'i'));
    if (!m) return null;
    const rest = s.slice(m.index + m[0].length);
    const pw = (rest.match(/^\s*;?\s*\+?password\s+([^\s;"'<&]+)/i) || rest.match(/^\/([^\s/?#"'<;&]+)/) || [])[1];
    return `connect ${m[1]}${pw ? `; password ${pw}` : ''}`;
  }

  function findConnect() {
    if (room.connect) return room.connect;
    const sources = [];
    for (const a of document.querySelectorAll('a[href^="steam:"], a[href*="connect"]')) sources.push(a.getAttribute('href'));
    for (const el of document.querySelectorAll('input, textarea')) if (!el.closest(OURS) && el.value) sources.push(el.value);
    for (const el of document.querySelectorAll('[data-clipboard-text], [data-copy], [data-value], [title*="connect" i], [aria-label*="connect" i]')) {
      sources.push(el.getAttribute('data-clipboard-text'), el.getAttribute('data-copy'), el.getAttribute('data-value'), el.getAttribute('title'), el.getAttribute('aria-label'));
    }
    sources.push(document.body.innerText);
    for (const s of sources) { const c = s && parseConnect(s); if (c) return c; }
    // a bare "IP:port" in the server box (no "connect" word): only real game ports
    const bare = document.body.innerText.match(/\b((?:\d{1,3}\.){3}\d{1,3}):(2\d{4})\b/);
    return bare ? `connect ${bare[1]}:${bare[2]}` : null;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* needs focus */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  // The address lives in the match data (clientCustom.server.ip/port) — the same source EXT uses.
  // main.js stops refreshing the room once it's live, so ask for it here every 3 s until it shows up.
  let lastPoll = 0, polled = null;
  async function pollConnect(id) {
    if (Date.now() - lastPoll < 3000 || typeof FXApi === 'undefined') return polled?.id === id ? polled.c : null;
    lastPoll = Date.now();
    try {
      // urgent: past the queue — the room's ten players' stats load at the same moment, and the server
      // address must not wait behind them (the connect toast came seconds late)
      const m = await FXApi.match(id, 2, true);
      if (room?.matchId === id) room.status = m.status || room.status;
      polled = { id, c: m.connect };
    } catch { /* try again next tick */ }
    return polled?.id === id ? polled.c : null;
  }

  let copying = false, waitingFocus = false, readySince = null, waitToast = null;
  async function tryCopy() {
    if (!room) return;   // a timer from a room that was left
    const id = room.matchId;
    if (copying || once.has('copy', id)) return;
    if (/^(FINISHED|CANCELLED|ABORTED)$/i.test(room.status) && !room.connect) return;
    copying = true;
    const fresh = room.connect || await pollConnect(id);
    copying = false;
    // the room was left (or another one opened) while we waited
    if (!room || room.matchId !== id) return;
    // FACEIT sends the server only to players of this match, so that works even without your nickname
    // in the settings; reading the address off the page is only safe when we know you're playing
    if (!fresh && !room.inMatch) return;
    // still picking maps etc.: nothing to copy yet
    // without the address from FACEIT, only a server that is actually up counts (CONFIGURING = still booting)
    if (!fresh && !/^(READY|ONGOING)$/i.test(room.status || '')) return;
    if (fresh) room.connect = fresh;
    readySince = readySince && readySince.id === id ? readySince : { id, t: Date.now() };
    const c = findConnect();
    if (!c) {
      // FACEIT sometimes shows the address only after you open "Connect to server": tell the user once
      if (Date.now() - readySince.t > 15000 && !once.has('nocopy', id)) {
        once.set('nocopy', id);
        toast.show('Сервер готов, но IP не найден на странице.<br><small>Нажмите «Подключиться к серверу» — FACEIT X сразу скопирует connect.</small>', 10000);
      }
      return;
    }
    copying = true;
    const ok = document.hasFocus() && await copyText(c);
    copying = false;
    if (ok) {
      once.set('copy', id);
      waitToast?.remove(); waitToast = null; // "will copy when you're back" is done now

      toast.show(`<b>Connect скопирован</b> <code>${esc(c)}</code><br><small>Откройте консоль CS2 (~) и вставьте Ctrl+V</small>`, 9000,
        { label: 'ЕЩЁ РАЗ', keep: true, onClick: () => copyText(c) }, 'ok');
      if (!document.hasFocus()) notify('FACEIT X · connect скопирован', c);
    } else if (!waitingFocus) {
      // the clipboard only works while the tab is focused — tell the user and retry on return to the tab
      waitingFocus = true;
      notify('FACEIT X · сервер готов', 'Вернитесь во вкладку FACEIT — connect скопируется автоматически');
      waitToast = toast.show(`Сервер готов: <code>${esc(c)}</code><br><small>Буфер обмена доступен только в активной вкладке — скопирую, как только вернётесь</small>`, 15000,
        { label: 'КОПИРОВАТЬ', onClick: () => copyText(c) });
      window.addEventListener('focus', () => { waitingFocus = false; tryCopy(); }, { once: true });
    }
  }
  // ---------- position to chat ----------
  // FACEIT's room shows two chats stacked in the right column: the match chat on top and «Командный чат»
  // (team) below, each with its own textarea — often with the very same placeholder. So the team box is
  // found by its heading: the first chat input that comes after the «Командный чат» title in the page.
  const SEARCH_RE = /поиск|search|найти|find/i;
  const INPUT_SEL = 'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';
  function chatInputs() {
    // Every composer, not only the ones marked enterkeyhint="send": FACEIT may render the general chat
    // and the team chat with different kinds of boxes, and dropping one of them made the team box "not
    // found" — the position then went to the general chat, or nowhere.
    return [...document.querySelectorAll(INPUT_SEL)]
      .filter((el) => !el.closest(OURS) && !SEARCH_RE.test(hintOf(el)));
  }
  function findChatInput() {
    const cands = chatInputs().filter((el) => el.offsetParent);
    return cands.find((el) => el.getAttribute('enterkeyhint') === 'send')
      || cands.find((el) => /сообщ|message|чат|chat|напиш|write|type|комнат|room/i.test(hintOf(el)))
      || cands[0] || null;
  }
  const TEAM_HEAD_RE = /^(командный чат|чат команды|team chat|чат вашей команды)$/i;
  function teamHeading() {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.length < 40 && TEAM_HEAD_RE.test(n.nodeValue.trim()) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) if (!n.parentElement.closest(OURS)) return n.parentElement;
    return null;
  }
  function findTeamInput() {
    const all = chatInputs();
    if (!all.length) return null;
    const head = teamHeading();
    if (head) {
      // stay inside the panel that holds the heading: after it in the page there can be any other
      // textarea (a report form, notes), and writing the position there is worse than not writing it
      const after = (el) => head.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
      let pool = [];
      for (let panel = head.parentElement, i = 0; panel && i < 8; panel = panel.parentElement, i++) {
        const inside = all.filter((el) => panel.contains(el) && after(el));
        if (inside.length) { pool = inside; break; }
      }
      if (!pool.length) pool = all.filter(after);
      if (pool.length) {
        const vis = pool.filter((el) => el.offsetParent);
        return vis.find((el) => el.getAttribute('enterkeyhint') === 'send') || vis[0] || pool[0];
      }
    }
    const named = all.find(isTeamInput);
    if (named) return named;
    // no heading in this language: FACEIT's order is [match chat, team chat]
    return all.length === 2 ? all[1] : null;
  }

  function findSendButton(input) {
    for (let n = input.parentElement, i = 0; n && i < 5; n = n.parentElement, i++) {
      const b = [...n.querySelectorAll('button')].find((x) => /send|отправ/i.test(`${x.getAttribute('aria-label') || ''} ${x.title || ''} ${x.textContent}`));
      if (b) return b;
    }
    return input.closest('form')?.querySelector('button[type="submit"]') || null;
  }

  function sendChat(el, text) {
    el.focus();
    if (el.isContentEditable) {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, text);
    } else {
      // React tracks the value through the native setter; plain `el.value = x` would be ignored
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    for (const type of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, key));
    setTimeout(() => {
      const left = el.isContentEditable ? el.textContent.trim() : el.value.trim();
      if (left === text) findSendButton(el)?.click(); // Enter didn't send — press the send button
    }, 300);
  }

  // ---- team chat only ----
  // The room chat has a channel for the whole match and one for your team. We only ever send to the
  // team channel: switch to its tab (found next to the chat input, by "Команда"/"Team" or your team's
  // name), and if we can't be sure the team channel is active, we don't send at all.
  const TEAM_TAB_RE = /^(команда|моя команда|чат команды|командный чат|союзники|team|my team|team chat)$/i;
  const teamName = () => String(room.teamName || '').trim().toLowerCase();
  const hintOf = (el) => `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.dataset.placeholder || ''}`.toLowerCase();

  function isTeamInput(el) {
    const h = hintOf(el), name = teamName();
    return /команд|team/.test(h) || (name && h.includes(name.replace(/^team_/, '')));
  }

  // a clickable channel tab within the chat panel (searched upwards from the input, never the whole page)
  function findTeamTab(input) {
    const name = teamName(), short = name.replace(/^team_/, '');
    for (let n = input.parentElement, i = 0; n && i < 8; n = n.parentElement, i++) {
      const tab = [...n.querySelectorAll('button, [role="tab"], [role="button"], a, li, [tabindex]')].find((el) => {
        if (el.closest(OURS) || !el.offsetParent || el.contains(input)) return false;
        const t = el.textContent.trim().toLowerCase();
        return t.length <= 40 && (TEAM_TAB_RE.test(t) || (name && (t === name || t === short)));
      });
      if (tab) return tab;
    }
    return null;
  }
  const isActive = (el) => el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('data-state') === 'active' || el.classList.contains('active');

  // the map is known from the veto data the moment it's picked — ask FACEIT every 1.5 s while it's open
  // (`now`: FACEIT just pushed a veto step for this room — ask right away, only one request at a time)
  let pickPoll = 0, pickBusy = false;
  async function pollPick(id, now = false) {
    // FACEIT's match endpoint allows ~12 requests a minute: the pick comes from the site's own responses
    // (fx:pick), this poll is only the fallback
    if (pickBusy || Date.now() - pickPoll < (now ? 400 : 5000) || typeof FXApi === 'undefined') return;
    pickPoll = Date.now();
    pickBusy = true;
    try {
      const m = await FXApi.match(id, 0, true);
      if (room?.matchId !== id) return;
      room.status = m.status || room.status;
      if (m.picked && !room.picked) { room.picked = m.picked; tryChat(); }
    } catch { /* next tick */ } finally { pickBusy = false; }
  }

  let chatHinted = null, switched = null, chatTries = 0, workerTried = null, workerBusy = false, chatOpened = null, standDown = null;
  // run `fn` only if no other faceit.com tab holds this match's chat lock right now ('busy' otherwise)
  function claim(id, fn) {
    try {
      if (navigator.locks?.request) return navigator.locks.request(`fx-chat-${id}`, { ifAvailable: true }, (lock) => (lock ? fn() : 'busy'));
    } catch { /* no Web Locks */ }
    return fn();
  }
  // nethook.js (page side) holds the port to FACEIT's chat worker: ask it to send, wait for its answer
  function viaWorker(roomId, body) {
    workerBusy = true;
    // resolves true only when the message is seen delivered: the worker handed it back (fx:chat-echo) or it
    // shows up in the team chat; handing it to the worker alone proved not enough — it can drop it silently
    return new Promise((done) => {
      const reqId = 'fx' + Date.now() + Math.random().toString(36).slice(2, 6);
      let poll = 0, t2 = 0;
      const finish = (ok) => {
        document.removeEventListener('fx:chat-sent', onSent); document.removeEventListener('fx:chat-echo', onEcho);
        clearTimeout(t); clearTimeout(t2); clearInterval(poll); workerBusy = false; done(ok);
      };
      const onEcho = (e) => { let d; try { d = JSON.parse(e.detail); } catch { return; } if (d?.id === reqId) finish(true); };
      const onSent = (e) => {
        let d; try { d = JSON.parse(e.detail); } catch { return; }
        if (d?.id !== reqId) return;
        clearTimeout(t);
        if (!d.ok) return finish(false);
        poll = setInterval(() => { if (messageShown(body)) finish(true); }, 200);
        t2 = setTimeout(() => finish(false), 4500);
      };
      const t = setTimeout(() => finish(false), 1500); // no page hook (old tab) — use the chat box
      document.addEventListener('fx:chat-sent', onSent);
      document.addEventListener('fx:chat-echo', onEcho);
      document.dispatchEvent(new CustomEvent('fx:chat-send', { detail: JSON.stringify({ id: reqId, roomId, body }) }));
    });
  }
  // our message is on screen in the team chat (below its heading): a leaf that says exactly the text
  function messageShown(text) {
    const head = teamHeading();
    const want = String(text).trim();
    if (!head || !want) return false;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.trim() === want ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest(OURS) || el.closest('textarea, [contenteditable="true"]')) continue;
      if (head.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) return true;
    }
    return false;
  }
  // after typing into the box: Enter may have been swallowed — verify, press the button, then retry once
  function confirmBox(id, el, msg, tries = 0) {
    setTimeout(() => {
      if (room?.matchId !== id) return;
      const left = el.isConnected ? (el.isContentEditable ? el.textContent : el.value).trim() : '';
      if (!left && (messageShown(msg) || !el.isConnected)) return;
      if (left === msg) { // still sitting in the box: not sent
        if (tries < 3) { sendChat(el, msg); return confirmBox(id, el, msg, tries + 1); }
        once.del('chat', id);
        toast.show(`Не удалось отправить <b>${esc(msg)}</b> в чат команды — напишите вручную`, 8000);
        return;
      }
      if (!left) { // box is empty but nothing shown yet: give the chat a moment, then say it out loud
        if (tries < 4) { confirmBox(id, el, msg, tries + 1); return; }
        toast.show(`Позиция <b>${esc(msg)}</b> отправлена, но в командном чате её не видно — проверьте, не ушла ли она в общий чат`, 9000);
        return;
      }
    }, 1200);
  }
  function tryChat() {
    if (!room) return;
    const id = room.matchId;
    if (!room.inMatch || once.has('chat', id)) return;
    // late: the game is over or long under way (e.g. you opened an old room) — don't spam the team
    if (/^(FINISHED|CANCELLED|ABORTED)$/i.test(room.status)) return;
    let msg;
    if (room.picked) {
      msg = String((s.positions || {})[room.picked.key] || '').trim(); // just the position, e.g. "con"
    } else {
      if (/^(VOTING|CONFIGURING|CHECK_IN|CAPTAIN_PICK|READY|)$/i.test(room.status || '')) pollPick(id);
      // faster: during the veto, the positions on all the maps still left — once sent, the pick adds nothing
      msg = earlyMsg();
    }
    if (!msg) return;
    // straight to FACEIT's chat worker (works with the chat panel closed); the chat box is the fallback
    if (standDown === id) return;           // another FACEIT tab on this room is sending it
    if (room.teamId && workerTried !== id) {
      workerTried = id;
      workerBusy = true;
      // two tabs on the same room see the pick at the same instant: a lock shared by all faceit.com tabs
      // lets exactly one of them send (the other stands down; if the first fails, it uses its chat box)
      claim(id, async () => {
        if (once.has('chat', id)) return 'done';
        const ok = await viaWorker(`team-${id}_${room.teamId}@muclight.chat.faceit.com`, msg);
        if (ok) once.set('chat', id);
        return ok;
      }).then((res) => {
        workerBusy = false;
        if (res === 'busy' || res === 'done') { standDown = id; return; }
        if (!res) { tryChat(); return; }
        toast.show(`В чат команды: <b>${esc(msg)}</b>`, 4000, null, 'ok');
      });
      return;
    }
    if (workerTried === id && workerBusy) return;
    // the worker may have delivered it after all (we just couldn't see the echo): don't write it twice
    if (workerTried === id && messageShown(msg)) { once.set('chat', id); return; }
    const team = findTeamInput();
    if (team) {
      once.set('chat', id);
      sendChat(team, msg);
      confirmBox(id, team, msg);
      toast.show(`В чат команды: <b>${esc(msg)}</b>`, 4000, null, 'ok');
      return;
    }
    // A visible «Командный чат» but no box for it yet: never fall back to the general chat box — the
    // position would be posted in front of both teams. The tick repeats; the box appears in a moment.
    const head = teamHeading();
    if (head?.offsetParent) {
      if (++chatTries > 8 && chatHinted !== id + ':team') {
        chatHinted = id + ':team';
        toast.show(`Позиция: <b>${esc(msg)}</b><br><small>Поле командного чата не найдено — откройте его, и сообщение уйдёт само</small>`, 8000);
      }
      return;
    }
    const input = findChatInput();
    // the chat panel is closed: open it with FACEIT's own chat button in the header (what EXT and
    // FACEIT Forecast do) — the team box appears in a moment and the next tick sends
    if (!input && chatOpened !== id) {
      const btn = document.querySelector('div[class*="MainHeader__ChatButtonContainer"] button');
      // the box usually mounts within a frame or two: look again soon, not only on the next 0.5 s tick
      if (btn) { chatOpened = id; btn.click(); setTimeout(tryChat, 200); setTimeout(tryChat, 450); return; }
    }
    if (!input) {
      // the chat may still be mounting: keep trying quietly for a few seconds before bothering you
      if (++chatTries > 8 && chatHinted !== id) {
        chatHinted = id;
        toast.show(`Позиция: <b>${esc(msg)}</b><br><small>Откройте чат комнаты — сообщение уйдёт в чат вашей команды автоматически</small>`, 8000);
      }
      return;
    }
    // other layout: one chat box with channel tabs — switch it to the team channel first
    const tab = findTeamTab(input);
    if (!tab) {
      if (++chatTries > 8 && chatHinted !== id + ':team') {
        chatHinted = id + ':team';
        toast.show(`Не нашёл командный чат — <b>${esc(msg)}</b> не отправлено, чтобы не написать всем.<br><small>Переключите чат на свою команду — отправлю сам</small>`, 10000);
      }
      return;
    }
    if (!isActive(tab)) {
      if (switched?.id !== id) { switched = { id, hint: hintOf(input) }; tab.click(); return; } // send on the next tick
      // after our click the channel must look switched: tab marked active, or the input changed.
      // If FACEIT marks tabs (aria-selected) and ours still says "false", don't risk the general chat.
      const now = findChatInput() || input;
      const changed = hintOf(now) !== switched.hint || isTeamInput(now);
      if (!changed && tab.getAttribute('aria-selected') === 'false') return;
    }
    once.set('chat', id);
    const box = findChatInput() || input;
    sendChat(box, msg);
    confirmBox(id, box, msg);
    toast.show(`В чат команды: <b>${esc(msg)}</b>`, 4000, null, 'ok');
  }
  // ---------- auto veto (captain only) ----------
  function isClickable(el) {
    if (!el.isConnected || !el.offsetParent || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    const cs = getComputedStyle(el);
    return cs.pointerEvents !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) >= 0.5;
  }

  // the clickable element whose visible text is exactly the map name
  function findMapButton(label) {
    const want = label.trim().toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.trim().toLowerCase() === want ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    while (walker.nextNode()) {
      for (let el = walker.currentNode.parentElement, i = 0; el && i < 6; el = el.parentElement, i++) {
        if (el.closest(OURS)) break;
        if (el.matches('button, [role="button"], a, [tabindex]') || getComputedStyle(el).cursor === 'pointer') {
          if (isClickable(el)) return el;
          break;
        }
      }
    }
    return null;
  }

  // if FACEIT asks to confirm the ban after selecting the map
  function clickConfirm() {
    const b = [...document.querySelectorAll('button, [role="button"]')]
      .find((x) => !x.closest(OURS) && isClickable(x) && /^(бан|ban|забанить|запретить|veto|drop|подтвердить|confirm)$/i.test(x.textContent.trim()));
    b?.click();
  }

  // names of the maps in the player's own ban list, for when the stats (and their labels) aren't there
  const MAP_LABEL = { ancient: 'Ancient', anubis: 'Anubis', cache: 'Cache', dust2: 'Dust2', inferno: 'Inferno', mirage: 'Mirage', nuke: 'Nuke', vertigo: 'Vertigo' };
  let vetoBusy = false, cancelled = null, lastTry = { label: null, t: 0 };
  function tryVeto() {
    if (!room) return;
    const id = room.matchId;
    if (vetoBusy || cancelled === id || !room.inMatch || !room.isCaptain || room.picked) return;
    if (!/^VOTING$/i.test(room.status)) return;

    // worst map for my team first; with the player's own list, his maps go first in his order
    const stats = [...(room.advisor || [])].sort((x, y) => x.adv - y.adv);
    const mine = s.vetoMode === 'mine' && Array.isArray(s.vetoOrder)
      ? s.vetoOrder.map((k) => stats.find((m) => m.key === k) || (MAP_LABEL[k] && { key: k, label: MAP_LABEL[k] })).filter(Boolean) : [];
    const order = [...mine, ...stats.filter((m) => !mine.some((x) => x.key === m.key))];
    if (!order.length) return;
    for (const m of order) {
      const el = findMapButton(m.label);
      if (!el) continue; // already banned / not clickable right now
      if (lastTry.label === m.label && Date.now() - lastTry.t < 10000) return; // last click didn't take (not our turn yet)
      vetoBusy = true;
      const n = mine.indexOf(m);
      const why = n >= 0 ? `№${n + 1} в вашем списке банов` : 'Худшая карта для вашей команды по статистике';
      toast.show(`Авто-бан: <b>${esc(m.label)}</b> через 3 сек.<br><small>${why}</small>`, 3000,
        { label: 'Отмена', onClick: () => { cancelled = id; toast.show('Авто-вето отключено для этого матча', 3000); } });
      setTimeout(() => {
        if (cancelled === id || !isClickable(el)) { vetoBusy = false; return; }
        lastTry = { label: m.label, t: Date.now() };
        el.click();
        setTimeout(clickConfirm, 500);
        setTimeout(() => { vetoBusy = false; }, 2500);
      }, 3000);
      return;
    }
  }
})();
