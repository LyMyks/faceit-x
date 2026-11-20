// FACEIT X — the extension's badge next to the nickname of everyone who uses it (you included).
// Every user can pick their own picture (approved by a moderator) and one of the ready-made effects
// (src/lib/badgefx.js) that plays on hover; click: a bigger burst and a small card explaining the badge.
// Who uses the extension and their badges: the shared list the service worker keeps in storage.local
// (fxBadgeUsers = {t, list, badges: {nick: {img, fx}}}), filled from the FACEIT X registry.
(() => {
  'use strict';
  if (window.FXBadge) return;

  const KEY = 'fxBadgeUsers';
  let enabled = true;
  const users = new Set();            // nicknames, exact case
  let looks = {};                     // nickname -> { img: hash | null, fx }
  let me = null;

  // ---------- the mark: a PNG (FACEIT's own CSS can't recolour an <img>) ----------
  const LOGO = chrome.runtime.getURL('icons/icon48.png');
  const LOGO_BIG = chrome.runtime.getURL('icons/icon128.png');

  // custom pictures come from the registry over http, which an https page can't show directly:
  // the service worker downloads them and hands back data: URLs (cached in storage.local)
  const pics = new Map();             // hash -> data URL | Promise
  function pic(h) {
    if (!h) return null;
    const v = pics.get(h);
    if (typeof v === 'string') return v;
    if (!v) {
      pics.set(h, new Promise((done) => {
        try {
          chrome.runtime.sendMessage({ type: 'badge:img', h }, (r) => {
            void chrome.runtime.lastError;
            if (r?.url) {
              pics.set(h, r.url);
              swapPic(h, r.url);
            } else pics.delete(h);
            done();
          });
        } catch { pics.delete(h); done(); }
      }));
    }
    return null;
  }
  // the picture arrived: swap the placeholder logo everywhere — on the page and inside shadow roots
  // (our panel, the Match Dashboard and the hover card render badges from an HTML string)
  // Pictures arriving together (the list loads dozens at once) are swapped in one pass per frame: finding
  // the shadow roots walks the whole page, once for all of them instead of once per picture
  const swaps = new Map();            // hash -> data URL, waiting for the next frame
  let swapFrame = 0;
  function swapPic(h, url) {
    swaps.set(h, url);
    if (!swapFrame) swapFrame = requestAnimationFrame(swapNow);
  }
  function swapNow() {
    swapFrame = 0;
    const todo = [...swaps];
    swaps.clear();
    const roots = [document];
    for (const el of document.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    for (const r of roots) {
      for (const [h, url] of todo) {
        r.querySelectorAll(`[data-fx-h="${h}"] img`).forEach((i) => (i.src = url));
        r.querySelectorAll(`[data-fx-h="${h}"] [data-fx-glass]`).forEach((w) => { w.style.webkitMask = w.style.mask = `url("${url}") center / contain no-repeat`; });
      }
    }
  }
  const lookOf = (nick) => looks[nick] || {};

  // popular = a picture many players took from the catalog (the card says so)
  const POPULAR = 10;
  const tierOf = (look) => (!look.img ? 'std' : Number(look.n) >= POPULAR ? 'gold' : 'own');

  function make(size, nick = '') {
    const look = lookOf(nick), r = Math.round(size * 0.22);
    const b = document.createElement('span');
    b.dataset.fxBadge = '';
    b.dataset.fxNick = nick;
    b.dataset.fxFx = look.fx || 'sparks';
    b.dataset.fxTier = tierOf(look);
    if (look.img) b.dataset.fxH = look.img;
    b.style.cssText = `all:initial;display:inline-block;flex:none;vertical-align:middle;cursor:pointer;width:${size}px;height:${size}px;margin:0 ${Math.round(size * 0.3)}px;
      background:transparent;transition:transform .15s ease, filter .15s ease;filter:drop-shadow(0 0 0 rgba(255,255,255,0))`;
    const src = pic(look.img) || LOGO;
    // the glass: a glossy reflection over the picture, cut to the picture's own shape (its alpha is the
    // mask), so a transparent PNG gets no square — no frame, the picture itself looks like glass
    const w = document.createElement('span');
    w.dataset.fxGlass = '';
    w.style.cssText = `all:initial;position:relative;display:block;width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;${glassMask(src)}`;
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'FACEIT X';
    img.draggable = false;
    img.style.cssText = `all:initial;display:block;width:${size}px;height:${size}px;background:transparent;pointer-events:none;object-fit:contain;filter:saturate(1.12) contrast(1.04)`;
    const gloss = document.createElement('i');
    gloss.style.cssText = 'all:initial;position:absolute;inset:0;pointer-events:none;'
      + 'background:linear-gradient(158deg,rgba(255,255,255,.5) 0%,rgba(255,255,255,.16) 36%,rgba(255,255,255,0) 38%,rgba(255,255,255,0) 74%,rgba(255,255,255,.12) 100%),'
      + 'radial-gradient(120% 80% at 50% 115%,rgba(255,255,255,.18),rgba(255,255,255,0) 60%);'
      + 'box-shadow:inset 0 1px 1px rgba(255,255,255,.5),inset 0 -2px 3px rgba(0,0,0,.28)';
    w.append(img, gloss);
    b.appendChild(w);
    return b;
  }

  // only a data: URL (the custom pictures) can be a mask — an extension file would be a cross-origin
  // mask on faceit.com and hide the badge. The standard logo is an opaque rounded square anyway:
  // the rounded corners clip the gloss to it
  const glassMask = (src) => (/^data:image\//.test(src) ? `-webkit-mask:url("${src}") center / contain no-repeat;mask:url("${src}") center / contain no-repeat;` : '');

  // on hover a streak of light runs across the picture (then the effect plays)
  function shine(b) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || b.querySelector('[data-fx-shine]')) return;
    const s = b.ownerDocument.createElement('i');
    s.dataset.fxShine = '';
    s.style.cssText = 'all:initial;position:absolute;inset:-2px;pointer-events:none;background:linear-gradient(105deg,transparent 30%,rgba(255,255,255,.65) 50%,transparent 70%);transform:translateX(-130%)';
    (b.querySelector('[data-fx-glass]') || b).appendChild(s);
    const a = s.animate([{ transform: 'translateX(-130%)' }, { transform: 'translateX(130%)' }], { duration: 520, easing: 'cubic-bezier(.3,.6,.4,1)' });
    a.onfinish = () => s.remove();
    setTimeout(() => s.remove(), 800);
  }
  // for our own shadow-DOM views (panel, hover card): same badge as an HTML string
  const html = (size = 14, nick = '') => make(size, nick).outerHTML;

  // ---------- click card ----------
  let card = null, cardTimer = 0;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
  const CARD_MS = 6000;

  function hideCard() {
    clearTimeout(cardTimer);
    const c = card;
    card = null;
    if (!c) return;
    c.style.opacity = '0';
    c.style.transform = 'translateY(-4px) scale(.98)';
    setTimeout(() => c.remove(), 220);
  }
  function showCard(el, nick) {
    card?.remove();
    clearTimeout(cardTimer);
    const r = el.getBoundingClientRect();
    const look = lookOf(nick), fx = window.FXBadgeFx?.list.find((e) => e.id === (look.fx || 'sparks'));
    const tier = tierOf(look);
    card = document.createElement('div');
    card.dataset.fxBadge = 'card';
    const root = card.attachShadow({ mode: 'open' });
    const self = nick && me && nick === me.nickname;
    // installs: only pictures from the catalog are counted
    let installs = '';
    if (look.img && Number.isInteger(look.n)) {
      installs = look.n
        ? `Этот значок поставили себе <em>${look.n}</em> ${plural(look.n, 'игрок', 'игрока', 'игроков')}`
        : 'Этот значок пока никто не ставил себе из каталога';
    }
    root.innerHTML = L(`<style>
      .c{position:relative;overflow:hidden;display:flex;align-items:flex-start;gap:12px;width:280px;box-sizing:border-box;padding:12px 14px 14px;border-radius:14px;background:rgba(16,16,19,.72);-webkit-backdrop-filter:blur(20px) saturate(1.5);backdrop-filter:blur(20px) saturate(1.5);border:1px solid rgba(255,255,255,.12);color:#fff;
        box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 12px 32px rgba(0,0,0,.55),0 0 18px rgba(255,255,255,.06);font:500 11.5px/1.45 "JetBrains Mono",ui-monospace,Consolas,monospace}
      .m{flex:none;position:relative;display:block;width:40px;height:40px;border-radius:9px;overflow:hidden}
      .m::after{content:"";position:absolute;inset:0;pointer-events:none;
        background:linear-gradient(158deg,rgba(255,255,255,.5) 0%,rgba(255,255,255,.16) 36%,rgba(255,255,255,0) 38%,rgba(255,255,255,0) 74%,rgba(255,255,255,.12) 100%),radial-gradient(120% 80% at 50% 115%,rgba(255,255,255,.18),rgba(255,255,255,0) 60%);
        box-shadow:inset 0 1px 1px rgba(255,255,255,.5),inset 0 -2px 3px rgba(0,0,0,.28)}
      img{width:40px;height:40px;border-radius:9px;display:block;object-fit:contain}
      .tier{display:inline-block;margin-left:6px;padding:2px 6px;border-radius:99px;font:700 9px/1.2 "JetBrains Mono",monospace;vertical-align:1px;color:#ffd36e;border:1px solid rgba(255,196,60,.6)}
      b{font:700 11px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}
      p{margin:5px 0 0;color:#bbb;font-size:11px}
      small{display:block;color:#666;font-size:10px;margin-top:6px}
      em{font-style:normal;color:#ddd}
      .t{position:absolute;left:0;bottom:0;height:2px;width:100%;background:#FF3B30;transform-origin:left;animation:t ${CARD_MS}ms linear forwards}
      .c:hover .t{animation-play-state:paused}
      @keyframes t{to{transform:scaleX(0)}}
    </style><div class="c"><span class="m" style="${esc(glassMask(pic(look.img) || LOGO_BIG))}"><img src="${esc(pic(look.img) || LOGO_BIG)}" alt=""></span><div><b>FACEIT X</b>${tier === 'gold' ? '<span class="tier">популярный</span>' : ''}
      <p>${self ? 'Это вы. Значок рядом с вашим ником видят другие пользователи FACEIT X. Сменить картинку и эффект — в настройках расширения.' : `${nick ? esc(nick) + ' пользуется' : 'Игрок пользуется'} расширением FACEIT X.`}</p>
      ${fx && fx.id !== 'sparks' ? `<small>Эффект: <em>${esc(fx.name)}</em></small>` : ''}
      ${look.by ? `<small>Автор картинки: <em>${esc(look.by)}</em></small>` : ''}
      ${installs ? `<small>${installs}</small>` : ''}
      <small>Расширение для FACEIT CS2: прогноз победы, советник по картам, статистика игроков, пинг до серверов и автопринятие матча.</small></div><i class="t"></i></div>`);
    const h = 160;
    const top = r.bottom + 8 + h > innerHeight ? Math.max(8, r.top - h - 8) : r.bottom + 8;
    card.style.cssText = `all:initial;position:fixed;z-index:2147483647;left:${Math.max(8, Math.min(innerWidth - 290, r.left - 12))}px;top:${top}px;opacity:0;transform:translateY(${top < r.top ? 6 : -6}px) scale(.97);transition:opacity .2s ease,transform .24s cubic-bezier(.2,.9,.25,1)`;
    document.documentElement.appendChild(card);
    void card.offsetWidth; // commit the start state, or the browser skips straight to the end
    card.style.opacity = '1'; card.style.transform = 'none';
    // disappears by itself; hovering the card pauses the countdown, leaving it gives a short grace
    let left = CARD_MS, started = Date.now();
    const arm = (ms) => { clearTimeout(cardTimer); started = Date.now(); left = ms; cardTimer = setTimeout(hideCard, ms); };
    card.addEventListener('click', hideCard); // a click on the card closes it
    card.addEventListener('mouseenter', () => { clearTimeout(cardTimer); left = Math.max(0, left - (Date.now() - started)); });
    card.addEventListener('mouseleave', () => arm(Math.max(1500, left)));
    arm(CARD_MS);
  }
  // any click outside the card, a scroll or Esc closes it
  addEventListener('scroll', () => card && hideCard(), { capture: true, passive: true });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && card) hideCard(); }, true);
  addEventListener('pointerdown', (e) => { if (card && !e.composedPath().includes(card) && !badgeOf(e)) hideCard(); }, true);

  // one listener for every badge, including those inside our shadow roots (composedPath crosses them)
  // badges inside our floating hover card are decoration only: that card closes as the mouse moves,
  // and the effect / info card would be left hanging in mid-air
  const badgeOf = (e) => {
    const path = e.composedPath();
    if (path.some((n) => n instanceof Element && n.dataset?.fxTip != null)) return null;
    return path.find((n) => n instanceof Element && n.dataset?.fxBadge === '');
  };
  const play = (b, big) => window.FXBadgeFx?.play(b, b.dataset.fxFx || lookOf(b.dataset.fxNick).fx || 'sparks', big);
  let lastHover = null;
  document.addEventListener('mouseover', (e) => {
    const b = badgeOf(e);
    if (!b || b === lastHover) return;
    lastHover = b;
    shine(b);
    play(b, false);
    setTimeout(() => { if (lastHover === b) lastHover = null; }, 700);
  }, true);
  document.addEventListener('click', (e) => {
    const b = badgeOf(e);
    if (!b) return;
    e.preventDefault(); e.stopPropagation(); // nicknames are often links: don't navigate
    shine(b);
    play(b, true);
    showCard(b, b.dataset.fxNick || '');
  }, true);

  // ---------- put badges next to nicknames on FACEIT's pages ----------
  const SKIP = 'textarea, input, [contenteditable="true"], script, style, [data-fx-badge], #faceit-x-root';
  // FACEIT re-renders a nickname by putting a new element in place of the old one: our badge stays
  // where it was — now *before* the new nickname — and the new one gets a second badge after it.
  // A placed badge must sit right after its own nickname; anything else is left over and goes.
  function sweep() {
    for (const b of document.querySelectorAll('[data-fx-placed]')) {
      const prev = b.previousElementSibling;
      if (!prev || prev.textContent.trim() !== b.dataset.fxNick) b.remove();
    }
  }

  function scan() {
    timer = null;
    sweep();
    if (!enabled || !document.body || !users.size) return;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => { const t = n.nodeValue.trim(); return t.length >= 2 && t.length <= 32 && users.has(t) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; }
    });
    const found = [];
    for (let n; (n = w.nextNode());) found.push(n);
    for (const n of found) {
      const el = n.parentElement;
      if (!el || el.closest(SKIP)) continue;
      // the nickname must be the element's whole text (not a chat message that mentions it)
      if (el.textContent.trim() !== n.nodeValue.trim()) continue;
      const nick = n.nodeValue.trim(), look = lookOf(nick);
      const next = el.nextElementSibling;
      if (next?.dataset?.fxBadge === '') {
        next.removeAttribute('title'); // badges left by an older version had a tooltip
        // already there: refresh it when the user's picture or effect changed
        if ((next.dataset.fxH || '') === (look.img || '') && next.dataset.fxFx === (look.fx || 'sparks') && next.dataset.fxTier === tierOf(look)) continue;
        next.remove();
      }
      if (el.dataset.fxNoBadge === nick) continue; // no room here, checked before
      const fs = parseFloat(getComputedStyle(el).fontSize) || 14;
      fit(el, nick, Math.round(Math.min(26, Math.max(14, fs * 0.9))));
    }
  }

  // the nickname must stay whole: if the badge makes FACEIT cut it ("Babaxav…"), try a compact badge,
  // and if even that doesn't fit, leave this spot without one
  const clipped = (el) => {
    for (let n = el, i = 0; n && i < 3; n = n.parentElement, i++) if (n.scrollWidth > n.clientWidth + 1) return true;
    return false;
  };
  // a badge put on FACEIT's page (not in our own views) — sweep() keeps an eye on these
  const placedBadge = (size, nick) => { const b = make(size, nick); b.dataset.fxPlaced = ''; return b; };
  function fit(el, nick, size) {
    const b = placedBadge(size, nick);
    el.after(b);
    if (!clipped(el)) return;
    b.remove();
    if (clipped(el)) { el.after(placedBadge(size, nick)); return; } // FACEIT cuts it anyway: the badge isn't the cause
    const small = placedBadge(Math.max(11, Math.round(size * 0.7)), nick);
    small.style.margin = '0 0 0 3px';
    el.after(small);
    if (!clipped(el)) return;
    small.remove();
    el.dataset.fxNoBadge = nick;
  }
  let timer = null;
  const schedule = FXSched(scan, 400, 1000);
  new MutationObserver((list) => {
    if (list.every((m) => [...m.addedNodes, ...m.removedNodes].every((x) => x.nodeType === 1 && x.dataset?.fxBadge != null))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  function setList(v) {
    users.clear();
    for (const n of v?.list || []) if (typeof n === 'string' && n) users.add(n);
    looks = v?.badges && typeof v.badges === 'object' ? v.badges : {};
    // fetch the pictures right away, so badges drawn later (panel, dashboard) already have them
    for (const b of Object.values(looks)) if (b?.img) pic(b.img);
    if (me?.nickname) users.add(me.nickname);
    schedule();
  }
  chrome.storage.local.get(KEY, (v) => setList(v?.[KEY]));
  chrome.storage.sync.get({ badge: true }, (s) => { enabled = !!s.badge; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c[KEY]) setList(c[KEY].newValue);
    if (area === 'sync' && c.badge) {
      enabled = !!c.badge.newValue;
      if (!enabled) document.querySelectorAll('[data-fx-badge=""]').forEach((b) => b.remove());
      schedule();
    }
  });
  // you: from your faceit.com login; tell the worker so it can register you in the shared list
  (async () => {
    for (let i = 0; i < 5 && !me; i++) {
      try { me = await FXApi.me(); } catch { await new Promise((r) => setTimeout(r, 4000)); }
    }
    if (!me) return;
    users.add(me.nickname);
    try { chrome.runtime.sendMessage({ type: 'badge:hello', id: me.id, nickname: me.nickname }, () => void chrome.runtime.lastError); } catch { /* reloaded */ }
    schedule();
    // "online now" counter: a tiny ping right away and every 5 min while faceit.com is open — also in
    // the background (you're in CS2); the worker sends at most one per ~4 min however many tabs
    const ping = () => {
      try { chrome.runtime.sendMessage({ type: 'online' }, () => void chrome.runtime.lastError); } catch { clearInterval(onlineTimer); }
    };
    const onlineTimer = setInterval(ping, 5 * 60e3);
    ping();
  })();

  window.FXBadge = { has: (nick) => enabled && users.has(String(nick || '')), html };
})();
