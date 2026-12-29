// FACEIT X — runs in the page itself (MAIN world), at document_start.
// FACEIT measures your ping to every server location on its own and reports it back
// (POST /api/location/v1/latency-samples, /api/queue/v1/player, /api/play-preferences/v1/preferences).
// We only read those outgoing request bodies and pass them to the extension as a `fx:pings` event —
// nothing is changed or sent anywhere. Same idea EXT and FACEIT Forecast use.
(() => {
  'use strict';
  if (window.__fxNetHook) return;
  window.__fxNetHook = true;

  const PING_URL = /\/api\/(?:location\/v\d+\/latency-samples|queue\/v\d+\/player|play-preferences\/v\d+\/preferences)\b/;
  const emit = (url, body) => {
    if (typeof body !== 'string' || body.length > 200000) return;
    // detail as a string: Firefox hides the fields of page-made objects from the extension
    try { document.dispatchEvent(new CustomEvent('fx:pings', { detail: JSON.stringify({ url: String(url), body }) })); } catch { /* ignore */ }
  };

  // Your party (who's queueing with you) comes in FACEIT's own matchmaking / party responses.
  // The last one is kept so the extension can ask for it again ("fx:party?") after it loads.
  const PARTY_URL = /\/api\/(?:matchmaking-bff\/v\d+\/.*\/matchmakings|users\/v\d+\/users\/[^/]+\/party)(?:[?#]|$)/;
  let lastParty = null;
  const emitParty = (url, text) => {
    if (typeof text !== 'string' || text.length > 500000) return;
    lastParty = { url: String(url), body: text };
    try { document.dispatchEvent(new CustomEvent('fx:party', { detail: JSON.stringify(lastParty) })); } catch { /* ignore */ }
  };
  document.addEventListener('fx:party?', () => { if (lastParty) emitParty(lastParty.url, lastParty.body); });

  // The picked map, from FACEIT's own responses: the page re-reads the veto history
  // (/api/democracy/v1/match/<id>/history) and the match itself on every veto step, so the pick shows up
  // here the moment the site learns it — no request of ours. Passed on as `fx:pick` { matchId, guid }.
  const PICK_URL = /\/api\/(?:democracy\/v\d+\/match\/([^/?#]+)\/history|match\/v\d+\/match\/([^/?#]+))(?:[?#]|$)/;
  const emitPick = (url, text) => {
    try {
      const m = String(url).match(PICK_URL);
      if (!m || (typeof text === 'string' && text.length > 2000000)) return;
      const d = typeof text === 'string' ? JSON.parse(text) : text;
      const p = d?.payload ?? d;
      let guid = null;
      if (m[1]) {
        const t = (p?.tickets || []).find((x) => x?.entity_type === 'map');
        guid = (t?.entities || []).find((x) => /^pick(?:ed)?$/i.test(x?.status))?.guid || null;
        // every map's state so far (banned ones too): the early position message needs the maps still left
        const maps = (t?.entities || []).filter((x) => x?.guid).map((x) => ({
          guid: String(x.guid), status: String(x.status || ''), name: x.name,
          class_name: x.class_name, game_map_id: x.game_map_id
        }));
        if (maps.length) document.dispatchEvent(new CustomEvent('fx:veto', { detail: JSON.stringify({ matchId: m[1], maps }) }));
      } else {
        const pick = p?.voting?.map?.pick;
        guid = (Array.isArray(pick) ? pick[0] : pick) || null;
      }
      if (guid) document.dispatchEvent(new CustomEvent('fx:pick', { detail: JSON.stringify({ matchId: m[1] || m[2], guid: String(guid) }) }));
    } catch { /* never break FACEIT */ }
  };

  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__fxPickCleanup?.();
    if (PICK_URL.test(String(url || ''))) {
      const onLoad = () => {
        if (this.status < 200 || this.status >= 300) return;
        if (this.responseType === 'json') emitPick(url, this.response);
        else if (!this.responseType || this.responseType === 'text') emitPick(url, this.responseText);
      };
      this.addEventListener('load', onLoad, { once: true });
      this.__fxPickCleanup = () => this.removeEventListener('load', onLoad);
    }
    this.__fxPing = !/^(GET|HEAD)$/i.test(String(method || '')) && PING_URL.test(String(url || '')) ? String(url) : null;
    if (PARTY_URL.test(String(url || '')) && !this.__fxParty) {
      this.__fxParty = true;
      this.addEventListener('load', () => { try { if (this.status < 300 && (this.responseType === '' || this.responseType === 'text')) emitParty(url, this.responseText); } catch { /* ignore */ } });
    }
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (this.__fxPing) emit(this.__fxPing, body);
    return send.apply(this, arguments);
  };

  // The room's live updates (the veto: every ban, the picked map) come over FACEIT's WebSocket the moment
  // they happen — also in a hidden tab, where timers crawl. Any message that names a match passes on as
  // `fx:ws` (the match ids, and the message itself when it carries a veto), so the extension reacts at
  // once instead of on its next poll. The socket sends binary frames with JSON inside; read as text.
  // Read only; nothing is changed or sent.
  const MATCH_ID = /\b1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
  const latin = typeof TextDecoder === 'function' ? new TextDecoder('latin1') : null;
  const onText = (d) => {
    const ids = d.match(MATCH_ID);
    if (!ids) return;
    // a binary frame has a few framing bytes and the event's name around the JSON: keep the JSON itself
    const a = d.indexOf('{'), b = d.lastIndexOf('}');
    const json = a >= 0 && b > a ? d.slice(a, b + 1) : d;
    const veto = /"(pick|drop|entities)"\s*:/.test(json) ? json : null;
    document.dispatchEvent(new CustomEvent('fx:ws', { detail: JSON.stringify({ ids: [...new Set(ids)], veto }) }));
  };
  const onBin = (buf) => { try { if (latin && buf.byteLength < 300000) onText(latin.decode(buf)); } catch { /* ignore */ } };
  const onWs = (e) => {
    try {
      const d = e.data;
      if (d instanceof ArrayBuffer) return onBin(d);
      if (typeof Blob === 'function' && d instanceof Blob) { if (d.size < 300000) d.arrayBuffer().then(onBin, () => {}); return; }
      if (typeof d === 'string' && d.length <= 300000) onText(d);
    } catch { /* never break FACEIT */ }
  };
  const WS = window.WebSocket;
  if (WS) {
    const Hooked = function (url, protocols) {
      const ws = protocols === undefined ? new WS(url) : new WS(url, protocols);
      try { ws.addEventListener('message', onWs); } catch { /* ignore */ }
      return ws;
    };
    Hooked.prototype = WS.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Hooked[k] = WS[k];
    window.WebSocket = Hooked;
  }

  // FACEIT's chat lives in a SharedWorker ("ChatWorker…") that holds the XMPP connection; the page talks
  // to it over a MessagePort ({ type: 'SEND_MESSAGE', roomId, body } is what the chat box itself sends).
  // We keep that port, so the extension can post your position to the team room even while the chat
  // panel is closed: `fx:chat-send` { id, roomId, body } → the same command → `fx:chat-sent` { id, ok }.
  let chatPort = null, chatStatus = '';
  const watchPort = (port) => {
    chatPort = port;
    chatStatus = '';
    try {
      port.addEventListener('message', (e) => {
        if (chatPort !== port) return;
        const type = String(e.data?.type || '');
        if (type === 'STATUS') {
          chatStatus = String(e.data.status || '');
          if (/^connected$/i.test(chatStatus)) document.dispatchEvent(new Event('fx:chat-ready'));
        }
        if (!pending || /^(STATUS|PRESENCE|TYPING|READ|ACK)$/i.test(type)) return;
        if (hasChatEcho(e.data, pending)) pending.echo();
      });
      port.start?.();
    } catch { /* ignore */ }
    document.dispatchEvent(new Event('fx:chat-ready'));
  };
  let pending = null;

  function hasChatEcho(value, message, inheritedRoom, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 7) return false;
    const room = value.roomId ?? value.room ?? value.to ?? inheritedRoom;
    return (room === message.room && value.body === message.body) ||
      Object.values(value).some((child) => hasChatEcho(child, message, room, depth + 1));
  }
  const isChat = (url, opts) => /chat/i.test(String(typeof opts === 'string' ? opts : opts?.name || '')) || /chat\.worker/i.test(String(url));
  for (const [key, getPort] of [['SharedWorker', (w) => w.port], ['Worker', (w) => w]]) {
    const W0 = window[key];
    if (!W0) continue;
    const Hooked = function (url, opts) {
      const w = opts === undefined ? new W0(url) : new W0(url, opts);
      try { if (isChat(url, opts)) watchPort(getPort(w)); } catch { /* ignore */ }
      return w;
    };
    Hooked.prototype = W0.prototype;
    window[key] = Hooked;
  }
  document.addEventListener('fx:chat-send', (e) => {
    let d = null, ok = false;
    try {
      d = JSON.parse(e.detail);
      // the worker drops a message silently when it isn't connected: say so, the extension then uses the chat box
      if (chatPort && d?.roomId && d?.body && /^connected$/i.test(chatStatus)) {
        const id = d.id;
        const echo = () => { if (pending?.id !== id) return; pending = null; try { document.dispatchEvent(new CustomEvent('fx:chat-echo', { detail: JSON.stringify({ id }) })); } catch { /* ignore */ } };
        pending = { id, body: String(d.body), room: String(d.roomId), echo };
        setTimeout(() => { if (pending?.id === id) pending = null; }, 15_000);
        chatPort.postMessage({ type: 'SEND_MESSAGE', body: String(d.body), roomId: String(d.roomId), requestMarker: true });
        ok = true;
      }
    } catch { ok = false; }
    try { document.dispatchEvent(new CustomEvent('fx:chat-sent', { detail: JSON.stringify({ id: d?.id, ok, status: chatStatus, port: !!chatPort }) })); } catch { /* ignore */ }
  });

  const fetch0 = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      const method = init?.method || input?.method || 'GET';
      if (!/^(GET|HEAD)$/i.test(method) && PING_URL.test(url)) {
        if (typeof init?.body === 'string') emit(url, init.body);
        else if (input instanceof Request) input.clone().text().then((t) => emit(url, t)).catch(() => {});
      }
    } catch { /* never break FACEIT */ }
    const res = fetch0.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (PARTY_URL.test(url)) res.then((r) => { if (r.ok) r.clone().text().then((t) => emitParty(url, t)).catch(() => {}); }).catch(() => {});
      if (PICK_URL.test(url)) res.then((r) => { if (r.ok) r.clone().text().then((t) => emitPick(url, t)).catch(() => {}); }).catch(() => {});
    } catch { /* never break FACEIT */ }
    return res;
  };
})();
