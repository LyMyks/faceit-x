// FACEIT X — colours the У/С/А column of match tables the way FACEIT itself does on the full match
// history page: green when kills ≥ deaths, red otherwise. FACEIT leaves it white in "Недавние матчи"
// on the profile overview. Everything else (the "Недавние результаты" card, the rating) stays as is.
// Found by text (classes are hashed): a "12 / 14 / 0" cell under a "У/С/А" header in the same column.
// FACEIT redraws the table now and then (e.g. while the newest match's rating is being computed): those
// fresh cells are recoloured right in the MutationObserver callback, before the browser paints the
// frame, so they never flash white.
(() => {
  'use strict';
  if (window.__fxStatColor) return;
  window.__fxStatColor = true;

  const GOOD = 'rgb(108, 230, 134)', BAD = 'rgb(255, 112, 112)'; // FACEIT's own shades on the history page
  const KDA = /^\d+\s*\/\s*\d+\s*\/\s*\d+$/;
  const HEAD = new Set(['У/С/А', 'K/D/A']);
  const OURS = '#faceit-x-root, [data-fx-badge], [data-fx-rt], [data-fx-strip], [data-fx-tip]';
  // FACEIT puts invisible direction marks (U+200E, U+200F, U+202A…U+202E, U+2066…U+2069) in front of
  // some numbers: "<LRM>12 / 14 / 0". Built from char codes so the source itself has no such characters.
  const ch = (c) => String.fromCharCode(c);
  const MARKS = new RegExp(`[${ch(0x200e)}${ch(0x200f)}${ch(0x202a)}-${ch(0x202e)}${ch(0x2066)}-${ch(0x2069)}]`, 'g');
  const clean = (s) => s.replace(MARKS, '').trim();
  const rgb = (c) => (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
  const colourful = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) > 60;

  // what a coloured cell looks like (its tag and FACEIT's hashed classes, its parent's too): a redrawn
  // row gets new elements of the very same shape, recognised without measuring the page again
  const shapes = new Set();
  const shape = (el) => `${el.tagName}.${el.className}|${el.parentElement?.tagName}.${el.parentElement?.className}`;

  // the text of a cell, or null when it isn't a "kills / deaths / assists" cell
  function cellText(el) {
    if (!el || el.closest(OURS)) return null;
    const t = clean(el.textContent);
    if (!KDA.test(t)) return null;
    if (!isTile(el)) return t;
    // painted by mistake before it was recognised: give it back its own colour
    if (el.dataset.fxKda != null) { delete el.dataset.fxKda; el.style.removeProperty('color'); }
    return null;
  }
  // a stat tile ("17 / 17 / 5" with the label "У/С/А" under it, as in "Недавние результаты" and
  // "Показатели") is not a table cell. Climb from the number while the box holds no other K/D/A
  // number (a table's rows would): a "У/С/А" label below the number inside that box = a tile
  const tiles = new WeakMap();
  function isTile(el) {
    if (tiles.has(el)) return tiles.get(el);
    let res = false;
    const r = el.getBoundingClientRect(), top = r.top;
    if (!r.height) return false; // not laid out yet: decide later, don't remember
    for (let box = el.parentElement, i = 0; box && box !== document.body && i < 6; box = box.parentElement, i++) {
      const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let kda = 0, label = false;
      for (let n; (n = w.nextNode());) {
        const s = clean(n.nodeValue);
        if (KDA.test(s)) kda++;
        else if (s.length < 12 && HEAD.has(s.replace(/\s+/g, '').toUpperCase()) && n.parentElement.getBoundingClientRect().top >= top + 4) label = true;
      }
      if (kda > 1) break;
      if (label) { res = true; break; }
    }
    tiles.set(el, res);
    return res;
  }
  function paint(el, t, color) {
    // history.js colours this cell itself (its own mark, data-fx-col): leave it to it. Both used to share
    // that mark — history.js wiped this script's colour on every pass and it came back: the column blinked
    if (el.dataset.fxCol != null) { delete el.dataset.fxKda; return; }
    // FACEIT already coloured it (the history page): leave it
    if (el.dataset.fxKda == null && colourful(rgb(color ?? getComputedStyle(el).color))) return;
    const [k, d] = t.split('/').map((v) => parseInt(v, 10));
    const want = k >= d ? GOOD : BAD;
    el.dataset.fxKda = '';
    if (el.style.getPropertyValue('color') !== want) el.style.setProperty('color', want, 'important');
  }

  function scan() {
    if (!document.body) return;
    // column headers; the "Недавние результаты" card has a У/С/А label too, but under its value,
    // so it never counts as a header for it (a header must be above the cell)
    const heads = [];
    const hw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.length < 12 && HEAD.has(n.nodeValue.replace(/\s+/g, '').toUpperCase()) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = hw.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest(OURS)) continue;
      const r = el.getBoundingClientRect();
      if (r.width) heads.push(r);
    }
    if (!heads.length) return;
    const todo = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (KDA.test(clean(n.nodeValue)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement, t = cellText(el);
      if (!t || t !== clean(n.nodeValue)) continue;
      const r = el.getBoundingClientRect(), cx = (r.left + r.right) / 2;
      // its column header: a У/С/А above it, in the same column, not far up (one table, not the page)
      const h = heads.find((x) => x.bottom <= r.top + 2 && r.top - x.bottom < 1200 && cx >= x.left - 30 && cx <= x.right + 30);
      if (!h) continue;
      shapes.add(shape(el));
      todo.push([el, t]);
    }
    // measured everything first, painted after: a style change between two measurements makes the
    // browser recalculate the page each time
    const cols = todo.map(([el]) => (el.dataset.fxKda == null && el.dataset.fxCol == null ? getComputedStyle(el).color : null));
    todo.forEach(([el, t], i) => paint(el, t, cols[i]));
  }

  // the fast path: cells of a known shape that FACEIT just put on the page (or rewrote, or whose style it
  // reset) get their colour before the next frame is drawn
  function fresh(list) {
    if (!shapes.size) return;
    const check = (el) => { const t = el && shapes.has(shape(el)) ? cellText(el) : null; if (t) paint(el, t); };
    for (const m of list) {
      // one of ours had its style or classes rewritten by FACEIT: put the colour back
      if (m.type === 'attributes') { if (m.target.dataset?.fxKda != null) { const t = cellText(m.target); if (t) paint(m.target, t); } continue; }
      if (m.type === 'characterData') { check(m.target.parentElement); continue; }
      for (const n of m.addedNodes) {
        if (n.nodeType === 3) { check(n.parentElement); continue; }
        if (n.nodeType !== 1) continue;
        check(n);
        const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT, {
          acceptNode: (x) => (KDA.test(clean(x.nodeValue)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
        });
        for (let x; (x = w.nextNode());) check(x.parentElement);
      }
    }
  }

  const schedule = FXSched(scan, 400, 1000);
  // fresh cells are painted once per frame, right before it is drawn (requestAnimationFrame): still no
  // white flash, but FACEIT's own render is not slowed by our measuring in the middle of it
  let batch = [], frame = 0;
  const flush = () => { frame = 0; const list = batch; batch = []; FXPerf.time('statcolor:fresh', () => fresh(list)); };
  new MutationObserver((list) => {
    if (shapes.size) { batch.push(...list); if (!frame) frame = requestAnimationFrame(flush); }
    // a full re-check only for new or changed content; style/class changes (ours included) don't need it
    if (list.some((m) => m.type !== 'attributes')) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
  schedule();
})();
