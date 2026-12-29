// FACEIT X — colours on FACEIT's own match history (profile → CS2 → match history):
// K/D/A, K/D and ADR turn green or red by how good they are, brighter at the extremes.
// Columns are found by the data itself, not by header text, so it works in every FACEIT language:
// "27 / 14 / 4" is K/D/A, and the next two numbers in the same row are K/D and ADR.
(() => {
  'use strict';
  if (window.__fxHistory) return;
  window.__fxHistory = true;

  let enabled = true;
  const PAGE = FXUI.PROFILE_MATCHES;
  const KDA = /^\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*$/;
  const NUM = /^\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*$/;

  // green / red, two strengths each
  const C = { g2: '#35e07a', g1: '#8be3a0', r1: '#ff8a7a', r2: '#ff4b4b' };
  const byKd = (kd) => (kd >= 1.3 ? C.g2 : kd >= 1 ? C.g1 : kd >= 0.8 ? C.r1 : C.r2);
  const byAdr = (adr) => (adr >= 100 ? C.g2 : adr >= 80 ? C.g1 : adr >= 65 ? C.r1 : C.r2);

  let pass = null; // elements coloured in this pass; anything else coloured earlier gets cleaned up
  function paint(el, color, key) {
    pass?.add(el);
    if (el.dataset.fxCol === key && el.style.getPropertyValue('color') === color) return;
    el.dataset.fxCol = key;
    el.style.setProperty('color', color, 'important');
    el.style.setProperty('font-weight', color === C.g2 || color === C.r2 ? '700' : '600', 'important');
  }
  function clear(keep) {
    document.querySelectorAll('[data-fx-col]').forEach((el) => {
      if (keep?.has(el)) return;
      el.style.removeProperty('color');
      el.style.removeProperty('font-weight');
      delete el.dataset.fxCol;
    });
  }

  // ---- way 1: by the column headers (У/С/А, У/С, СУ/Р or K/D/A, K/D, ADR) and on-screen position ----
  // Works whatever the markup is: every number that sits under a header, row by row.
  const HEAD = { 'У/С/А': 'kda', 'K/D/A': 'kda', 'У/С': 'kd', 'K/D': 'kd', 'СУ/Р': 'adr', 'ADR': 'adr' };
  const norm = (s) => s.replace(/\s+/g, '').toUpperCase();
  // the label of a stat tile ("87.1" with "СУ/Р" under it — the profile's "Показатели"), not a column
  // header: in its own small box there is a number above it. A real header row holds other headers
  // first (climbing stops there), and its numbers are all below it
  function tileLabel(el, r) {
    for (let box = el.parentElement, i = 0; box && box !== document.body && i < 4; box = box.parentElement, i++) {
      const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let other = false, above = false;
      for (let n; (n = w.nextNode());) {
        if (n.parentElement === el) continue;
        const s = n.nodeValue.trim();
        if (s.length < 12 && HEAD[norm(s)]) { other = true; break; }
        if (/\d/.test(s) && n.parentElement.getBoundingClientRect().bottom <= r.top + 2) above = true;
      }
      if (other) return false;
      if (above) return true;
    }
    return false;
  }
  // …and the value of such a tile: its label sits below it in the same small box (a match row has none;
  // climbing stops once the box holds another K/D/A — the whole table)
  function tileValue(el, r) {
    for (let box = el.parentElement, i = 0; box && box !== document.body && i < 4; box = box.parentElement, i++) {
      const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let kda = 0, label = false;
      for (let n; (n = w.nextNode());) {
        const s = n.nodeValue.trim();
        if (KDA.test(s)) kda++;
        else if (s.length < 12 && HEAD[norm(s)] && n.parentElement.getBoundingClientRect().top >= r.bottom - 2) label = true;
      }
      if (kda > 1) return false;
      if (label) return true;
    }
    return false;
  }
  function byHeaders() {
    const cand = { kda: [], kd: [], adr: [] };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.length < 12 && HEAD[norm(n.nodeValue)] ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest('#faceit-x-root, [data-fx-badge]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width && !tileLabel(el, r)) cand[HEAD[norm(n.nodeValue)]].push({ el, r });
    }
    // one header row: K/D/A, then K/D and ADR on the same line to the right of it. A stray "K/D"
    // anywhere else on the page must not turn another column (FACEIT's rating) into "K/D".
    const sameLine = (a, b) => Math.abs((a.r.top + a.r.bottom) / 2 - (b.r.top + b.r.bottom) / 2) < 10;
    const heads = {};
    for (const kda of cand.kda) {
      const right = (list) => list.filter((h) => sameLine(h, kda) && h.r.left >= kda.r.right - 2).sort((a, b) => a.r.left - b.r.left)[0];
      const kd = right(cand.kd);
      if (kd) { heads.kda = kda; heads.kd = kd; const adr = right(cand.adr); if (adr) heads.adr = adr; break; }
    }
    if (!heads.kda || !heads.kd) return false;
    // the table: the smallest ancestor holding both headers
    let box = heads.kda.el;
    while (box && !box.contains(heads.kd.el)) box = box.parentElement;
    // …that is only the header row: go up until the block also holds the match rows below it
    while (box && box !== document.body && box.getBoundingClientRect().bottom < heads.kda.r.bottom + 120) box = box.parentElement;
    if (!box) return false;
    // column bands, never wider than halfway to the neighbouring header (so they can't spill over)
    const hs = Object.entries(heads).sort((a, b) => a[1].r.left - b[1].r.left);
    const cols = hs.map(([k, h], i) => {
      const prev = hs[i - 1]?.[1].r, next = hs[i + 1]?.[1].r;
      return {
        k,
        l: Math.max(h.r.left - 12, prev ? (prev.right + h.r.left) / 2 : -Infinity),
        rt: Math.min(h.r.right + 12, next ? (h.r.right + next.left) / 2 : Infinity),
        top: h.r.bottom
      };
    });
    cols[0].l = Math.max(cols[0].l, heads.kda.r.left - 12);
    // every number in the table below the headers → its column (by x) and its row (by y)
    const rows = [];
    const t = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/\d/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = t.nextNode());) {
      const el = n.parentElement;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.height) continue;
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      const col = cols.find((c) => cx >= c.l && cx <= c.rt && r.top >= c.top - 2);
      if (!col) continue;
      let row = rows.find((x) => Math.abs(x.y - cy) < 12);
      if (!row) rows.push(row = { y: cy, kda: [], kd: [], adr: [] });
      row[col.k].push([el, n.nodeValue]);
    }
    let done = 0;
    for (const row of rows) {
      const nums = row.kda.flatMap(([, v]) => (v.match(/\d+/g) || []).map(Number));
      if (nums.length >= 3) {
        const [k, d] = nums;
        const c = byKd(d ? k / d : k);
        row.kda.forEach(([el, v]) => paint(el, c, v));
        done++;
      }
      const kd = row.kd.map(([el, v]) => [el, parseFloat(v.replace(',', '.')), v]).find((x) => Number.isFinite(x[1]));
      if (kd) paint(kd[0], byKd(kd[1]), kd[2]);
      const adr = row.adr.map(([el, v]) => [el, parseFloat(v.replace(',', '.')), v]).find((x) => x[1] >= 10);
      if (adr) paint(adr[0], byAdr(adr[1]), adr[2]);
    }
    return done > 0;
  }

  function colorOverview() {
    for (const { row } of FXUI.profileMatchRows()) {
      const header = FXUI.profileMatchHeader(row);
      const nativeCells = (el) => [...(el?.children || [])].filter((cell) => !cell.hasAttribute('data-fx-lobby'));
      const cells = nativeCells(row);
      nativeCells(header).forEach((label, index) => {
        const kind = HEAD[norm(label.textContent)];
        const cell = cells[index];
        const raw = cell?.textContent.trim();
        if (kind === 'kda') {
          const values = raw?.match(KDA);
          if (values) paint(cell, byKd(+values[2] ? +values[1] / +values[2] : +values[1]), raw);
        } else if (kind && raw && NUM.test(raw)) {
          const value = Number(raw.replace(',', '.'));
          paint(cell, kind === 'kd' ? byKd(value) : byAdr(value), raw);
        }
      });
    }
  }

  function scan() {
    timer = null;
    if (!enabled || !PAGE.test(location.pathname) || !document.body) return;
    pass = new Set();
    try {
      if (FXUI.PROFILE_OVERVIEW.test(location.pathname)) colorOverview();
      else scanRows();
    } finally { clear(pass); pass = null; }
  }
  function scanRows() {
    if (byHeaders()) return;
    // ---- way 2 (no headers found): K/D/A by its "a / b / c" text, then the next numbers in the row ----
    // K/D/A may be one text ("27 / 14 / 4") or split into pieces ("27", "/", "14"…): take the smallest
    // element whose whole text is a K/D/A
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/\d/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    const found = new Set();
    for (let n; (n = w.nextNode());) {
      let el = n.parentElement;
      for (let up = 0; el && up < 3 && !KDA.test(el.textContent); up++) el = el.parentElement;
      if (el && KDA.test(el.textContent)) found.add(el);
    }
    for (const el of found) {
      if (el.closest('[data-fx-badge], #faceit-x-root, textarea, [contenteditable="true"]')) continue;
      const text = el.textContent;
      const [, k, d] = text.match(KDA).map(Number);
      const r = el.getBoundingClientRect();
      if (!r.height || tileValue(el, r)) continue;
      paint(el, byKd(d ? k / d : k), text);
      // the next numbers on the same line: K/D, then ADR
      const after = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      after.currentNode = el;
      const nums = [];
      for (let m, steps = 0; nums.length < 2 && steps < 40 && (m = after.nextNode()); steps++) {
        if (el.contains(m) || !m.nodeValue.trim()) continue;
        const pe = m.parentElement;
        if (!pe) continue;
        const pr = pe.getBoundingClientRect();
        if (Math.abs((pr.top + pr.bottom) / 2 - (r.top + r.bottom) / 2) > 14) break; // left the row
        if (found.has(pe) || KDA.test(pe.textContent)) break;                        // next match already
        const v = m.nodeValue.match(NUM);
        if (v) nums.push([pe, parseFloat(v[1].replace(',', '.')), m.nodeValue]);
      }
      if (nums[0]) paint(nums[0][0], byKd(nums[0][1]), nums[0][2]);
      if (nums[1] && nums[1][1] >= 10) paint(nums[1][0], byAdr(nums[1][1]), nums[1][2]);
    }
  }

  let timer = null;
  const schedule = FXSched(scan, 300, 1000);
  new MutationObserver((list) => {
    if (!enabled || !PAGE.test(location.pathname)) return;
    // our own colouring doesn't count as a change
    if (list.every((m) => m.type === 'attributes')) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  chrome.storage.sync.get({ historyColors: true }, (s) => { enabled = !!s.historyColors; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync' || !c.historyColors) return;
    enabled = !!c.historyColors.newValue;
    if (enabled) schedule(); else clear();
  });
})();
