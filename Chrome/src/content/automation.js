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
    chatTemplate: '',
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
    set(kind, id) { try { localStorage.setItem(`fx:${kind}:${id}`, '1'); } catch { /* storage blocked */ } }
  };
  // forget matches older than a few days (keys are tiny, but don't let them pile up forever)
  try {
    const seenAt = JSON.parse(localStorage.getItem('fx:once:t') || '{}'), now = Date.now();
    for (const k of Object.keys(localStorage)) if (/^fx:(copy|chat|nocopy|chat-attempt):/.test(k) && !seenAt[k]) seenAt[k] = now;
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
        .t{display:flex;align-items:center;gap:12px;margin-top:8px;padding:12px 16px;border-radius:16px;background:#1b1b1d;color:#fff;
           border:1px solid rgba(255,255,255,.13);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 12px 36px rgba(0,0,0,.55);font:500 12.5px/1.45 "JetBrains Mono",ui-monospace,Consolas,monospace;max-width:560px;
           animation:in .28s cubic-bezier(.2,.9,.25,1);transition:opacity .2s ease,transform .2s ease}
        .t.out{opacity:0;transform:translateY(8px) scale(.98)}
        @keyframes in{from{opacity:0;transform:translateY(14px) scale(.98)}}
        @media (prefers-reduced-motion:reduce){.t{animation:none;transition:none}}
        .t.ok{border-color:rgba(163,255,60,.6)}
        .x{font:700 10px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px;flex:none}.x i{font-style:normal;color:#ff534c}
        .t b{color:#fff} code{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.13);padding:2px 6px;border-radius:6px;font-size:12px;color:#A3FF3C}
        small{color:#777}
        button{flex:none;border:1px solid rgba(255,255,255,.13);border-radius:99px;padding:7px 12px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;
          font:400 9px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}
        button:active{background:#FF3B30;border-color:#ff534c}
        button.cl{width:26px;height:26px;padding:0;margin-left:-4px;display:grid;place-items:center;font:600 11px/1 "JetBrains Mono",monospace;letter-spacing:0;color:#999;background:transparent;border-color:transparent}
        button.cl:hover{color:#fff;background:rgba(255,255,255,.08)}
        button.cl:active{background:rgba(255,255,255,.14);border-color:transparent}
      ${FXUI.NOTICE}</style><div class="w"></div>`);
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
    if (next && next.matchId === room?.matchId && !next.picked && room.picked) next.picked = room.picked; // keep a pick we already polled
    if (next && !next.picked && earlyPick?.matchId === next.matchId) next.picked = resolveMapPick(next.voting, earlyPick.guid);
    if (next?.matchId === room?.matchId && !next?.voting?.entities?.length && room?.voting?.entities?.length) next.voting = room.voting;
    room = next;
    if (room && !validPick(room.picked)) room.picked = null;
    if (room) noteVeto(room.matchId, room.voting);
    tick();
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
    const voting = d.veto ? vetoMaps(d.veto) : null;
    if (voting) noteVeto(room.matchId, voting);
    const guid = voting?.entities?.find((map) => /^pick(?:ed)?$/i.test(map?.status))?.guid;
    const pick = resolveMapPick(voting, guid) ||
      (d.veto && typeof FXApi !== 'undefined' ? vetoPick(d.veto) : null);
    if (validPick(pick)) { room.picked = pick; tryChat(); return; }
    if (voting) tryChat();
    pollPick(room.matchId, true);
  });
  // nethook.js: the site itself just learned the picked map (its veto history / match response)
  document.addEventListener('fx:pick', (e) => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d?.matchId || !d.guid) return;
    if (!room || d.matchId !== room.matchId) { earlyPick = { matchId: d.matchId, guid: d.guid }; return; }
    if (!room.picked) room.picked = resolveMapPick(room.voting, d.guid) ||
      resolveMapPick(drops.id === d.matchId ? drops : null, d.guid);
    if (s.autoChat) tryChat();
  });
  // the maps banned so far, from FACEIT's own veto history (nethook.js) and its live veto pushes:
  // normalised ids of the dropped maps, for the early position message
  let drops = { id: null, set: new Set(), entities: [] };
  const normId = (x) => String(x || '').toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
  const mapIds = (m) => [m?.guid, m?.game_map_id, m?.class_name, m?.name].filter(Boolean).map(normId);
  const validPick = (pick) => pick?.key && !/^[a-f0-9]{32}$/i.test(pick.key);
  function resolveMapPick(voting, guid) {
    const key = normId(guid);
    if (!key) return null;
    const entity = voting?.entities?.find((map) => mapIds(map).includes(key));
    if (!entity && /^[0-9a-f-]{36}$/i.test(guid)) return null;
    const pick = {
      key: normId(entity?.class_name || entity?.game_map_id || entity?.name || key),
      label: entity?.name || key
    };
    return validPick(pick) ? pick : null;
  }
  const DROP_RE = /drop|ban/i;
  function noteVeto(id, voting) {
    if (!voting || (room?.matchId !== id && !location.pathname.includes(id))) return;
    if (drops.id !== id) drops = { id, set: new Set(), entities: [] };
    const entities = Array.isArray(voting.entities) ? voting.entities : [];
    if (entities.length >= drops.entities.length) drops.entities = entities;
    for (const m of entities) {
      if (DROP_RE.test(String(m?.status || ''))) mapIds(m).forEach((key) => drops.set.add(key));
    }
    const removed = Array.isArray(voting.drop) ? voting.drop : [voting.drop];
    for (const m of removed) {
      if (typeof m === 'string') drops.set.add(normId(m));
      else mapIds(m).forEach((key) => drops.set.add(key));
    }
  }
  document.addEventListener('fx:veto', (e) => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d?.matchId || !Array.isArray(d.maps)) return;
    noteVeto(d.matchId, { entities: d.maps });
    if (room?.matchId !== d.matchId) return;
    const picked = d.maps.find((m) => /^pick(?:ed)?$/i.test(m?.status));
    if (!room.picked && picked) room.picked = resolveMapPick({ entities: d.maps }, picked.guid);
    tryChat();
  });
  // the same states inside a pushed veto message: an object with entity_type "map" and its entities
  function vetoMaps(text) {
    let found = null;
    const walk = (o, depth) => {
      if (found || !o || typeof o !== 'object' || depth > 8) return;
      if (o.entity_type === 'map' && Array.isArray(o.entities)) { found = o; return; }
      if (Array.isArray(o.map?.entities) || Array.isArray(o.map?.drop)) { found = o.map; return; }
      for (const v of Object.values(o)) walk(v, depth + 1);
    };
    try { walk(JSON.parse(text), 0); } catch { /* not JSON */ }
    return found;
  }
  // the early message: "mirage: con, ancient: B" — the maps still in the veto that have a position set,
  // once no more than `chatEarly` of them are left (null while it's too early or nothing to say)
  function earlyMsg() {
    const n = Number(s.chatEarly) || 0;
    if (!n || drops.id !== room.matchId) return null;
    const pool = room.voting?.entities?.length ? room.voting.entities : drops.entities;
    const left = pool.filter((m) => !mapIds(m).some((key) => drops.set.has(key)));
    if (left.length < 2 || left.length > n) return null;
    const parts = left.map((m) => {
      const key = normId(m.class_name || m.game_map_id || m.name || m.guid);
      const pos = String((s.positions || {})[key] || '').trim();
      return pos ? `${String(m.name || key).toLowerCase()}: ${pos}` : null;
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
  const INPUT_SEL = 'textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable="plaintext-only"]';
  const TEAM_HEAD = /^(командный чат|чат команды|team chat|чат вашей команды)$/i;
  const ROOM_HEAD = /^(чат комнаты|чат матча|room chat|match chat)$/i;
  const TEAM_TAB = /^(команда|моя команда|чат команды|командный чат|союзники|team|my team|team chat)$/i;
  const hintOf = (el) => [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.dataset.placeholder]
    .filter(Boolean).join(' ').toLowerCase();
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const draft = (el) => (el.isContentEditable ? el.textContent : el.value || '').trim();

  function chatHeadings() {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (TEAM_HEAD.test(n.nodeValue.trim()) || ROOM_HEAD.test(n.nodeValue.trim()))
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    const heads = [];
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (el && !el.closest(OURS) && visible(el)) heads.push({ el, team: TEAM_HEAD.test(n.nodeValue.trim()) });
    }
    return heads;
  }

  function chatInputs() {
    return [...document.querySelectorAll(INPUT_SEL)].filter((el) =>
      !el.closest(OURS + ', [role="dialog"]') && visible(el) && !el.disabled && !el.readOnly &&
      !/поиск|search|найти|find/i.test(hintOf(el)) &&
      (el.tagName !== 'INPUT' || el.getAttribute('enterkeyhint') === 'send' || /сообщ|message|чат|chat|команд|team|переговор/.test(hintOf(el))));
  }

  function teamChat(inputs, heads) {
    for (const { el: head, team } of heads) {
      if (!team) continue;
      for (let panel = head.parentElement, depth = 0; panel && panel !== document.body && depth < 8; panel = panel.parentElement, depth++) {
        if (heads.some((h) => h.el !== head && panel.contains(h.el))) break;
        const boxes = inputs.filter((el) => panel.contains(el));
        if (boxes.length === 1 && (head.compareDocumentPosition(boxes[0]) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          return { input: boxes[0], panel };
        }
        if (boxes.length) break;
      }
    }
    const name = String(room?.teamName || '').trim().toLowerCase();
    for (const input of inputs) {
      for (let panel = input.parentElement, depth = 0; panel && panel !== document.body && depth < 8; panel = panel.parentElement, depth++) {
        if (inputs.some((el) => el !== input && panel.contains(el))) break;
        const tab = [...panel.querySelectorAll('[role="tab"], button[aria-pressed], button[aria-selected]')].find((el) => {
          const label = (el.getAttribute('aria-label') || el.textContent).trim().toLowerCase();
          return visible(el) && (TEAM_TAB.test(label) || (name && (label === name || label === name.replace(/^team_/, ''))));
        });
        if (!tab) continue;
        if (tab.getAttribute('aria-selected') === 'true' || tab.getAttribute('aria-pressed') === 'true' ||
            tab.getAttribute('data-state') === 'active') return { input, panel };
        return { tab };
      }
    }
    return null;
  }

  function sendButton(input, panel) {
    for (let el = input.parentElement; el; el = el.parentElement) {
      const button = [...el.querySelectorAll('button')].find((b) => visible(b) && !b.disabled &&
        b.getAttribute('aria-disabled') !== 'true' &&
        (/^(send|send message|отправить|отправить сообщение)$/i.test((b.getAttribute('aria-label') || b.title || b.textContent).trim()) ||
          (b.type === 'submit' && b.form && b.form === input.closest('form'))));
      if (button) return button;
      if (el === panel) break;
    }
    return null;
  }

  function fillComposer(input, text) {
    if (input.isContentEditable) {
      if (!document.hasFocus()) return false;
      input.focus();
      document.execCommand('insertText', false, text);
      return draft(input) === text;
    }
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return draft(input) === text;
  }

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
      if (validPick(m.picked)) room.picked = m.picked;
      if (m.voting?.entities?.length) room.voting = m.voting;
      noteVeto(id, m.voting);
      tryChat();
      if (room.picked || /^(FINISHED|CANCELLED|ABORTED)$/i.test(room.status)
        || !s.autoChat || once.has('chat', id) || earlyMsg()
        || (!s.chatEarly && !/^(VOTING|CONFIGURING|READY|ONGOING)$/i.test(room.status))) return;
      const history = await FXApi.mapVeto(id);
      if (!history || room?.matchId !== id || room.picked) return;
      const entities = history.entities || [];
      const picked = entities.find((map) => /^pick(?:ed)?$/i.test(map?.status))?.guid;
      if (picked) room.picked = resolveMapPick(room.voting, picked) || resolveMapPick(history, picked);
      noteVeto(id, history);
      tryChat();
    } catch { /* next tick */ } finally { pickBusy = false; }
  }

  let chat = null, chatBusy = false;
  const chatOwner = Math.random().toString(36).slice(2);
  function reserveChat(id, now, duration = 0) {
    try {
      const key = `fx:chat-attempt:${id}`;
      const active = JSON.parse(localStorage.getItem(key) || 'null');
      if (active && active.owner !== chatOwner && active.until > now) return false;
      if (duration) localStorage.setItem(key, JSON.stringify({ owner: chatOwner, until: now + duration }));
    } catch { /* local storage unavailable */ }
    return true;
  }
  const CONFIRM_MS = 6500;
  const teamRoom = (id, team) => `team-${id}_${team}@muclight.chat.faceit.com`;

  function claim(id, fn) {
    return navigator.locks?.request
      ? navigator.locks.request(`fx-chat-${id}`, { ifAvailable: true }, (lock) => lock && fn())
      : fn();
  }

  function chatAllowed(id) {
    if (!room?.inMatch || room.matchId !== id || !s.autoChat || once.has('chat', id)) return false;
    if (!location.pathname.split('/').includes(id)) return false;
    if (/^(FINISHED|CANCELLED|ABORTED)$/i.test(room.status)) return false;
    return !/^ONGOING$/i.test(room.status) || !room.startedAt || Date.now() - room.startedAt < 5 * 60_000;
  }

  function delivered(state) {
    if (once.has('chat', state.id)) return;
    once.set('chat', state.id);
    state.done = true;
    if (chat === state && location.pathname.split('/').includes(state.id)) {
      toast.show(`В чат команды: <b>${esc(state.msg)}</b>`, 4000, null, 'ok');
    }
  }

  function workerAttempt(state) {
    const requestId = 'fx' + Date.now() + Math.random().toString(36).slice(2, 8);
    state.requestId = requestId;
    let accepted = false;
    function ack(e) {
      try {
        const d = JSON.parse(e.detail);
        if (d.id === requestId) accepted = d.ok === true;
      } catch { /* malformed event */ }
    }
    document.addEventListener('fx:chat-sent', ack);
    try {
      document.dispatchEvent(new CustomEvent('fx:chat-send', {
        detail: JSON.stringify({ id: requestId, roomId: teamRoom(state.id, room.teamId), body: state.msg })
      }));
    } finally { document.removeEventListener('fx:chat-sent', ack); }
    return accepted;
  }

  document.addEventListener('fx:chat-echo', (e) => {
    try {
      const d = JSON.parse(e.detail);
      if (chat?.requestId && d.id === chat.requestId) delivered(chat);
    } catch { /* malformed event */ }
  });

  function ownMessageShown(target, text) {
    if (!target?.panel.isConnected || !room?.myNickname) return false;
    const { input, panel } = target;
    const names = new Set(room.teamMembers);
    let author;
    const w = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      if (input.contains(n) || !n.parentElement || n.parentElement.closest(OURS)) continue;
      const value = n.nodeValue.trim();
      // FACEIT shows the sender once above a group of consecutive messages.
      if (value === text && author === room.myNickname) return true;
      if (names.has(value.toLowerCase())) author = value.toLowerCase();
    }
    return false;
  }

  function checkComposer(state, now) {
    const attempt = state.box;
    if (!attempt) return false;
    const { input, until } = attempt;
    if (now < until) return true;
    if (!input.isConnected || draft(input) !== state.msg) {
      // The app consumed the draft or the user edited it. Keep watching for confirmation.
      if (!state.uncertain) reserveChat(state.id, now, 5 * 60_000);
      state.uncertain = true;
    }
    if (state.uncertain || state.boxTries >= (state.workerAccepted ? 1 : 2)) {
      if (!state.deliveryWarning) {
        state.deliveryWarning = true;
        reserveChat(state.id, now, 5 * 60_000);
        toast.show(`FACEIT не подтвердил авто-колл: <b>${esc(state.msg)}</b><br><small>Проверьте командный чат</small>`, 9500);
      }
      return true;
    }
    return false;
  }

  function attemptChat(state) {
    if (!chatAllowed(state.id) || state.done) return;
    const now = Date.now();
    if (!reserveChat(state.id, now)) return;
    const inputs = chatInputs();
    const heads = chatHeadings();
    const target = teamChat(inputs, heads);
    if (ownMessageShown(target?.input ? target : state.box, state.msg)) {
      delivered(state);
      return;
    }
    if (checkComposer(state, now) || now < state.waitUntil) return;
    if (target?.input) {
      const { input, panel } = target;
      const left = draft(input);
      if (!left || (state.box?.input === input && left === state.msg)) {
        if (left || fillComposer(input, state.msg)) {
          state.box = { input, panel, until: now + CONFIRM_MS };
          state.boxTries++;
          reserveChat(state.id, now, CONFIRM_MS + 2500);
          const button = sendButton(input, panel);
          if (button) button.click();
          else input.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
          }));
          return;
        }
      }
    }
    // Send through the connected team chat while FACEIT is still mounting its editor.
    // Keep an existing draft intact and use the composer when it is ready.
    if (!target?.input && !state.box && !state.workerAccepted && room.teamId && now >= state.workerAt) {
      state.workerAt = now + 2500;
      if (workerAttempt(state)) {
        state.workerAccepted = true;
        state.waitUntil = now + CONFIRM_MS;
        reserveChat(state.id, now, 5 * 60_000);
        return;
      }
    }
    if (target?.tab && state.tab !== target.tab) {
      state.tab = target.tab;
      target.tab.click();
    } else if (!inputs.length && !heads.length && !state.opened && document.visibilityState === 'visible') {
      const btn = document.querySelector('div[class*="MainHeader__ChatButtonContainer"] button');
      if (btn) { state.opened = true; btn.click(); }
    }
    if (!state.warned && now - state.since >= 10_000) {
      state.warned = true;
      toast.show(`Авто-колл ожидает командный чат: <b>${esc(state.msg)}</b><br><small>Откройте чат команды и освободите поле ввода</small>`, 9500);
      if (document.hidden) notify('FACEIT X · авто-колл ожидает', 'Откройте командный чат FACEIT');
    }
  }

  function tryChat() {
    const id = room?.matchId;
    if (!id || !chatAllowed(id) || chatBusy) return;
    if (!room.picked && /^(VOTING|CONFIGURING|CHECK_IN|CAPTAIN_PICK|READY|ONGOING|)$/i.test(room.status || '')) pollPick(id);
    const pos = room.picked ? String((s.positions || {})[room.picked.key] || '').trim() : earlyMsg();
    if (chat?.id !== id) chat = null;
    if (!pos && !chat?.box && !chat?.workerAccepted) return;
    const template = typeof s.chatTemplate === 'string' ? s.chatTemplate.trim() : '';
    const msg = template ? template.replaceAll('{positions}', () => pos) : pos;
    if (!chat || (chat.msg !== msg && !chat.box && !chat.workerAccepted)) {
      chat = { id, msg, since: Date.now(), workerAt: 0, waitUntil: 0, boxTries: 0 };
    }
    const state = chat;
    chatBusy = true;
    Promise.resolve().then(() => claim(id, () => {
      if (chat === state) attemptChat(state);
    })).catch(() => { /* retry on the next trigger */ }).finally(() => { chatBusy = false; });
  }

  window.addEventListener('focus', tryChat);
  window.addEventListener('pageshow', tryChat);
  document.addEventListener('visibilitychange', tryChat);
  document.addEventListener('resume', tryChat);
  document.addEventListener('fx:chat-ready', () => {
    if (chat && !chat.workerAccepted) chat.workerAt = 0;
    tryChat();
  });
  document.addEventListener('input', (e) => {
    if (chat && e.isTrusted && e.target.matches?.(INPUT_SEL)) tryChat();
  });
  new MutationObserver((changes) => {
    if (!chat || !room || !chatAllowed(chat.id)) return;
    if (changes.some(({ target, addedNodes }) => chat.box?.panel.contains(target) ||
        target.matches?.(INPUT_SEL) || [...addedNodes].some((node) =>
          node.matches?.(INPUT_SEL) || node.querySelector?.(INPUT_SEL)))) tryChat();
  }).observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['disabled', 'readonly', 'contenteditable'] });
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
  const MAP_LABEL = { ancient: 'Ancient', anubis: 'Anubis', cache: 'Cache', dust2: 'Dust2', inferno: 'Inferno', mirage: 'Mirage', nuke: 'Nuke', overpass: 'Overpass', vertigo: 'Vertigo' };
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
