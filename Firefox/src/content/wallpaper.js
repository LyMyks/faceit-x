// FACEIT X — your own wallpaper behind the whole of faceit.com (only you see it): a picture, GIF or video.
// The wallpaper is an extension page in a frame under the page (wpframe.html: the file comes from the
// extension's IndexedDB). On the page itself:
//  - FACEIT's full-page backdrops (the body, the app root, the wrappers that fill the window) become
//    see-through. They are found by size and position, not by class names (FACEIT renames its classes
//    with every release), and looked for again as the page changes (it's a single-page app);
//  - with "Прозрачность панелей" above 0, FACEIT's dark-grey surfaces turn into glass: every CSS rule (and
//    design-token variable) whose background is a dark grey gets the same colour with less alpha — the
//    darkest ones, the page's own backdrops, fade most; cards and buttons keep more of their body;
//  - menus, tooltips and windows get a frosted blur behind them, so their text stays readable on glass.
(() => {
  'use strict';
  if (window.__fxWallpaper) return;
  window.__fxWallpaper = true;

  const DEF = { glass: 0.45, dim: 0.35, blur: 0, speed: 1 };
  const MARK = 'data-fx-wp';               // a full-page backdrop made see-through
  const UNDER = 'data-fx-wp-under';       // a window layer under the top big window: hidden while it is open
  const ART = 'data-fx-wp-art';            // FACEIT's own backdrop art (the dark picture over the matchmaking top): hidden
  const ON = 'data-fx-wp-on';              // on <html> while a wallpaper is shown
  const HOLD = 'data-fx-wp-hold';          // the holder of a big window in #canvas-wrapper: cleared
  const OURS = '[data-fx-maps], [data-fx-ping], [data-fx-board], [data-fx-toast], #faceit-x-root, #fx-wallpaper';
  // FACEIT's windows: a big one (a profile or a match room opened over another page) is a "LEAF" dialog in
  // #canvas-wrapper, next to the page (#canvas-body); everything else — popovers, menus, confirms — is small
  const LEAF = '[data-dialog-type="LEAF"]';
  const FROST = `[role="dialog"]:not(${LEAF}),[data-dialog-type]:not(${LEAF}),[aria-modal="true"]:not(${LEAF}),[role="menu"],[role="listbox"],[role="tooltip"]`;
  const POP = '[role="menu"],[role="listbox"],[role="tooltip"],[data-radix-popper-content-wrapper] > [data-side]';
  let meta = null, opts = { ...DEF };
  let frame = null, base = null, glassCss = null;

  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const shown = () => !!(meta?.on && meta.key);

  // ---------- the frame with the wallpaper ----------
  function mount() {
    const root = document.documentElement;
    if (!shown() || !alive()) return unmount();
    if (!base?.isConnected) {
      base = document.createElement('style');
      base.id = 'fx-wallpaper-base';
      (document.head || root).appendChild(base);
    }
    const g = glass();
    base.textContent = `html[${ON}],html[${ON}] body{background:transparent!important}
      html[${ON}] [${MARK}]{background-color:transparent!important;background-image:none!important}
      html[${ON}] [${MARK}]::before,html[${ON}] [${MARK}]::after{background-image:none!important}
      #fx-wallpaper{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;border:0!important;
        z-index:-1!important;pointer-events:none!important;background:#060606;color-scheme:normal;display:block!important}`
      + (g ? `\nhtml[${ON}] :where(${FROST}){backdrop-filter:blur(20px) saturate(1.2)!important}
      html[${ON}] :where(${POP}){background-color:rgba(14,14,16,.78)!important;backdrop-filter:blur(24px) saturate(1.1)!important}` : '')
      // a big window: no frost of its own; the page under it hidden, its holder clear — the wallpaper shows
      // through the window's glass just as on a page opened directly (the overlay next to it dims with brightness(.4)).
      // The holder and the page under it are marked by windows(), not found with :has(): a :has() rule here
      // made every style recalculation on faceit.com ~10× slower (the match history froze for ~2 s)
      + `\nhtml[${ON}] ${LEAF}[data-dialog-type]{backdrop-filter:none!important;box-shadow:none!important}
      html[${ON}] [${HOLD}] > *{background-color:transparent!important}
      html[${ON}] [${HOLD}] > :not(${LEAF}){backdrop-filter:none!important}
      html[${ON}] [${UNDER}],html[${ON}] [${ART}]{opacity:0!important;pointer-events:none!important}`;
    if (!frame?.isConnected) {
      frame = document.createElement('iframe');
      frame.id = 'fx-wallpaper';
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.src = chrome.runtime.getURL('src/content/wpframe.html');
      root.appendChild(frame);
    }
    root.setAttribute(ON, '');
    sweep();
    rewrite(true);
  }
  function unmount() {
    document.documentElement.removeAttribute(ON);
    for (const el of document.querySelectorAll(`[${MARK}],[${UNDER}],[${ART}],[${HOLD}]`)) { el.removeAttribute(MARK); el.removeAttribute(UNDER); el.removeAttribute(ART); el.removeAttribute(HOLD); }
    frame?.remove(); base?.remove(); glassCss?.remove();
    frame = base = glassCss = null;
    sig = '';
  }

  // ---------- FACEIT's full-page backdrops ----------
  // From <body> down, through the boxes that fill (almost) the whole window: as wide as the window and
  // at least 60% of its height, in the page flow (not a fixed / absolute overlay — a dialog's dimmer must
  // stay). Those are the page's backdrop, not content: cards are narrower than the window.
  function sweep() {
    if (!shown() || !document.body) return;
    const W = document.documentElement.clientWidth, H = innerHeight;
    const found = new Set([document.body]);
    const walk = (el, depth) => {
      if (depth > 16) return;
      for (const c of el.children) {
        if (c.matches?.(OURS) || c.tagName === 'SCRIPT' || c.tagName === 'STYLE') continue;
        const r = c.getBoundingClientRect();
        if (r.width < W * 0.94 || r.height < H * 0.6) continue;
        const cs = getComputedStyle(c);
        if (cs.position === 'fixed' || cs.position === 'absolute' || cs.display === 'none' || cs.visibility === 'hidden') continue;
        found.add(c);
        walk(c, depth + 1);
      }
    };
    walk(document.body, 0);
    for (const el of document.querySelectorAll(`[${MARK}]`)) if (!found.has(el)) el.removeAttribute(MARK);
    for (const el of found) if (!el.hasAttribute(MARK)) el.setAttribute(MARK, '');
    // a page's backdrop art: a layer laid (absolute / fixed) beside the content in a "…Background…" holder
    const art = new Set();
    for (const h of document.querySelectorAll('[class*="Matchmaking__BackgroundHolder"]')) {
      for (const c of h.children) {
        if (c.matches?.(OURS) || c.querySelector('main, [role="main"], button, a, input')) continue;
        const cs = getComputedStyle(c);
        if (cs.position === 'absolute' || cs.position === 'fixed') art.add(c);
      }
    }
    for (const el of document.querySelectorAll(`[${ART}]`)) if (!art.has(el)) el.removeAttribute(ART);
    for (const el of art) if (!el.hasAttribute(ART)) el.setAttribute(ART, '');
    windows();
  }

  // windows in #canvas-wrapper (cheap: a handful of children; run on every change, before the frame is
  // drawn, so a window opening never shows the page under it for a moment):
  //  - a big window's holder (a child with a LEAF window in it) is cleared;
  //  - while one is open, the page (#canvas-body) is hidden;
  //  - windows stacked under the top big window are hidden too
  function windows() {
    const hold = new Set(), under = new Set();
    const cw = document.getElementById('canvas-wrapper');
    if (cw) {
      const layers = [];
      for (const e of cw.children) {
        if (e.querySelector(`:scope > ${LEAF}`)) hold.add(e);
        if (e.querySelector(':scope > [data-dialog-type]')) layers.push(e);
      }
      const page = document.getElementById('canvas-body');
      if (hold.size && page?.parentElement === cw) under.add(page);
      const top = layers[layers.length - 1];
      if (top && hold.has(top)) for (const e of layers) if (e !== top) under.add(e);
    }
    for (const el of document.querySelectorAll(`[${HOLD}]`)) if (!hold.has(el)) el.removeAttribute(HOLD);
    for (const el of hold) if (!el.hasAttribute(HOLD)) el.setAttribute(HOLD, '');
    for (const el of document.querySelectorAll(`[${UNDER}]`)) if (!under.has(el)) el.removeAttribute(UNDER);
    for (const el of under) if (!el.hasAttribute(UNDER)) el.setAttribute(UNDER, '');
  }

  // ---------- glass: FACEIT's dark greys with less alpha ----------
  const glass = () => Math.max(0, Math.min(0.85, Number(opts.glass) || 0));
  const COLOR = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)|#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;
  function rgba(m) {
    if (m[6]) {
      let h = m[6];
      if (h.length === 3) h = [...h].map((c) => c + c).join('');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    const a = m[4] == null ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  }
  // a dark, almost neutral grey that is (nearly) opaque: a surface, not a dimmer or a tint
  const surface = (r, g, b, a) => a >= 0.92 && Math.max(r, g, b) <= 64 && Math.max(r, g, b) - Math.min(r, g, b) <= 12;
  // in a gradient: any dark, almost neutral grey, whatever its alpha (a shade laid over the page)
  const dark = (r, g, b, a) => a > 0 && Math.max(r, g, b) <= 64 && Math.max(r, g, b) - Math.min(r, g, b) <= 12;
  function glassed(r, g, b, a, thin) {
    const top = Math.max(r, g, b), k = top <= 12 ? 1 : top <= 26 ? 0.85 : 0.6;
    return thin ? 'transparent' : `rgba(${r},${g},${b},${+Math.max(Math.min(a, 0.45), a * (1 - glass() * k)).toFixed(3)})`;
  }
  // a value with its dark greys made glass; null when there is none
  function swap(v, thin) {
    let hit = false;
    const out = String(v).replace(COLOR, (...m) => { const c = rgba(m); if (!(thin ? dark(...c) : surface(...c))) return m[0]; hit = true; return glassed(...c, thin); });
    return hit ? out : null;
  }

  // the page's stylesheets; a cross-origin one can't be read from here — fetched once and parsed apart
  const remote = new Map(); // href -> CSSStyleSheet | 'wait' | 'fail'
  function rulesOf(sh) {
    try { return sh.cssRules; } catch { /* cross-origin */ }
    const href = sh.href, got = href && remote.get(href);
    if (got instanceof CSSStyleSheet) return got.cssRules;
    if (href && !got) {
      remote.set(href, 'wait');
      fetch(href, { credentials: 'omit', cache: 'force-cache' }).then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((t) => { const s = new CSSStyleSheet(); s.replaceSync(t); remote.set(href, s); rewrite(true); })
        .catch(() => remote.set(href, 'fail'));
    }
    return null;
  }
  const sheetsOf = () => [...document.styleSheets, ...(document.adoptedStyleSheets || [])].filter((s) => s.ownerNode !== glassCss && s.ownerNode !== base);

  // rebuilt only when the page's rules changed (FACEIT adds rules as you move around): a cheap count first
  let sig = '';
  function rewrite(force) {
    if (!shown()) return;
    const g = glass();
    const sheets = sheetsOf();
    let n = 0;
    for (const s of sheets) { const r = rulesOf(s); if (r) n += r.length; }
    const now = `${g}|${sheets.length}|${n}|${sheets.map((s) => s.href || "").join(",")}`;
    if (!force && now === sig && glassCss?.isConnected) return;
    if (now === sig && glassCss?.isConnected) return;
    sig = now;
    if (!glassCss?.isConnected) {
      glassCss = document.createElement('style');
      glassCss.id = 'fx-wallpaper-glass';
      (document.head || document.documentElement).appendChild(glassCss);
    }
    if (!g) { glassCss.textContent = ''; return; }
    const out = [];
    const walk = (rules, wrap) => {
      for (const rule of rules) {
        if (rule.cssRules && !rule.selectorText) {
          // @media / @supports: keep the condition; other groups (layers, containers…) — their rules as they are
          const cond = rule.media ? `@media ${rule.media.mediaText}` : rule.conditionText && rule.constructor?.name === 'CSSSupportsRule' ? `@supports ${rule.conditionText}` : '';
          walk(rule.cssRules, cond ? [...wrap, cond] : wrap);
          continue;
        }
        const st = rule.style, sel = rule.selectorText;
        if (!st || !sel) continue;
        const decl = [];
        for (let i = 0; i < st.length; i++) {
          const p = st[i];
          if (!p.startsWith('--')) continue;
          const v = swap(st.getPropertyValue(p));
          if (v) decl.push(`${p}:${v}!important`);
        }
        const bg = st.backgroundColor && swap(st.backgroundColor);
        if (bg) {
          if (st.position === 'sticky' || st.position === 'fixed') decl.push(`background-color:${bg}!important;backdrop-filter:blur(16px) saturate(1.2)!important`);
          else decl.push(`background-color:${bg}!important`);
        }
        const img = st.backgroundImage;
        if (img && img.includes('gradient(')) { const v = swap(img); if (v) decl.push(`background-image:${v}!important`); }
        if (!decl.length) continue;
        let css = `${sel}{${decl.join(';')}}`;
        for (let i = wrap.length - 1; i >= 0; i--) css = `${wrap[i]}{${css}}`;
        out.push(css);
      }
    };
    for (const s of sheets) { const r = rulesOf(s); if (r) walk(r, []); }
    // design tokens set straight on the root element by FACEIT's scripts
    const root = getComputedStyle(document.documentElement), vars = [];
    for (let i = 0; i < root.length; i++) {
      const p = root[i];
      if (!p.startsWith('--')) continue;
      const v = swap(root.getPropertyValue(p).trim());
      if (v) vars.push(`${p}:${v}`);
    }
    if (vars.length) out.unshift(`html[${ON}]{${vars.join(';')}}`);
    const text = out.join('\n');
    if (glassCss.textContent !== text) glassCss.textContent = text;
  }

  // ---------- keeping up with the page ----------
  // the backdrops are looked for again 350 ms after a change; the glass (every CSS rule of the page walked
  // once more) at most every 1.5 s — FACEIT adds rules all the time as you move around
  let timer = 0, lastGlass = 0;
  const later = () => {
    if (timer || !shown()) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!alive()) return unmount();
      if (!frame?.isConnected || !base?.isConnected) return mount();
      FXPerf.time('wallpaper:sweep', sweep);
      if (Date.now() - lastGlass >= 1500) { lastGlass = Date.now(); FXPerf.time('wallpaper:glass', () => rewrite(false)); }
      else later();
    }, 350);
  };
  const watch = () => {
    new MutationObserver((list) => {
      if (list.every((m) => m.type === 'attributes')) return;
      if (shown() && document.documentElement.hasAttribute(ON)) windows();
      later();
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  addEventListener('resize', later);
  // a window that opens with an animation is measured once it has settled
  addEventListener('animationend', later, true);
  addEventListener('transitionend', later, true);
  setInterval(later, 2000);

  // ---------- settings ----------
  function apply() { if (document.body) mount(); }
  try {
    chrome.storage.local.get(['fxWallpaper', 'fxWpOpts'], (v) => {
      meta = v?.fxWallpaper || null;
      opts = { ...DEF, ...(v?.fxWpOpts || {}) };
      if (document.body) apply(); else document.addEventListener('DOMContentLoaded', apply, { once: true });
    });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area !== 'local') return;
      if (c.fxWpOpts) { opts = { ...DEF, ...(c.fxWpOpts.newValue || {}) }; if (shown()) mount(); }
      if (c.fxWallpaper) { meta = c.fxWallpaper.newValue || null; apply(); if (!shown()) unmount(); }
    });
  } catch { /* extension reloaded */ }
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch, { once: true });
})();
