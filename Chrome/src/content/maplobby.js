// FACEIT X — on the matchmaking map picker: under every map, your all-time win rate on it and that of
// each teammate in your party, so you can pick maps that suit the whole stack. Over the party cards, the
// party's average ELO and its level — the lobby matchmaking will look for. On each teammate's card, how
// often you win together compared with your matches without him (synergy).
// Who's in your party comes from FACEIT's own matchmaking/party responses (nethook.js), with a direct
// request as a fallback; win rates are FACEIT's lifetime per-map stats.
(() => {
  'use strict';
  if (window.__faceitXMapLobby) return;
  window.__faceitXMapLobby = true;

  const MAPS = ['dust2', 'mirage', 'nuke', 'ancient', 'inferno', 'anubis', 'cache', 'vertigo', 'overpass', 'train', 'cobblestone', 'office', 'italy'];
  const norm = (s) => String(s || '').toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const OURS = '[data-fx-maps], [data-fx-ping], [data-fx-board], [data-fx-toast], #faceit-x-root';
  const PICKER = /\/matchmaking(\/|$)/i;

  let enabled = true, nick = '';
  let me = null;                       // { id, nickname }
  let mates = [];                      // [{ id, nickname }] — party members other than you
  const stats = new Map();             // player id -> { maps } | 'loading' | 'error'

  // ---------- party ----------
  // payload.party.members in the matchmaking response; members may be ids or { id, nickname } objects
  function membersOf(body) {
    const out = new Map();
    const take = (m) => {
      if (typeof m === 'string' && UUID.test(m)) out.set(m, out.get(m) || { id: m });
      else if (m && typeof m === 'object') {
        const id = [m.id, m.user_id, m.userId, m.guid, m.player_id, m.playerId].find((v) => typeof v === 'string' && UUID.test(v));
        if (id) out.set(id, { id, nickname: m.nickname || m.name || out.get(id)?.nickname });
      }
    };
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 5) return;
      if (Array.isArray(node)) { node.forEach((x) => walk(x, depth + 1)); return; }
      for (const [k, v] of Object.entries(node)) {
        if (/^(members|players|roster|users)$/i.test(k) && Array.isArray(v)) v.forEach(take);
        else if (v && typeof v === 'object') walk(v, depth + 1);
      }
    };
    const p = body?.payload ?? body;
    walk(p?.party ?? p, 0);
    return [...out.values()];
  }
  function setParty(list) {
    const others = list.filter((m) => m.id !== me?.id);
    const key = (l) => l.map((m) => m.id).sort().join(',');
    if (key(others) === key(mates)) return;
    mates = others.slice(0, 4);
    for (const m of mates) if (!m.nickname) FXApi.userById(m.id).then((u) => { m.nickname = u.nickname; schedule(); }).catch(() => {});
    schedule();
  }
  document.addEventListener('fx:party', (e) => {
    try {
      const d = typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail;
      const list = membersOf(JSON.parse(d?.body || ''));
      if (list.length) setParty(list);
    } catch { /* not JSON */ }
  });
  let partyAsked = 0;
  async function askParty() {
    if (!me || Date.now() - partyAsked < 30000) return;
    partyAsked = Date.now();
    try { const list = membersOf(await FXApi.party(me.id)); setParty(list); } catch { /* no party endpoint / not in a party */ }
  }

  // fallback: the party slots on the page itself — your card and its neighbours in the same row
  // (empty slots are just "+"). Nicknames found there are turned into ids through FACEIT's API.
  const byNickId = new Map(); // nickname -> id | 'loading' | null
  const NICK = /^[A-Za-z0-9_.\-]{2,20}$/;
  // the row of party slots: your card and the 3+ tiles of about its width next to it
  function partyRow() {
    if (!me?.nickname) return null;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.trim() === me.nickname ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    let row = null, myY = 0;
    const midY = (el) => { const r = el.getBoundingClientRect(); return r.height ? (r.top + r.bottom) / 2 : NaN; };
    for (let n; !row && (n = w.nextNode());) {
      if (n.parentElement?.closest(OURS)) continue;
      myY = midY(n.parentElement);
      // climb to your card (a tall tile), then to the row that holds 3+ tiles of about the same width
      let card = null;
      for (let p = n.parentElement, i = 0; p && p !== document.body && i < 12; p = p.parentElement, i++) {
        const cw = p.offsetWidth, ch = p.offsetHeight;
        if (!card && cw >= 100 && cw <= 280 && ch >= 150 && ch <= 360) { card = p; continue; }
        if (card && p.children.length >= 3) {
          const kids = [...p.children].filter((k) => Math.abs(k.offsetWidth - card.offsetWidth) <= card.offsetWidth * 0.35 && k.offsetHeight >= 120);
          if (kids.length >= 3) { row = kids; break; }
        }
      }
    }
    return row ? { row, myY } : null;
  }
  function partyFromPage(found) {
    if (!found) return;
    const { row, myY } = found;
    const midY = (el) => { const r = el.getBoundingClientRect(); return r.height ? (r.top + r.bottom) / 2 : NaN; };
    const nicks = [];
    // in each slot: the visible nickname-like text at the height of your own nickname (the cards line
    // them up; hidden labels, banners and the ELO number are elsewhere or aren't nicknames)
    for (const slot of row) {
      const t = document.createTreeWalker(slot, NodeFilter.SHOW_TEXT);
      let best = null, gap = 40;
      for (let m; (m = t.nextNode());) {
        const s = m.nodeValue.trim();
        if (!NICK.test(s) || !/[A-Za-z]/.test(s) || m.parentElement?.closest(OURS)) continue;
        const d = Math.abs(midY(m.parentElement) - myY);
        if (d < gap) { gap = d; best = s; }
      }
      if (best) nicks.push(best);
    }
    const others = nicks.filter((s) => s !== me.nickname).slice(0, 4);
    const ids = [];
    for (const s of others) {
      const v = byNickId.get(s);
      if (v === undefined) {
        byNickId.set(s, 'loading');
        FXApi.userByNick(s).then((u) => { byNickId.set(s, u?.player_id || null); schedule(); }).catch(() => byNickId.set(s, null));
      } else if (v && v !== 'loading') ids.push({ id: v, nickname: s });
    }
    if (ids.length) setParty(ids);
  }

  // ---------- who am I ----------
  let meAsked = 0;
  async function whoAmI() {
    if (me || Date.now() - meAsked < 30000) return;
    meAsked = Date.now();
    try { me = await FXApi.me(); } catch { /* not logged in */ }
    if (!me && nick) { try { const u = await FXApi.userByNick(nick); me = { id: u.player_id, nickname: u.nickname }; } catch { /* unknown nick */ } }
    if (me) { document.dispatchEvent(new CustomEvent('fx:party?')); askParty(); schedule(); }
  }

  function load(id) {
    if (stats.has(id)) return;
    stats.set(id, 'loading');
    FXApi.lifetime(id).then((raw) => { stats.set(id, FX.parseLifetime(raw) || { maps: {} }); schedule(); })
      .catch(() => { stats.set(id, 'error'); });
  }

  // ---------- find the map tiles ----------
  // a picture + exactly one map name, e.g. the "Список карт Active Duty" tiles
  // (our own labels live in shadow roots, so they never show up in textContent here)
  const textOf = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  function tiles() {
    const out = new Map();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (MAPS.includes(norm(n.nodeValue)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest(OURS) || el.closest('textarea, [contenteditable="true"]')) continue;
      const key = norm(n.nodeValue);
      // the tile: the biggest box around the name that still holds nothing but this map's name
      // (the picture may be an <img> or a CSS background — no need to know which)
      let tile = null;
      for (let p = el, i = 0; p && p !== document.body && i < 6; p = p.parentElement, i++) {
        if (norm(textOf(p)) !== key) break;
        const w = p.offsetWidth, h = p.offsetHeight;
        if (w > 260 || h > 240) break;
        if (w >= 50 && h >= 40) tile = p;
      }
      if (tile && !out.has(tile) && seen(tile)) out.set(tile, key);
    }
    // only a picker: 3+ map tiles side by side on one line, not a lone map name somewhere
    // (each tile may sit in its own wrapper, so tiles are grouped by position, not by parent)
    const line = (t) => Math.round(t.getBoundingClientRect().top / 8);
    const rows = new Map();
    for (const t of out.keys()) rows.set(line(t), (rows.get(line(t)) || 0) + 1);
    for (const t of [...out.keys()]) if ((rows.get(line(t)) || 0) < 3) out.delete(t);
    return out;
  }

  // ---------- draw ----------
  // A small glass chip in the corner of the map's picture, inside the tile itself — it moves, fades and
  // hides together with FACEIT's tile (switching to "Серверы" and back, the panel's animation), nothing
  // floats over the page. Yours on top; in a party a second one with the party's average under it.
  // Hover a chip for every player's numbers.
  const tone = (wr, n) => (n < 5 || wr == null ? '#9a9aa2' : wr >= 0.55 ? '#A3FF3C' : wr <= 0.45 ? '#FF6B6B' : '#fff');
  const PEOPLE = '<svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="5" r="2.6"/><circle cx="11.2" cy="5.6" r="2.1"/><path d="M1 13.5c0-2.6 2-4.3 4.5-4.3S10 10.9 10 13.5z"/><path d="M10.6 13.5c0-1.5-.5-2.8-1.4-3.7.6-.3 1.2-.4 1.9-.4 2.1 0 3.9 1.5 3.9 4.1z"/></svg>';
  const CSS = `:host{all:initial}
    .w{display:flex;flex-direction:column;align-items:flex-start;gap:3px;animation:in .2s ease}
    @keyframes in{from{opacity:0;transform:translateY(-2px)}}
    @media (prefers-reduced-motion:reduce){.w{animation:none}}
    .p{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:99px;
      background:rgba(10,10,12,.7);-webkit-backdrop-filter:blur(8px) saturate(1.4);backdrop-filter:blur(8px) saturate(1.4);
      border:1px solid rgba(255,255,255,.14);box-shadow:0 2px 8px rgba(0,0,0,.35);
      font:700 10.5px/1 "JetBrains Mono",ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;white-space:nowrap}
    .p small{font-size:9px;font-weight:500;color:rgba(255,255,255,.5)}
    .p svg{color:rgba(255,255,255,.7);flex:none}
    .d{color:rgba(255,255,255,.5)}`;

  // one player's numbers on a map: { wr, n, text } or null (loading) / false (no data)
  function mapOf(id, key) {
    const s = stats.get(id);
    if (!s || s === 'loading') return null;
    if (s === 'error') return false;
    const m = s.maps?.[key], n = m?.matches || 0;
    return { wr: n ? m.wr : null, n, text: n ? `${Math.round(m.wr * 100)}% (${m.wins} из ${n}, K/D ${m.kd ?? '—'})` : 'не играл' };
  }
  function chips(key) {
    const people = [{ id: me.id, label: 'Вы' }, ...mates.map((m) => ({ id: m.id, label: m.nickname || '…' }))];
    people.forEach((x) => load(x.id));
    const all = people.map((x) => ({ ...x, m: mapOf(x.id, key) }));
    const mine = all[0].m;
    if (mine === false) return '';
    const tip = all.map((x) => `${x.label}: ${x.m === null ? '…' : x.m ? x.m.text : 'нет данных'}`).join('\n');
    const pct = (wr) => `${Math.round(wr * 100)}%`;
    let html = mine === null ? '<span class="p"><span class="d">…</span></span>'
      : `<span class="p" style="color:${tone(mine.wr, mine.n)}">${mine.n ? pct(mine.wr) : '—'}${mine.n ? `<small>${mine.n}</small>` : ''}</span>`;
    // the party: the average of those who have played it (each with 5+ matches counts fully)
    if (all.length > 1) {
      const ok = all.filter((x) => x.m && x.m.n);
      if (ok.length) {
        const avg = ok.reduce((s, x) => s + x.m.wr, 0) / ok.length, few = ok.every((x) => x.m.n < 5);
        html += `<span class="p" style="color:${tone(avg, few ? 0 : 5)}">${PEOPLE}${pct(avg)}</span>`;
      }
    }
    return `<div class="w" title="${esc(tip)}">${html}</div>`;
  }

  const placed = new Map(); // tile -> { host, html }
  function draw(tile, key) {
    const html = chips(key);
    let rec = placed.get(tile);
    if (!rec || !rec.host.isConnected || rec.host.parentElement !== tile) {
      rec?.host.remove();
      const host = document.createElement('div');
      host.dataset.fxMaps = '';
      host.attachShadow({ mode: 'open' });
      if (getComputedStyle(tile).position === 'static') tile.style.position = 'relative';
      // clicks pass through to the tile (the chip is inside it); only the hover tooltip is ours
      host.style.cssText = 'all:initial;position:absolute;left:6px;top:6px;z-index:2;';
      tile.appendChild(host);
      rec = { host, html: null };
      placed.set(tile, rec);
    }
    if (rec.html !== html) { rec.host.shadowRoot.innerHTML = L(`<style>${CSS}</style>${html}`); rec.html = html; }
  }

  let layerEl = null;
  function layer() {
    if (!layerEl?.isConnected) {
      layerEl = document.createElement('div');
      layerEl.dataset.fxMaps = 'layer';
      layerEl.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:5;';
      document.documentElement.appendChild(layerEl);
    }
    return layerEl;
  }
  // really on screen: FACEIT keeps the map tab in the page while another tab ("Тип матча") is open —
  // made transparent / invisible, or squeezed into a clipped box. Its tiles still have a size there.
  function seen(tile, tr = tile.getBoundingClientRect()) {
    if (!tr.width || !tr.height) return false;
    if (tile.checkVisibility && !tile.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    let l = tr.left, t = tr.top, r = tr.right, b = tr.bottom;
    for (let p = tile.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const pr = p.getBoundingClientRect();
      if (cs.overflowX !== 'visible') { l = Math.max(l, pr.left); r = Math.min(r, pr.right); }
      if (cs.overflowY !== 'visible') { t = Math.max(t, pr.top); b = Math.min(b, pr.bottom); }
      if (r <= l || b <= t) return false;
    }
    return (r - l) * (b - t) >= 0.5 * tr.width * tr.height;
  }

  // any FACEIT window (profile, settings, match found…) lying over the tile hides the label
  function underDialog(tile, tr) {
    for (const d of document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]')) {
      if (d.contains(tile) || d.closest(OURS)) continue;
      const r = d.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(d).visibility === 'hidden') continue;
      if (r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top) return true;
    }
    return false;
  }

  // the party-ELO chip floats in the fixed layer: follow scrolling (any scroll container), once per frame
  let raf = 0;
  const follow = () => {
    if (raf || !eloHost) return;
    raf = requestAnimationFrame(() => { raf = 0; eloPos(); });
  };
  addEventListener('scroll', follow, { capture: true, passive: true });

  function clear() {
    for (const rec of placed.values()) rec.host.remove();
    placed.clear();
  }

  // ---------- the party's average ELO, over the party row: about where matchmaking will put you ----------
  // FACEIT finds opponents by the party's average ELO, so this is the lobby level to expect.
  // Each member's ELO is FACEIT's own (refreshed every 5 min: it changes after every match).
  let eloOn = true, eloHost = null, eloHtml = '', eloRow = null;
  const elos = new Map(); // id -> { elo, level, t } | 'loading' | null
  const LEVELS = [500, 750, 900, 1050, 1200, 1350, 1530, 1750, 2000];
  const levelOf = (e) => LEVELS.findIndex((top) => e <= top) + 1 || 10;
  const LEVEL_COLOR = (l) => (l <= 1 ? '#eee' : l <= 3 ? '#1CE400' : l <= 7 ? '#FFC800' : l <= 9 ? '#FF6309' : '#FE1F00');
  const nf = (n) => Math.round(n).toLocaleString('ru-RU');
  function eloOf(id) {
    const v = elos.get(id);
    if (v === undefined || (v && v !== 'loading' && Date.now() - v.t > 300e3)) {
      if (v === undefined) elos.set(id, 'loading');
      FXApi.userById(id).then((u) => { elos.set(id, Number.isFinite(u?.elo) ? { elo: u.elo, t: Date.now() } : null); schedule(); })
        .catch(() => { if (elos.get(id) === 'loading') elos.set(id, null); });
    }
    return v && v !== 'loading' ? v.elo : v === 'loading' || v === undefined ? undefined : null;
  }
  // the size and font of FACEIT's own chip next to the team name ("Верифицированный"), in FACEIT X glass
  const ELO_CSS = (font) => `:host{all:initial}
    .p{box-sizing:border-box;display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 12px 0 5px;border-radius:99px;
      ${FXUI.GLASS_CHIP};color:#fff;font:700 14px/1 ${font};font-variant-numeric:tabular-nums;white-space:nowrap;cursor:default;
      pointer-events:auto;user-select:none;animation:in .25s ease}
    @keyframes in{from{opacity:0}}
    @media (prefers-reduced-motion:reduce){.p{animation:none}}
    .p svg{width:20px;height:20px;flex:none;display:block}
    .p span{font-weight:400;font-size:13px;color:#a0a0a6}
    .p .d{color:#6b6b70}`;
  // a level ring like FACEIT's: filled up to the level, the digit in the middle
  const ring = (lv) => FXUI.ring(lv);
  let eloFont = '"JetBrains Mono",ui-monospace,monospace', eloAnchor = null;
  function hideElo() { if (eloHost) eloHost.style.display = 'none'; }
  function drawElo(found) {
    const people = [{ id: me.id, name: me.nickname || 'Вы' }, ...mates.map((m) => ({ id: m.id, name: m.nickname || '…' }))];
    eloRow = found?.row || null;
    // alone it's just your own ELO, already on the page
    if (people.length < 2 || !eloRow) return hideElo();
    const vals = people.map((p) => ({ ...p, elo: eloOf(p.id) }));
    const known = vals.filter((p) => Number.isFinite(p.elo));
    // the line above the row: the team name and FACEIT's chips on its left half — ours goes right after them.
    // Found once and kept while it's there: searching again on every scan made the chip jump
    const kept = eloAnchor?.box.isConnected && eloHost?.isConnected && eloHost.previousElementSibling === eloAnchor.after;
    if (!kept) eloAnchor = partyLine() || anchorOf(eloRow);
    if (!eloAnchor) return hideElo();
    eloFont = getComputedStyle(eloAnchor.el).fontFamily || eloFont;
    let html;
    if (vals.some((p) => p.elo === undefined)) html = `<div class="p" style="padding-left:12px"><span class="d">ср. ELO пати…</span></div>`;
    else if (!known.length) return hideElo();
    else {
      const avg = known.reduce((s, p) => s + p.elo, 0) / known.length, lv = levelOf(avg);
      const tip = `Средний ELO пати — по нему FACEIT подбирает соперников, ждите лобби около уровня ${lv}. `
        + vals.map((p) => `${p.name}: ${Number.isFinite(p.elo) ? nf(p.elo) : '—'}`).join(' · ');
      html = `<div class="p" title="${esc(tip)}" aria-label="${esc(tip)}">${ring(lv)}${nf(avg)}<span>ср. ELO пати</span></div>`;
    }
    html = `<style>${ELO_CSS(eloFont)}</style>${html}`;
    if (!eloHost) {
      eloHost = document.createElement('span');
      eloHost.dataset.fxMaps = 'elo';
      eloHost.attachShadow({ mode: 'open' });
      eloHtml = '';
    }
    if (eloHost.previousElementSibling !== eloAnchor.after) eloAnchor.after.after(eloHost);
    if (eloHtml !== html) { eloHost.shadowRoot.innerHTML = L(html); eloHtml = html; }
    eloPos();
  }
  // the right end of the team-name line: visible text in the left half, 6–75 px above the party row
  // (higher up is the ELO bar with its own numbers)
  function anchorOf(row) {
    const rs = row.filter((k) => k.isConnected).map((k) => k.getBoundingClientRect()).filter((r) => r.width);
    if (!rs.length) return null;
    const left = Math.min(...rs.map((r) => r.left)), right = Math.max(...rs.map((r) => r.right)), top = Math.min(...rs.map((r) => r.top));
    const mid = (left + right) / 2;
    let best = null;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest(OURS)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom > top - 6 || r.top < top - 75 || r.left < left - 40 || r.right > mid) continue;
      // a sticky / fixed header (the "МАТЧМЕЙКИНГ · ТУРНИРЫ" tabs) can slide over the row: never that
      if (pinned(el, row[0])) continue;
      // the chip around the text (e.g. "Верифицированный" sits in a rounded box): its right edge
      let box = el;
      for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) { if (getComputedStyle(p).display === 'contents') continue; const pr = p.getBoundingClientRect(); if (pr.right <= mid && pr.height <= 44 && pr.width < mid - left) box = p; else break; }
      const br = box.getBoundingClientRect();
      if (!best || br.right > best.right) best = { el, box, right: br.right };
    }
    if (!best) return null;
    // what else stands further right on that line (a badge without text): ours goes after the last of them
    const br = best.box.getBoundingClientRect();
    let after = best.box;
    for (let s = after.nextElementSibling; s; s = s.nextElementSibling) {
      if (s.matches(OURS)) continue;
      const r = s.getBoundingClientRect();
      if (!r.width || r.height > 44 || r.right > mid || r.bottom < br.top || r.top > br.bottom) break;
      after = s;
    }
    best.after = after;
    return best;
  }
  // FACEIT's own party line: [team name][chips…][the controls on the right] — ours goes before the controls
  function partyLine() {
    const tail = document.querySelector('[class*="PartyControl__Container"] > [class*="PartyControl__TailContainer"]');
    let after = tail?.previousElementSibling;
    while (after && after.matches(OURS)) after = after.previousElementSibling;
    return after ? { el: after, box: after, after } : null;
  }
  // inside a fixed or sticky box that the party row is not in
  function pinned(el, inside) {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (inside && p.contains(inside)) return false;
      const pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }
  function eloPos() {
    if (!eloHost || !eloAnchor) return;
    if (!eloAnchor.box.isConnected) return hideElo();
    const r = eloAnchor.box.getBoundingClientRect();
    const shown = r.width > 0 && PICKER.test(location.pathname) && !underDialog(eloAnchor.box, r);
    const css = `all:initial;display:${shown ? 'inline-flex' : 'none'};align-self:center;flex:none;margin-left:10px;vertical-align:middle;`;
    if (eloHost.style.cssText !== css) eloHost.style.cssText = css;
  }

  // ---------- synergy: on each teammate's card, how you do together ----------
  // Your last 100 matches and his: the ones you share (the same result = the same team) against the rest
  // of yours. A small glass chip in the card's corner, inside FACEIT's card (it moves with it); the hover
  // tells the numbers behind it.
  let synOn = true;
  const hist = new Map();                 // player id -> parseRecent rows | 'loading' | null
  function histOf(id) {
    const v = hist.get(id);
    if (v === undefined) {
      hist.set(id, 'loading');
      FXApi.recent(id, 100, 600).then((items) => { hist.set(id, FX.parseRecent(items)); schedule(); }).catch(() => hist.set(id, null));
      return null;
    }
    return v === 'loading' ? null : v;
  }
  const synHosts = new Map();             // mate id -> host
  const SYN_CSS = FXUI.CSS;
  const pc = (x) => `${Math.round(x * 100)}%`;
  function synHtml(m, s, total) {
    const nick = FXUI.esc(m.nickname);
    const diff = s.wr != null && s.restWr != null ? s.wr - s.restWr : 0;
    const enough = s.n >= 8;
    const tone = !enough ? '' : diff >= 0.06 ? 'good' : diff <= -0.06 ? 'bad' : '';
    const verdict = s.n < 5 ? '<li class="dim">Вместе почти не играли — судить рано</li>'
      : !enough ? '<li class="dim">Матчей вместе пока мало — цифра примерная</li>'
      : tone === 'good' ? `<li class="good">С ним вы выигрываете чаще, чем без него</li>`
      : tone === 'bad' ? `<li class="bad">С ним вы выигрываете реже, чем без него</li>`
      : '<li>Разница в пределах случайности</li>';
    return `<style>${SYN_CSS}</style><span class="fx"><span class="chip s ${tone}" tabindex="0" role="button" data-pop="p" aria-label="Синергия с ${nick}">${FXUI.PEOPLE}<b>${s.n}</b>${s.wr != null ? ` · <b class="${tone}">${pc(s.wr)}</b>` : ''}</span>
      <div class="pop" id="p" role="tooltip">
        <div class="ttl">С <b>${nick}</b>: ${s.n} ${s.n % 10 === 1 && s.n % 100 !== 11 ? 'матч' : s.n % 10 >= 2 && s.n % 10 <= 4 && (s.n % 100 < 10 || s.n % 100 >= 20) ? 'матча' : 'матчей'} вместе</div>
        <ul class="list">
          ${s.n ? `<li>Вместе: <b>${s.wins} ${s.wins === 1 ? 'победа' : 'побед'}</b> из ${s.n} — <b class="${tone}">${pc(s.wr)}</b></li>` : ''}
          ${s.restN ? `<li>Без него: <b>${pc(s.restWr)}</b> в ${s.restN} матчах</li>` : ''}
          ${s.vs ? `<li class="dim">Против друг друга: ${s.vs}</li>` : ''}
          ${verdict}
        </ul>
        <p>По вашим последним ${total} матчам и его: общий матч с одинаковым результатом — вы были в одной команде.</p>
      </div></span>`;
  }
  function clearSyn() { for (const h of synHosts.values()) h.remove(); synHosts.clear(); }
  function drawSynergy(found) {
    if (!synOn || !found || !mates.length || !me) return clearSyn();
    const mine = histOf(me.id);
    const keep = new Set();
    for (const m of mates) {
      if (!m.nickname) continue;
      const slot = found.row.find((s) => {
        const t = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
        for (let n; (n = t.nextNode());) if (n.nodeValue.trim() === m.nickname && !n.parentElement?.closest(OURS)) return true;
        return false;
      });
      const theirs = histOf(m.id);
      if (!slot || !mine || !theirs) continue;
      const s = FX.synergy(mine, theirs);
      if (!s.n) continue;
      const html = synHtml(m, s, mine.length);
      let h = synHosts.get(m.id);
      if (!h || h.parentElement !== slot) {
        h?.remove();
        h = FXUI.host('div', { fxMaps: 'syn' }, 'block');
        h.style.cssText += 'position:absolute;left:8px;top:8px;z-index:3;';
        if (getComputedStyle(slot).position === 'static') slot.style.position = 'relative';
        slot.appendChild(h);
        synHosts.set(m.id, h);
      }
      if (h.__html !== html) { h.shadowRoot.innerHTML = L(html); h.__html = html; }
      keep.add(m.id);
    }
    for (const [id, h] of synHosts) if (!keep.has(id)) { h.remove(); synHosts.delete(id); }
  }

  function scan() {
    timer = null;
    // only on the matchmaking page itself: FACEIT opens a profile as a window over it (the address becomes
    // /players/…) and keeps the map tiles in the page underneath
    if (!document.body || !PICKER.test(location.pathname) || (!enabled && !eloOn && !synOn)) { if (placed.size) clear(); hideElo(); clearSyn(); return; }
    if (!me) { whoAmI(); return; }
    askParty();
    const row = partyRow();
    partyFromPage(row);
    if (eloOn) drawElo(row); else hideElo();
    drawSynergy(row);
    if (!enabled) { if (placed.size) clear(); return; }
    const found = tiles();
    for (const [tile, rec] of placed) if (!found.has(tile) && !tile.isConnected) { rec.host.remove(); placed.delete(tile); }
    if (!found.size) return;
    for (const [tile, key] of found) draw(tile, key);
  }

  let timer = null;
  const schedule = FXSched(scan, 300, 800);
  // map tiles FACEIT has just drawn (back to the "Карты" tab): their chips go in right away, before the
  // frame is drawn, instead of after the next scan
  const MAP_TEXT = new RegExp(`\\b(${MAPS.join('|')})\\b`, 'i');
  function quick(list) {
    if (!enabled || !me || !PICKER.test(location.pathname)) return;
    if (!list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && !n.matches?.(OURS) && MAP_TEXT.test(n.textContent || '')))) return;
    for (const [tile, key] of tiles()) draw(tile, key);
  }
  new MutationObserver((list) => {
    // ignore our own nodes, or we'd redraw forever
    if (list.every((m) => m.target.closest?.(OURS) || (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every((n) => n.nodeType === 1 && n.matches?.(OURS))))) return;
    quick(list);
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-hidden'] });
  addEventListener('resize', schedule);
  setInterval(schedule, 3000);

  chrome.storage.sync.get({ mapLobby: true, partyElo: true, synergy: true, myNickname: '' }, (s) => { enabled = !!s.mapLobby; eloOn = !!s.partyElo; synOn = !!s.synergy; nick = String(s.myNickname || '').trim(); schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync') return;
    if (c.mapLobby) { enabled = !!c.mapLobby.newValue; if (!enabled) clear(); }
    if (c.partyElo) { eloOn = !!c.partyElo.newValue; if (!eloOn) hideElo(); }
    if (c.synergy) { synOn = !!c.synergy.newValue; if (!synOn) clearSyn(); }
    if (c.myNickname) { nick = String(c.myNickname.newValue || '').trim(); if (!me) meAsked = 0; }
    schedule();
  });
})();
