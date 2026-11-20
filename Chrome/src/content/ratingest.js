// FACEIT X — an estimated rating on the room's scoreboard while FACEIT is still computing its own.
// Right after a match the "Рейтинг" and Swing columns are empty placeholders for a minute or two, but
// K / D / A, ADR and K/R are already there. From those we show "≈1.17" in the rating cell; the moment
// FACEIT's own number appears in that cell, ours is removed.
// The formula: HLTV 2.0 without KAST (estimated from survival, kills and assists), pulled towards 1.0
// (0.41 + 0.66 × HLTV) — FACEIT's scale is narrower — plus a little for the winning side. Refitted on
// 49 finished matches (490 players): off by ~0.11 on average; it misses players whose value is in a few
// key rounds (FACEIT sees that through Swing). The star goes to the best of the winners, as FACEIT's MVP.
(() => {
  'use strict';
  if (window.__fxRatingEst) return;
  window.__fxRatingEst = true;

  const PAGE = /\/room\/[^/]+/i;
  const HEAD = {
    'РЕЙТИНГ': 'rt', 'RATING': 'rt', 'SWING': 'sw', // Swing only bounds the rating column on the right
    'У': 'k', 'K': 'k', 'С': 'd', 'D': 'd', 'А': 'a', 'A': 'a',
    'СУ/Р': 'adr', 'ADR': 'adr', 'У/Р': 'kpr', 'K/R': 'kpr',
    // not used, but they must be columns too: without "У/С" (K/D) between ADR and K/R its numbers fell
    // into the K/R column — rounds came out as kills ÷ K/D (10 instead of 18) and every estimate drifted
    'У/С': 'kd', 'K/D': 'kd', 'ХШ': 'hs', 'HS': 'hs', 'ХШ%': 'hsp', 'HS%': 'hsp'
  };
  const NEED = ['k', 'd', 'a', 'adr', 'kpr'];
  const DESERTER = /дезертир|deserter|покинул|abandon/i;
  // the row's own text (its <tr>, or the row element the kills cell sits in) — for the deserter label
  const rowText = (row) => (row.el.k?.closest('tr, [role="row"]') || row.el.k?.parentElement?.parentElement)?.textContent || '';
  const norm = (s) => s.replace(/\s+/g, '').toUpperCase();
  // FACEIT's rating colours, picked from its own scoreboard (the gold one's digits are a gradient)
  const TIERS = {
    gold: { bg: '#412d19', fg: '#fdc522', edge: 'rgba(254,137,9,.55)' },
    green: { bg: '#293c23', fg: '#6ade43', edge: 'rgba(106,222,67,.5)' },
    white: { bg: '#414141', fg: '#ffffff', edge: 'rgba(255,255,255,.35)' },
    red: { bg: '#411e1e', fg: '#ff2727', edge: 'rgba(255,39,39,.5)' }
  };
  const num = (v) => parseFloat(String(v).replace(',', '.'));
  // invisible direction marks (U+200E, U+200F, U+202A…U+202E, U+2066…U+2069), built from char codes
  const ch = (c) => String.fromCharCode(c);
  const MARKS = new RegExp(`[${ch(0x200e)}${ch(0x200f)}${ch(0x202a)}-${ch(0x202e)}${ch(0x2066)}-${ch(0x2069)}]`, 'g');
  const clean = (s) => String(s).replace(MARKS, '').trim();

  // won: true / false / null (unknown). Refitted 2026-10-22 on 490 players of 49 finished matches against
  // FACEIT's own rating: the winning side gets +0.047 for the same K/D/A (the rest of FACEIT's number is
  // round by round — who won the key rounds — and can't be seen in the totals: still ~0.11 off on average)
  function estimate({ k, d, a, adr }, R, won) {
    const kpr = k / R, dpr = d / R, apr = a / R;
    const kast = Math.min(0.95, (R - d + k * 0.35 + a * 0.45) / R);
    const impact = 2.13 * kpr + 0.42 * apr - 0.41;
    const hltv = 0.0073 * kast * 100 + 0.3591 * kpr - 0.5329 * dpr + 0.2372 * impact + 0.0032 * adr + 0.1587;
    const base = Math.max(0.2, 0.41 + 0.66 * hltv);
    return 0.117 + 0.893 * base + (won == null ? 0.0235 : won ? 0.047 : 0);
  }

  // the team's score, from the header above its table ("13 team_x  Среднее команды…"): the plain number
  // nearest above the table on its left. Both tables' scores tell who won — FACEIT's MVP (the star) is
  // always the best rating of the winners (49 of 49 matches checked)
  function scoresOf(tables) {
    const nums = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/^\s*\d{1,2}\s*$/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest('svg, [data-fx-rt], #faceit-x-root')) continue;
      const r = el.getBoundingClientRect();
      if (r.width) nums.push({ v: +n.nodeValue.trim(), r });
    }
    return tables.map((t) => {
      const left = Math.min(...t.cols.map((c) => c.l));
      const near = nums.filter((x) => x.r.bottom <= t.top - 20 && t.top - x.r.bottom < 110 && x.r.right < left + 40);
      near.sort((x, y) => (y.r.bottom - x.r.bottom) || (x.r.left - y.r.left));
      return near[0]?.v ?? null;
    });
  }

  // header rows: every "Рейтинг" with K, D, A, ADR, K/R on the same line to its right
  function headerRows() {
    const cand = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.length < 12 && HEAD[norm(n.nodeValue)] ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    for (let n; (n = w.nextNode());) {
      const el = n.parentElement;
      if (!el || el.closest('#faceit-x-root, [data-fx-badge], [data-fx-rt]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width) cand.push({ k: HEAD[norm(n.nodeValue)], el, r });
    }
    const mid = (r) => (r.top + r.bottom) / 2;
    const out = [];
    for (const rt of cand.filter((c) => c.k === 'rt')) {
      const line = cand.filter((c) => Math.abs(mid(c.r) - mid(rt.r)) < 10 && c.r.left >= rt.r.left).sort((x, y) => x.r.left - y.r.left);
      const heads = { rt };
      for (const c of line) if (!heads[c.k]) heads[c.k] = c; // the nearest one of each to the right
      if (!NEED.every((k) => heads[k])) continue;
      // FACEIT's scoreboard is a real table: the rating column is exactly its header cell's width
      // (the number sits left of the header text, under its icon)
      const th = rt.el.closest('th, [role="columnheader"]');
      const hs = Object.entries(heads).sort((x, y) => x[1].r.left - y[1].r.left);
      const cols = hs.map(([k, h], i) => {
        const mid = (h.r.left + h.r.right) / 2;
        if (k === 'rt' && th) { const b = th.getBoundingClientRect(); return { k, l: b.left, rt: b.right, mid }; }
        const prev = hs[i - 1]?.[1].r, next = hs[i + 1]?.[1].r;
        return { k, mid, l: prev ? (prev.right + h.r.left) / 2 : h.r.left - 12, rt: next ? (h.r.right + next.left) / 2 : h.r.right + 12 };
      });
      out.push({ top: rt.r.bottom, cols, rtCol: cols.find((c) => c.k === 'rt'), el: rt.el, th });
    }
    return out.sort((x, y) => x.top - y.top);
  }

  function scan() {
    timer = null;
    const keep = new Set();
    // a mark goes only when FACEIT's own number is in its cell (gone), or the scoreboard is gone (wipe).
    // A scan that catches the live table mid-update can't judge a row — its mark then stays as it was
    // (before, it was dropped and drawn again a scan later: the marks blinked)
    const gone = new Set();
    let wipe = false;
    try {
      if (!PAGE.test(location.pathname) || !document.body) { wipe = true; return; }
      const tables = headerRows();
      if (!tables.length) { if (++missing >= 2) wipe = true; return; }
      missing = 0;
      // who won: two tables with two different scores; otherwise unknown
      const sc = scoresOf(tables);
      const known = tables.length === 2 && sc.every((v) => v != null) && sc[0] !== sc[1];
      const wonOf = (t) => (known ? sc[tables.indexOf(t)] > sc[1 - tables.indexOf(t)] : null);
      // every number below a header row → its table (the nearest header above), column and row
      const rows = [];
      const rng = document.createRange();
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (/\d/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
      });
      for (let n; (n = w.nextNode());) {
        const el = n.parentElement;
        if (!el || el.closest('[data-fx-rt], [data-fx-badge], #faceit-x-root')) continue;
        // the box of the text itself, not of its element: in the sorted column FACEIT puts the number
        // in a wide cell with a bar, whose middle is far to the right — one player's ADR was read from
        // the next column (K/D 0.60 → "≈0.62" instead of ~0.77)
        rng.selectNodeContents(n);
        const r = rng.getBoundingClientRect();
        if (!r.height) continue;
        const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
        const t = tables.filter((x) => x.top <= r.top + 2).pop();
        if (!t) continue;
        const col = t.cols.find((c) => cx >= c.l && cx <= c.rt);
        if (!col) continue;
        let row = rows.find((x) => x.t === t && Math.abs(x.y - cy) < 12);
        if (!row) rows.push(row = { t, y: cy, top: r.top, bottom: r.bottom, v: {}, el: {}, dist: {} });
        // two numbers in one column's range: the one closest to the header's middle wins
        const dist = Math.abs(cx - col.mid);
        if (row.v[col.k] == null || dist < row.dist[col.k]) { row.v[col.k] = n.nodeValue.trim(); row.el[col.k] = el; row.dist[col.k] = dist; }
      }
      const marks = [];                 // { cell, v } — drawn after all of them are known (the best gets gold)
      for (const t of tables) {
        const rs = rows.filter((x) => x.t === t && NEED.every((k) => Number.isFinite(num(x.v[k]))));
        if (!rs.length) continue;
        // rounds played: kills ÷ kills per round, the median over the team
        const Rs = rs.map((x) => num(x.v.k) / num(x.v.kpr)).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
        const R = Math.round(Rs[Rs.length >> 1]);
        if (!(R >= 8 && R <= 80)) continue;
        for (const row of rs) {
          // FACEIT's own rating is there: ours goes. Its numbers can carry invisible direction marks, so
          // those are stripped first; and a filled Swing cell means it has finished computing the row
          if (/^\d+[.,]\d+$/.test(clean(row.v.rt || '')) || /\d/.test(clean(row.v.sw || ''))) {
            rtCell(row, t)?.querySelectorAll(':scope > [data-fx-rt]').forEach((m) => gone.add(m));
            continue;
          }
          const k = num(row.v.k), d = num(row.v.d), a = num(row.v.a), adr = num(row.v.adr), kpr = num(row.v.kpr);
          // a live table re-renders as you watch: a number caught mid-update (or a wrong cell) must not
          // become "≈323". Plausible values only, and this row's own rounds (kills ÷ K/R) must agree
          // with the team's — otherwise nothing is shown for it this time
          if (![k, d, a].every((v) => v >= 0 && v <= 150) || !(adr >= 0 && adr <= 300) || !(kpr >= 0 && kpr <= 3)) continue;
          if (k >= 5 && kpr > 0 && Math.abs(k / kpr - R) > Math.max(3, R * 0.2)) continue;
          // a deserter left mid-match: the rounds after he left count as "survived" and inflate the
          // estimate (1.15 vs FACEIT's 0.78 seen on a real match) — no estimate for him
          if (DESERTER.test(rowText(row))) continue;
          const won = wonOf(t);
          const v = estimate({ k, d, a, adr }, R, won);
          if (!(v >= 0.2 && v <= 3)) continue;
          const cell = rtCell(row, t);
          if (!cell) continue;
          marks.push({ cell, v, won });
        }
      }
      // FACEIT's colours (taken from its own scoreboard): the match's MVP — gold with a star, 1.30+ —
      // green, under 0.85 — red, the rest — white on grey. A dashed edge says "estimate". The MVP is the
      // best rating of the winning team (never a loser, however well he played), of what is shown:
      // FACEIT's own numbers already there count too. Winner unknown — the best of the match
      const theirs = rows.filter((x) => !known || wonOf(x.t))
        .map((x) => (/^\d+[.,]\d+$/.test(clean(x.v.rt || '')) ? num(clean(x.v.rt)) : NaN)).filter(Number.isFinite);
      const best = Math.max(...marks.filter((m) => !known || m.won).map((m) => m.v), ...theirs);
      for (const { cell, v, won } of marks) {
        const val = v.toFixed(2);
        const gold = (!known || won) && v >= best - 1e-9 && v >= 1.1;
        const tier = gold ? 'gold' : v >= 1.3 ? 'green' : v < 0.85 ? 'red' : 'white';
        const C = TIERS[tier];
        let mark = cell.querySelector(':scope > [data-fx-rt]:not([data-fx-going])');
        if (!mark) {
          mark = document.createElement('span');
          mark.dataset.fxRt = '';
          if (getComputedStyle(cell).position === 'static') cell.style.position = 'relative';
          cell.appendChild(mark);
          mark.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease' });
        }
        const key = `${val}|${tier}`;
        if (mark.dataset.fxKey !== key) {
          mark.dataset.fxKey = key;
          const pad = Math.max(4, parseFloat(getComputedStyle(cell).paddingLeft) || 8); // where FACEIT's number starts
          mark.style.cssText = `all:initial;position:absolute;left:${pad}px;top:50%;transform:translateY(-50%);z-index:2;display:inline-flex;align-items:center;gap:6px;` +
            'pointer-events:none;white-space:nowrap;font:700 13px/1 "JetBrains Mono",ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums';
          const num = gold
            ? `<b style="all:unset;background:linear-gradient(90deg,#fe8909,#fdc522);-webkit-background-clip:text;background-clip:text;color:transparent">≈${val}</b>`
            : `≈${val}`;
          mark.innerHTML = `<span style="all:unset;padding:4px 7px;border-radius:6px;background:${C.bg};color:${C.fg};border:1px dashed ${C.edge}">${num}</span>` +
            (gold ? '<span style="all:unset;color:#ffac00;font-size:14px">★</span>' : '');
        }
        keep.add(mark);
      }
    } finally {
      // ours goes softly when FACEIT's own number arrives
      document.querySelectorAll('[data-fx-rt]').forEach((m) => {
        // FACEIT's number already in the cell (whatever the scan made of the row): the mark must not cover it
        const own = m.parentElement && [...m.parentElement.childNodes].filter((x) => x !== m).map((x) => x.textContent).join('');
        const theirs = /\d+[.,]\d{2}/.test(clean(own || ''));
        if (keep.has(m) || m.dataset.fxGoing != null || !(wipe || gone.has(m) || theirs)) return;
        m.dataset.fxGoing = '';
        const a = m.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease', fill: 'forwards' });
        if (a) a.onfinish = () => m.remove();
        setTimeout(() => m.remove(), 260);
      });
    }
  }

  // the rating cell of a row. In a table: the row's cell under the "Рейтинг" header. Otherwise climb
  // from the kills number to the row element (it spans the rating column too), then take the biggest
  // box inside it that sits within the rating column
  function rtCell(row, t) {
    const tr = t.th && row.el.k.closest('tr, [role="row"]');
    if (tr) {
      const h = t.th.getBoundingClientRect(), mid = (h.left + h.right) / 2;
      const cells = tr.cells ? [...tr.cells] : [...tr.querySelectorAll('[role="cell"], [role="gridcell"]')];
      const cell = cells.find((c) => { const r = c.getBoundingClientRect(); return r.left <= mid && r.right >= mid; });
      if (cell) return cell;
    }
    const col = t.rtCol;
    let rowEl = row.el.k;
    while (rowEl && rowEl !== document.body) {
      const r = rowEl.getBoundingClientRect();
      if (r.left <= col.l + 2) break;
      rowEl = rowEl.parentElement;
    }
    if (!rowEl || rowEl === document.body) return null;
    let best = null, area = 0;
    for (const el of rowEl.querySelectorAll('*')) {
      if (el.closest('[data-fx-rt]')) continue;
      const r = el.getBoundingClientRect();
      // inside the rating column AND inside this row's height: FACEIT's table is split (a fixed
      // left block with the rating, a scrolling right block with K/D/A), so a whole rating column box
      // also matches by x — it must not win just because it is the biggest
      if (r.left < col.l - 4 || r.right > col.rt + 4 || r.top < row.top - 16 || r.bottom > row.bottom + 16 || !r.height) continue;
      if (r.width * r.height > area) { area = r.width * r.height; best = el; }
    }
    return best;
  }

  let timer = null, missing = 0;
  const schedule = FXSched(scan, 400, 1000);
  new MutationObserver((list) => {
    if (!PAGE.test(location.pathname)) return;
    // our own marks don't count as a change
    const ours = (x) => x.nodeType === 1 && x.dataset?.fxRt != null;
    if (list.every((m) => (m.type === 'characterData'
      ? m.target.parentElement?.dataset?.fxRt != null
      : [...m.addedNodes, ...m.removedNodes].length > 0 && [...m.addedNodes, ...m.removedNodes].every(ours)))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  addEventListener('resize', schedule);
  schedule();
})();
