// FACEIT X — one look for everything the extension puts on FACEIT's pages: the palette, the glass, the
// fonts and a few small parts (chip, card, tooltip, level ring) that every feature builds from, so a chip
// in the party row looks and behaves like the one on the ELO banner. Content scripts read it as FXUI;
// shadow roots take FXUI.CSS and use its classes.
(function (root) {
  'use strict';
  if (root.FXUI) return;

  const MONO = '"JetBrains Mono",ui-monospace,"Cascadia Mono",Consolas,monospace';
  const PIX = `Silkscreen,${MONO}`;
  const SANS = 'Geist,"Inter","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
  // Shared surfaces and semantic colours for the isolated widgets.
  const TOKENS = '--card:#1c1c1d;--line:#39393b;--text:#f4f3ef;--dim:#b0b0b1;--accent:#ff443c;--red:#ff5750;--good:#ade388;--bad:#ff746c;--warn:#edd194';
  const GLASS = 'background:#19191a;box-shadow:inset 0 1px #ffffff0a,0 8px 20px #0005';
  const GLASS_POP = 'background:#202021;box-shadow:0 12px 32px #0009,inset 0 1px #ffffff12';
  const GLASS_CHIP = 'background:#222223;border:1px solid #444445;box-shadow:0 3px 8px #0004';
  const MOTION = `
    @keyframes fx-reveal { from { opacity:0; translate:0 3px; } }
    :focus-visible { outline:2px solid #ff635c; outline-offset:2px; }
    @media (prefers-reduced-motion:no-preference) {
      .pop,.mm,.pane.on,.card,.wrap,.wg { animation:fx-reveal .22s ease-out; }
      @keyframes fx-grow { from { scale:0 1; } }
      .rb u i,.wp u i { transform-origin:left; animation:fx-grow .42s ease-out; }
      .wg,.tile,.rb,.chip { transition:background-color .2s,border-color .2s,box-shadow .2s; }
      button { transition:background-color .15s,color .15s,border-color .15s; }
      button:active:not(:disabled) { scale:.98; }
    }
    @media (prefers-reduced-motion:reduce) {
      *,*::before,*::after { animation-duration:.01ms!important; transition-duration:.01ms!important; animation-iteration-count:1!important; }
    }`;
  const NOTICE = `
    .t { background:#1b1b1c; border-color:#444; border-radius:20px;
      box-shadow:inset 0 1px #ffffff0d,0 12px 30px #0009; font:550 13px/1.4 ${SANS}; }
    .t .x { flex:none; display:grid; place-content:center; width:36px; height:36px;
      border-radius:50%; background:#efeee9; color:#161616; font:400 16px/1 "FX Matrix",${MONO}; position:relative; }
    .t .x i { position:absolute; right:3px; top:2px; color:#e32b25; font:11px/1 ${SANS}; }
    .t.ok { border-color:#515152; }
    .t code { color:#efeee9; background:#0b0b0b; border-color:#383838; overflow-wrap:anywhere; }
    .t small { color:#b5b5b6; }
    .t button:not(.cl) { border-radius:99px; font:650 11px/1.2 ${MONO}; }
    .t button:not(.cl):hover { background:#efeee9; color:#141414; border-color:transparent; }
    ${MOTION}`;

  // the parts, for a shadow root: <style>${FXUI.CSS}</style><span class="fx">…</span>
  const CSS = `:host{all:initial}
    .fx{${TOKENS};color:var(--text);font:500 12px/1.45 ${SANS};font-variant-numeric:tabular-nums}
    .fx *{box-sizing:border-box}
    .good{color:var(--good)}.bad{color:var(--red)}.warn{color:var(--warn)}.dim{color:var(--dim)}
    .chip{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:7px;height:24px;padding:0 10px;border-radius:99px;${GLASS_CHIP};
      color:#e6e6e8;font:600 12px/1 ${MONO};font-variant-numeric:tabular-nums;white-space:nowrap;cursor:default;transition:border-color .15s}
    .chip.s{height:20px;padding:0 8px;gap:5px;font-size:10.5px}
    .chip[tabindex]{cursor:help}
    .chip[tabindex]:hover,.chip[tabindex]:focus-visible{border-color:#fff}
    .chip:focus-visible{outline:2px solid var(--red);outline-offset:2px}
    .chip.good{border-color:#ade38866}.chip.bad{border-color:rgba(255,59,48,.5)}.chip.warn{border-color:rgba(255,200,0,.5)}
    .chip b{font-weight:800}
    .chip em{font-style:normal;display:inline-grid;place-items:center;width:13px;height:13px;border-radius:50%;border:1px solid #5a5a60;color:#9a9aa0;font-size:9px;line-height:1}
    .chip svg{flex:none;display:block}
    .card{${GLASS};border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:14px 16px}
    .pop{display:none;position:fixed;z-index:2147483000;width:310px;max-width:calc(100vw - 16px);padding:12px 14px;border-radius:12px;
      ${GLASS_POP};border:1px solid rgba(255,255,255,.12);color:#cfcfd4;font:500 12px/1.5 ${MONO};white-space:normal;text-align:left;cursor:default}
    .pop b{color:#fff}
    .pop .ttl{color:#fff;font-weight:600;margin-bottom:8px}
    .pop p{margin:10px 0 0;font-size:10.5px;line-height:1.5;color:#6f6f75}
    .px{font:400 8px/1.2 ${PIX};letter-spacing:.8px;text-transform:uppercase;color:var(--dim)}
    .list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:#cfcfd4}
    .list li{position:relative;padding-left:16px}
    .list li::before{content:"\\25CF";position:absolute;left:0;top:0;width:10px;text-align:center;font-size:8px;line-height:17px;color:#4a4a4f}
    .list li.good::before{content:"\\25B2";color:var(--good)}
    .list li.bad::before{content:"\\25BC";color:var(--red)}
    .list li.warn::before{content:"!";font-weight:800;color:var(--warn)}
    .list li.dim{color:var(--dim)}
    .dots{display:flex;gap:4px;margin:2px 0 8px}
    .dots i{width:16px;height:16px;border-radius:4px;display:grid;place-items:center;font:700 8.5px/1 ${MONO};font-style:normal;background:#2a2a2e;color:#cfcfd4}
    .dots i.w{background:var(--good);color:#0b0b0c}.dots i.l{background:var(--red);color:#fff}
    @media (prefers-reduced-motion:no-preference){.chip{animation:fxin .25s ease}@keyframes fxin{from{opacity:0}}}${MOTION}`;

  const LEVEL_COLOR = (l) => (l <= 1 ? '#eee' : l <= 3 ? '#1CE400' : l <= 7 ? '#FFC800' : l <= 9 ? '#FF6309' : '#FE1F00');
  // a level ring like FACEIT's: filled up to the level, the digit in the middle
  const ring = (lv, px = 20) => `<svg viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#0b0b0c"/>
    <path d="M6.5 18.4A8.4 8.4 0 1 1 17.5 18.4" stroke="#3a3a3a" stroke-width="2.4"/>
    <path d="M6.5 18.4A8.4 8.4 0 1 1 17.5 18.4" stroke="${LEVEL_COLOR(lv)}" stroke-width="2.4" pathLength="10" stroke-dasharray="${(lv * 0.99).toFixed(2)},100"/>
    <text x="12" y="12.6" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="700" font-family="Arial,sans-serif" fill="${LEVEL_COLOR(lv)}">${lv}</text></svg>`;
  const PEOPLE = '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="5" r="2.6"/><circle cx="11.2" cy="5.6" r="2.1"/><path d="M1 13.5c0-2.6 2-4.3 4.5-4.3S10 10.9 10 13.5z"/><path d="M10.6 13.5c0-1.5-.5-2.8-1.4-3.7.6-.3 1.2-.4 1.9-.4 2.1 0 3.9 1.5 3.9 4.1z"/></svg>';

  // a chance as a colour: red → orange → yellow at 50% → green at 100%; { c, glow } for --pc / --pcg
  function chance(p) {
    const hue = Math.round(p < 0.5 ? 4 + 112 * p : 60 + 120 * (p - 0.5));
    return { c: `hsl(${hue},100%,62%)`, glow: `hsla(${hue},100%,55%,.45)` };
  }

  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // a .pop next to its chip. The tip is fixed to the viewport, but FACEIT's boxes may be a containing
  // block of their own (container queries): its origin is measured first and the position is given
  // relative to it. Below the chip, or above when there is no room
  function place(tip, anchor) {
    tip.style.cssText = 'display:block;left:0;top:0';
    const o = tip.getBoundingClientRect(), c = anchor.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const x = Math.min(Math.max(8, c.left), Math.max(8, innerWidth - w - 8));
    let y = c.bottom + 8;
    if (y + h > innerHeight - 8) y = Math.max(8, c.top - h - 8);
    tip.style.cssText = `display:block;left:${(x - o.left).toFixed(1)}px;top:${(y - o.top).toFixed(1)}px`;
  }
  // hover / focus on a [data-pop="id"] chip shows the .pop with that id, inside the same shadow root
  function wire(shadow) {
    const find = (e) => e.target.closest?.('[data-pop]');
    const show = (chip) => { const tip = shadow.getElementById(chip.dataset.pop); if (tip) place(tip, chip); };
    const hide = (chip) => { const tip = shadow.getElementById(chip.dataset.pop); if (tip) tip.style.cssText = ''; };
    shadow.addEventListener('pointerover', (e) => { const c = find(e); if (c) show(c); });
    shadow.addEventListener('pointerout', (e) => { const c = find(e); if (c && !c.contains(e.relatedTarget)) hide(c); });
    shadow.addEventListener('focusin', (e) => { const c = find(e); if (c) show(c); });
    shadow.addEventListener('focusout', (e) => { const c = find(e); if (c) hide(c); });
  }
  // a shadow host for a part placed inside FACEIT's own elements. FACEIT's buttons and links may wrap
  // it: clicks and keys stop at the host
  function host(tag, data, display = 'inline-flex') {
    const h = document.createElement(tag);
    for (const [k, v] of Object.entries(data || {})) h.dataset[k] = v;
    h.style.cssText = `all:initial;display:${display};`;
    const shadow = h.attachShadow({ mode: 'open' });
    for (const t of ['click', 'pointerdown', 'mousedown', 'keydown', 'keyup']) h.addEventListener(t, (e) => e.stopPropagation());
    wire(shadow);
    return h;
  }

  const PROFILE_MATCHES = /\/players\/([^/]+)(?:\/(cs2|csgo)(?:\/.*)?)?\/?$/i;
  const PROFILE_OVERVIEW = /\/players\/[^/]+(?:\/cs2)?\/?$/i;
  const MATCH_LINK = 'a[href*="/room/"]';
  function profileMatchRows() {
    return [...document.querySelectorAll(`${MATCH_LINK}, tr`)].flatMap((row) => {
      const link = row.tagName === 'A' ? row : row.querySelector(MATCH_LINK);
      const id = link?.getAttribute('href')?.match(/\/room\/(1-[0-9a-f-]{36})(?:[/?#]|$)/i)?.[1];
      if (!id || !row.getClientRects().length || getComputedStyle(row).display !== 'table-row') return [];
      return [{ row, id: id.toLowerCase() }];
    });
  }

  function profileMatchHeader(row) {
    for (let box = row.parentElement, depth = 0; box && depth < 5; box = box.parentElement, depth++) {
      const header = box.querySelector('thead tr, [class*="MatchTableHead"] > :first-child, [role="row"]:has([role="columnheader"])');
      const nativeCount = (el) => [...el.children].filter((cell) => !cell.matches('[data-fx-lobby], [data-fx-recent-stat]')).length;
      if (header && nativeCount(header) === nativeCount(row)) return header;
    }
    return null;
  }

  root.FXUI = { NOTICE, MOTION, MONO, PIX, SANS, TOKENS, GLASS, GLASS_POP, GLASS_CHIP, CSS, LEVEL_COLOR, ring, PEOPLE, chance, esc, place, wire, host, PROFILE_MATCHES, PROFILE_OVERVIEW, profileMatchRows, profileMatchHeader };
})(typeof window !== 'undefined' ? window : globalThis);
