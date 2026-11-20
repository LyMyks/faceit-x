// FACEIT X — FACEIT in your colour: its orange accent (buttons, links, the active tab, icons, the logo,
// charts) turned into the colour picked in the popup. FACEIT's orange is one family — #FF4B00 and its
// lighter / darker steps for hover and press, all at a hue of ~15–21° — written into its CSS rules, its
// palette tokens (--f-palette-orange-*) and SVG attributes of its charts. Every rule of the page is walked
// (the cross-origin stylesheets fetched and parsed apart, like the wallpaper's glass) and each colour of
// that family gets the new hue, keeping how much lighter or darker it was than the base orange.
// The level icons are drawn in that same orange (level 8–9): inside them the palette is given back.
// No orange flash: the rules built on every page seen so far are kept and put on the page at once on the
// next load (before FACEIT paints), and the rules FACEIT adds as you move around are recoloured right in
// the MutationObserver callback — before the browser draws the frame they appear in.
(() => {
  'use strict';
  if (window.__fxAccent) return;
  window.__fxAccent = true;

  const KEY = 'fxAccentCss';   // { accent, rules: { "selector": "decl" } } — every page's rules so far
  const MAX = 6000;            // rules kept
  let accent = '';             // '#rrggbb' or '' (off)
  let css = null;              // the <style>
  let saved = {};              // selector-with-wrap -> declarations, from this and earlier pages

  // ---------- colours ----------
  const COLOR = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)|#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;
  function parse(m) {
    if (m[6]) {
      let h = m[6];
      if (h.length === 3) h = [...h].map((c) => c + c).join('');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4] / (m[5] ? 100 : 1)];
  }
  function hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0, s = 0;
    if (d) {
      s = d / (1 - Math.abs(2 * l - 1));
      h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return [h, s, l];
  }
  function rgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v + m)) * 255));
  }
  // FACEIT's orange family, measured on its stylesheets (255,75,0 ×67, 255,85,0, 213,62,6, 224/194/163/133…)
  // and its palest tints (244,205,191 lights the top of the Season card's edge)
  const BRAND_L = 0.5; // #FF4B00
  const family = (r, g, b) => { const [h, s, l] = hsl(r, g, b); return h >= 14 && h <= 21 && l >= 0.2 && (s >= 0.85 ? l <= 0.8 : s >= 0.6 && l > 0.8 && l <= 0.9); };
  let target = null;   // [h, s, l] of the chosen colour
  function swap(v) {
    let hit = false;
    const out = String(v).replace(COLOR, (...m) => {
      const [r, g, b, a] = parse(m);
      if (!family(r, g, b)) return m[0];
      hit = true;
      const l0 = hsl(r, g, b)[2];
      const [R, G, B] = rgb(target[0], target[1], Math.max(0.05, Math.min(0.95, target[2] + (l0 - BRAND_L))));
      return a < 1 ? `rgba(${R},${G},${B},${+a.toFixed(3)})` : `rgb(${R},${G},${B})`;
    });
    return hit ? out : null;
  }

  // ---------- what is left alone ----------
  // the level icons (SVGs with a <style> of their own inside, class SkillIcon) and FACEIT's rank / level
  // tokens (level 8–9 = --f-rank-master, an orange); the palette IS recoloured, but given back inside
  // the level icons (their ring is var(--f-palette-orange-50))
  const LEVEL = /SkillIcon|skill-?level|level-?(icon|number|badge)/i;
  const KEEP_VAR = /^--(f-(rank|gradient-rank|level|skill|elo)|fill-(start|end))/i;
  const PALETTE = /^--f-palette-/i;
  const ICON = 'svg[class*="SkillIcon"]';
  const SHORT = ['background', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'outline', 'border-image', 'box-shadow', 'text-shadow'];
  const ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color'];

  // ---------- the page's rules ----------
  const remote = new Map(); // href -> CSSStyleSheet | 'wait' | 'fail'
  function rulesOf(sh) {
    try { return sh.cssRules; } catch { /* cross-origin */ }
    const href = sh.href, got = href && remote.get(href);
    if (got instanceof CSSStyleSheet) return got.cssRules;
    if (href && !got) {
      remote.set(href, 'wait');
      fetch(href, { credentials: 'omit', cache: 'force-cache' }).then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((t) => { const s = new CSSStyleSheet(); s.replaceSync(t); remote.set(href, s); build(true); })
        .catch(() => remote.set(href, 'fail'));
    }
    return null;
  }
  const sheets = () => [...document.styleSheets, ...(document.adoptedStyleSheets || [])]
    .filter((s) => s.ownerNode !== css && !s.ownerNode?.id?.startsWith?.('fx-') && !s.ownerNode?.closest?.('svg'));

  // a cheap look first: the number of rules (FACEIT's styled-components insert rules without a DOM change)
  let count = -1;
  let seen = new WeakSet();    // rules already walked
  const palette = {};          // the palette tokens as FACEIT has them — given back inside the level icons
  function countRules() {
    let n = 0;
    for (const s of sheets()) { const r = rulesOf(s); if (r) n += r.length; }
    return n;
  }

  function build(force) {
    if (!accent) return;
    const n = countRules();
    if (!force && n === count && css?.isConnected) return attrPass();
    count = n;
    const fresh = {};
    const walk = (rules, wrap) => {
      for (const rule of rules) {
        // an animation that runs through the orange (the "Матч найден" bar): !important is ignored inside
        // @keyframes, so the whole animation is written again under its name — ours comes last and wins
        if (rule.constructor?.name === 'CSSKeyframesRule' || rule.type === 7) {
          if (seen.has(rule)) continue;
          seen.add(rule);
          let hit = false;
          const frames = [...rule.cssRules].map((f) => {
            const d = [];
            for (let i = 0; i < f.style.length; i++) {
              const p = f.style[i], v = f.style.getPropertyValue(p), w = /#|rgb/i.test(v) ? swap(v) : null;
              if (w) hit = true;
              d.push(`${p}:${w || v}`);
            }
            return `${f.keyText}{${d.join(';')}}`;
          });
          if (hit) fresh[`@keyframes ${CSS.escape(rule.name)}`] = frames.join('');
          continue;
        }
        if (rule.cssRules && !rule.selectorText) {
          const cond = rule.media ? `@media ${rule.media.mediaText}` : rule.conditionText && rule.constructor?.name === 'CSSSupportsRule' ? `@supports ${rule.conditionText}` : '';
          walk(rule.cssRules, cond ? [...wrap, cond] : wrap);
          continue;
        }
        // a rule already looked at is skipped (a full walk is ~40 ms on FACEIT; new rules come in bursts)
        if (seen.has(rule)) continue;
        seen.add(rule);
        const st = rule.style, sel = rule.selectorText;
        if (!st || !sel || LEVEL.test(sel)) continue;
        const decl = [];
        for (let i = 0; i < st.length; i++) {
          const p = st[i], v = st.getPropertyValue(p);
          if (!/#|rgb/i.test(v) || KEEP_VAR.test(p)) continue;
          const w = swap(v);
          if (!w) continue;
          decl.push(`${p}:${w}!important`);
          if (PALETTE.test(p)) palette[p] = v.trim();
        }
        // a shorthand with a var() inside (background: radial-gradient(…, rgba(255,97,43,.45), var(…))) is
        // not split into longhands — only readable as itself (the Season card's glowing edge)
        for (const p of SHORT) {
          const v = st.getPropertyValue(p);
          if (!v || !/var\(/.test(v) || !/#|rgb/i.test(v)) continue;
          const w = swap(v);
          if (w) decl.push(`${p}:${w}!important`);
        }
        if (decl.length) fresh[(wrap.length ? wrap.join('{') + '{' : '') + sel] = decl.join(';');
      }
    };
    for (const s of sheets()) { const r = rulesOf(s); if (r) walk(r, []); }
    // tokens set straight on the root element by FACEIT's scripts
    const inline = document.documentElement.style;
    for (let i = 0; i < inline.length; i++) {
      const p = inline[i];
      if (!p.startsWith('--') || KEEP_VAR.test(p)) continue;
      const v = inline.getPropertyValue(p), w = swap(v);
      if (!w) continue;
      fresh[':root'] = (fresh[':root'] ? fresh[':root'] + ';' : '') + `${p}:${w}!important`;
      if (PALETTE.test(p)) palette[p] = v.trim();
    }
    if (Object.keys(palette).length) {
      const give = Object.entries(palette).map(([p, v]) => `${p}:${v}!important`).join(';');
      if (saved[`${ICON},${ICON} *`] !== give) fresh[`${ICON},${ICON} *`] = give;
    }
    if (!Object.keys(fresh).length) return attrPass(); // nothing loaded yet: the saved rules stay on
    let changed = false;
    for (const [k, v] of Object.entries(fresh)) if (saved[k] !== v) { saved[k] = v; changed = true; }
    attrPass(changed);
    if (changed) store();
  }

  // charts and some icons carry the colour as an SVG attribute (stroke="#FF4B00", stop-color…): CSS beats
  // such attributes, so a rule per value found on the page, outside the level icons
  const attrSeen = new Set();
  // one element: its SVG colour attributes and its inline style. Returns whether a rule was added
  function scanEl(el) {
    if (el.nodeType !== 1) return false;
    let changed = false;
    if (el.closest('svg')) {
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (!v || attrSeen.has(a + v) || !/#|rgb/i.test(v)) continue;
        attrSeen.add(a + v);
        const w = swap(v);
        if (!w) continue;
        const q = `[${a}="${v.replace(/"/g, '\\"')}"]`;
        saved[`svg:not([class*="SkillIcon"]) ${q},svg${q}:not([class*="SkillIcon"])`] = `${a}:${w}!important`;
        changed = true;
      }
    }
    // inline styles React writes on an element (style="color: rgb(255, 75, 0);" — the room's "Премиум-матч"):
    // a !important rule beats them. Matched at the property's start ("; color:" — not "background-color:")
    const style = el.getAttribute('style');
    if (style && /#|rgb/i.test(style) && !el.closest('svg[class*="SkillIcon"]')) {
      for (const part of style.split(';')) {
        const i = part.indexOf(':');
        if (i < 0) continue;
        const p = part.slice(0, i).trim().toLowerCase(), v = part.slice(i + 1).trim();
        if (!p || !v || p.startsWith('--') || !/#|rgb/i.test(v) || attrSeen.has('s' + p + v)) continue;
        attrSeen.add('s' + p + v);
        const w = swap(v);
        if (!w) continue;
        const q = `${p}: ${v}`.replace(/"/g, '\\"');
        saved[`[style^="${q}"],[style*="; ${q}"],[style*=";${q}"]`] = `${p}:${w}!important`;
        changed = true;
      }
    }
    return changed;
  }
  const PAINTED = 'svg [fill],svg [stroke],svg [stop-color],svg[fill],svg[stroke],[style*="rgb"],[style*="#"]';
  // the whole page now and then (FACEIT changes it all the time): at most every 0.5 s unless the rules
  // changed — and a pass that falls inside those 0.5 s runs at their end instead of being dropped
  let attrAt = 0, attrT = 0;
  function attrPass(force) {
    const wait = 500 - (Date.now() - attrAt);
    if (!force && wait > 0) { if (!attrT) attrT = setTimeout(() => { attrT = 0; attrPass(); }, wait); return; }
    attrAt = Date.now();
    let changed = !!force;
    for (const el of document.querySelectorAll(PAINTED)) if (scanEl(el)) changed = true;
    if (changed) { put(); store(); }
  }

  function text() {
    return Object.entries(saved).map(([k, v]) => {
      const parts = k.split('{');                       // "@media x{@supports y{.sel" → wrapped
      const sel = parts.pop();
      return parts.reduce((c, w) => `${w}{${c}}`, `${sel}{${v}}`);
    }).join('\n');
  }
  // the <style> goes after FACEIT's own; its rules are !important anyway
  function put() {
    if (!accent) { css?.remove(); css = null; return; }
    if (!css?.isConnected) {
      css = css || Object.assign(document.createElement('style'), { id: 'fx-accent' });
      document.documentElement.appendChild(css);
    }
    const t = text();
    if (css.textContent !== t) css.textContent = t;
  }
  let storeT = 0;
  function store() {
    clearTimeout(storeT);
    storeT = setTimeout(() => {
      const keys = Object.keys(saved);
      if (keys.length > MAX) for (const k of keys.slice(0, keys.length - MAX)) delete saved[k];
      try { chrome.storage.local.set({ [KEY]: { accent, rules: saved } }); } catch { /* extension reloaded */ }
    }, 1500);
  }

  // ---------- keeping up with the page ----------
  // right in the observer callback: it runs before the frame with FACEIT's new elements is drawn, so a new
  // component never shows up orange first (the rule count is cheap; the full walk only when it changed)
  // Elements that come in or get a new style / colour are looked at right here too — a dialog that pops up
  // with its colour inline (or animates it) is in our colour in its very first frame
  new MutationObserver((list) => {
    if (!accent || !target) return;
    let added = false, changed = false;
    for (const m of list) {
      if (m.target === css || m.target.parentNode === css) continue;   // our own text
      if (m.type === 'attributes') { if (scanEl(m.target)) changed = true; continue; }
      added = true;
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (scanEl(n)) changed = true;
        for (const el of n.querySelectorAll(PAINTED)) if (scanEl(el)) changed = true;
      }
    }
    if (changed) { put(); store(); }   // kept for the next page load too
    if (!added) return;
    if (window.FXPerf) FXPerf.time('accent:build', () => build(false)); else build(false);
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke', 'stop-color'] });

  function set(hex, cached) {
    const was = accent;
    accent = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.toLowerCase() : '';
    if (!accent) { saved = {}; attrSeen.clear(); return put(); }
    const n = parseInt(accent.slice(1), 16);
    target = hsl(n >> 16, (n >> 8) & 255, n & 255);
    if (was !== accent) { saved = cached?.accent === accent ? { ...(cached.rules || {}) } : {}; attrSeen.clear(); seen = new WeakSet(); count = -1; }
    put();
    build(true);
  }
  // the saved rules first — straight from local storage, before the setting is even read (one wait less
  // before FACEIT's first paint); then the setting, which may turn it off or change the colour
  chrome.storage.local.get(KEY, (v) => {
    const c = v?.[KEY];
    if (c?.accent && c.rules && !accent) set(c.accent, c);
    chrome.storage.sync.get({ accent: '' }, (s) => set(s.accent, c));
  });
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c.accent) set(c.accent.newValue); });
})();
