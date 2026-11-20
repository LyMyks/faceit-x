// FACEIT X — is it getting better? On a profile's "Недавние результаты" tiles (У/С/А, K/D, K/R, HS%, ADR,
// win rate) a small mark next to each number: the last N matches FACEIT shows there ("Последние матчи (30)")
// against the N before them. ▲ / ▼ only when the change is bigger than luck alone would give (a z-score of
// the per-match numbers over 1; over 2 — bright); a smaller move — a grey arrow, almost none — a grey "≈". Hover: both numbers and the verdict.
// The mark floats in the tile (absolute, next to the number), so FACEIT's own layout isn't touched.
(() => {
  'use strict';
  if (window.__fxStatTrend) return;
  window.__fxStatTrend = true;

  const { MONO, PIX, esc } = FXUI;
  const GOOD = '#5CE07E', BAD = '#FF5A52', FLAT = '#8a8a90';
  // the overview opens as /players/<nick> as well as /players/<nick>/cs2
  const PAGE = /\/players\/([^/?#]+)(?:\/cs2)?\/?$/i;
  const LABELS = {
    'У/С/А': 'kda', 'K/D/A': 'kda', 'У/С': 'kd', 'K/D': 'kd', 'У/Р': 'kr', 'K/R': 'kr',
    'ХШ%': 'hs', 'HS%': 'hs', 'СУ/Р': 'adr', 'ADR': 'adr', 'ПРОЦЕНТ ПОБЕД': 'wr', 'WIN RATE': 'wr'
  };
  const HEAD = /^(Недавние результаты|Recent results)$/i;
  const key = (s) => s.replace(/\s+/g, ' ').trim().toUpperCase();

  let enabled = true, data = null;        // data: { nick, rows } of the profile on screen
  const hosts = new Set();

  // ---------- the numbers ----------
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const vari = (a) => { const m = mean(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1); };
  const fin = (a) => a.filter((x) => x != null && Number.isFinite(x));
  // per metric: the per-match values (for the luck check) and the number to show (as FACEIT counts it)
  const METRIC = {
    kda: { per: (r) => (r.kills != null && r.deaths != null ? r.kills - r.deaths : null),
      show: (rs) => `${Math.round(mean(fin(rs.map((r) => r.kills))))} / ${Math.round(mean(fin(rs.map((r) => r.deaths))))} / ${Math.round(mean(fin(rs.map((r) => r.assists ?? 0))))}`,
      d: (x) => `${sg(x)}${Math.abs(x).toFixed(1)}`, what: 'разнице убийств и смертей за матч' },
    kd: { per: (r) => r.kd, show: (rs) => ratio(rs, 'kills', 'deaths').toFixed(2), d: (x) => `${sg(x)}${Math.abs(x).toFixed(2)}` },
    kr: { per: (r) => r.kr, show: (rs) => mean(fin(rs.map((r) => r.kr))).toFixed(2), d: (x) => `${sg(x)}${Math.abs(x).toFixed(2)}` },
    hs: { per: (r) => r.hs, show: (rs) => `${Math.round(mean(fin(rs.map((r) => r.hs))))}%`, d: (x) => `${sg(x)}${Math.abs(Math.round(x))}%` },
    adr: { per: (r) => r.adr, show: (rs) => mean(fin(rs.map((r) => r.adr))).toFixed(1), d: (x) => `${sg(x)}${Math.abs(x).toFixed(1)}` },
    wr: { per: (r) => (r.win ? 100 : 0), show: (rs) => `${Math.round(mean(rs.map((r) => (r.win ? 100 : 0))))}%`, d: (x) => `${sg(x)}${Math.abs(Math.round(x))}%` }
  };
  const sg = (x) => (x > 0 ? '+' : x < 0 ? '−' : '±');
  function ratio(rs, a, b) { const x = fin(rs.map((r) => r[a])).reduce((s, v) => s + v, 0), y = fin(rs.map((r) => r[b])).reduce((s, v) => s + v, 0); return y ? x / y : x; }

  function compare(k, cur, prev) {
    const M = METRIC[k];
    const a = fin(cur.map(M.per)), b = fin(prev.map(M.per));
    if (a.length < 8 || b.length < 8) return null;
    const diff = mean(a) - mean(b);
    const se = Math.sqrt(vari(a) / a.length + vari(b) / b.length);
    const z = se > 0 ? diff / se : 0;
    // К/С/А: more kills can come with even more deaths — both changes, so a bigger first number isn't read as growth
    const avgOf = (rs, f) => mean(fin(rs.map((r) => r[f])));
    const parts = k === 'kda' ? `убийства ${sg(avgOf(cur, 'kills') - avgOf(prev, 'kills'))}${Math.abs(avgOf(cur, 'kills') - avgOf(prev, 'kills')).toFixed(1)}, смерти ${sg(avgOf(cur, 'deaths') - avgOf(prev, 'deaths'))}${Math.abs(avgOf(cur, 'deaths') - avgOf(prev, 'deaths')).toFixed(1)}` : '';
    return { diff, z, parts, now: M.show(cur), was: M.show(prev), n: cur.length, m: prev.length };
  }

  async function load(nick) {
    try {
      const u = await FXApi.userByNick(nick);
      const rows = FX.parseRecent(await FXApi.recent(u.player_id, 100, 300));
      if (PAGE.exec(location.pathname)?.[1]?.toLowerCase() !== nick.toLowerCase()) return;
      data = { nick, rows };
      schedule();
    } catch { data = { nick, rows: [] }; }
  }

  // ---------- the tiles ----------
  // the "Недавние результаты" block: the smallest box around its heading that holds the stat labels
  function tiles() {
    const head = [...document.querySelectorAll('h1,h2,h3,h4,span,div,p')].find((e) => !e.childElementCount && HEAD.test(e.textContent.trim()));
    if (!head) return null;
    let box = head.parentElement;
    const labelsIn = (b) => [...b.querySelectorAll('span,div,p')].filter((e) => !e.childElementCount && LABELS[key(e.textContent)]);
    for (let i = 0; box && i < 8; i++, box = box.parentElement) {
      const ls = labelsIn(box);
      if (ls.length >= 4) {
        // the sample FACEIT shows: "Последние матчи (30)"
        const n = +(box.textContent.match(/\((\d{1,3})\)/)?.[1] || 30);
        // a tile = the label and its value right above it in the same small box
        const out = ls.map((l) => ({ k: LABELS[key(l.textContent)], label: l, value: l.previousElementSibling })).filter((t) => t.value && /\d/.test(t.value.textContent));
        return { n, tiles: out };
      }
    }
    return null;
  }

  const CSS = `:host{all:initial}
    .w{position:relative;display:inline-block}
    .m{display:inline-flex;align-items:center;gap:3px;height:17px;padding:0 6px;border-radius:99px;box-sizing:border-box;cursor:default;
      font:700 10.5px/1 ${MONO};font-variant-numeric:tabular-nums;white-space:nowrap;border:1px solid currentColor;
      background:rgba(18,18,20,.5);animation:in .3s cubic-bezier(.2,.8,.2,1)}
    .m.soft{border-color:transparent;background:rgba(255,255,255,.05)}
    /* the tip is fixed to the viewport (FXUI.place): FACEIT's block clips anything that sticks out of it,
       and a mark near the right edge needs its tip moved left */
    .t{display:none;position:fixed;z-index:3;width:230px;box-sizing:border-box;padding:11px 13px;border-radius:12px;
      background:rgba(16,16,19,.86);-webkit-backdrop-filter:blur(18px) saturate(1.5);backdrop-filter:blur(18px) saturate(1.5);
      border:1px solid rgba(255,255,255,.12);box-shadow:0 14px 36px rgba(0,0,0,.55);color:#e8e8ea;font:500 11px/1.45 ${MONO};
      pointer-events:none;animation:in .15s ease}
    .t i{display:block;font:400 7.5px/1 ${PIX};font-style:normal;letter-spacing:1px;color:#777;margin-bottom:8px}
    .t .r{display:flex;justify-content:space-between;gap:10px}
    .t .r b{color:#fff}
    .t .v{margin-top:7px;padding-top:7px;border-top:1px solid rgba(255,255,255,.08)}
    @keyframes in{from{opacity:0;transform:translateY(2px)}}
    @media (prefers-reduced-motion:reduce){.m,.t{animation:none;transition:none}}`;

  function mark(c, k) {
    // |z| under 0.5 — "≈"; 0.5…1 — the direction in grey (it moved, but luck does that much); 1…2 — coloured,
    // soft; over 2 — coloured, bright
    const up = c.diff > 0, az = Math.abs(c.z), strong = az >= 2, shown = az >= 1, hint = az >= 0.5;
    const color = !shown ? FLAT : up ? GOOD : BAD;
    const text = !hint ? '≈' : `${up ? '▲' : '▼'} ${METRIC[k].d(c.diff)}`;
    const verdict = !hint ? 'без заметной разницы — в пределах везения'
      : !shown ? `чуть ${up ? 'выше' : 'ниже'}, но такая разница бывает и от везения`
      : `${strong ? 'заметно' : 'немного'} ${up ? 'лучше' : 'хуже'}${strong ? '' : ' — может быть и везение'}`;
    const what = METRIC[k].what ? `<div class="v" style="border:0;padding:0;margin-top:5px;color:#888">${c.parts ? `${esc(c.parts)} за матч. ` : ''}Стрелка — по ${METRIC[k].what}</div>` : '';
    return `<style>${CSS}</style><div class="w"><span class="m ${shown && !strong ? 'soft' : ''}" data-pop="tip" tabindex="0" style="color:${color};opacity:${shown && !strong ? 0.85 : 1}">${text}</span>`
      + `<div class="t" id="tip"><i>ПОСЛЕДНИЕ ${c.n} ПРОТИВ ПРЕДЫДУЩИХ ${c.m}</i>`
      + `<div class="r"><span>последние ${c.n}</span><b>${esc(c.now)}</b></div><div class="r"><span>до этого ${c.m}</span><b>${esc(c.was)}</b></div>`
      + `<div class="v" style="color:${color}">${esc(verdict)}</div>${what}</div></div>`;
  }

  function scan() {
    const nick = PAGE.exec(location.pathname)?.[1];
    if (!enabled || !nick) return clear();
    if (!data || data.nick.toLowerCase() !== nick.toLowerCase()) {
      clear();
      if (!load.busy) { load.busy = true; load(decodeURIComponent(nick)).finally(() => { load.busy = false; }); }
      return;
    }
    const found = tiles();
    if (!found || !data.rows.length) return clear();
    const { n } = found, cur = data.rows.slice(0, n), prev = data.rows.slice(n, n * 2);
    const keep = new Set();
    for (const t of found.tiles) {
      const c = compare(t.k, cur, prev);
      if (!c) continue;
      c.now = t.value.textContent.trim(); // "последние" exactly as the tile says it (FACEIT rounds its own way)
      const box = t.value.parentElement;
      let host = box.querySelector(':scope > [data-fx-trend]');
      if (!host) {
        host = document.createElement('span');
        host.dataset.fxTrend = '';
        FXUI.wire(host.attachShadow({ mode: 'open' }));
        // its tip opens over the next tiles: above their marks while hovered
        host.addEventListener('mouseenter', () => { host.style.zIndex = '30'; });
        host.addEventListener('mouseleave', () => { host.style.zIndex = '2'; });
        if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
        box.appendChild(host);
      }
      const html = mark(c, t.k);
      if (host.__html !== html) { host.shadowRoot.innerHTML = typeof L === 'function' ? L(html) : html; host.__html = html; }
      // next to the number, on its line: measured by the text itself — the value's element is stretched
      // to the tile's width (a flex column), its own width would put the mark at the far edge
      const rng = document.createRange();
      rng.selectNodeContents(t.value);
      const tr = rng.getBoundingClientRect(), br = box.getBoundingClientRect();
      const css = !tr.width ? 'all:initial;display:none' // not laid out yet: the next scan places it
        : `all:initial;position:absolute;z-index:2;left:${Math.round(tr.right - br.left - box.clientLeft + 8)}px;top:${Math.round(tr.top - br.top - box.clientTop + (tr.height - 17) / 2)}px;display:block`;
      if (host.__css !== css) { host.style.cssText = css; host.__css = css; }
      keep.add(host);
      hosts.add(host);
    }
    for (const h of hosts) if (!keep.has(h)) { h.remove(); hosts.delete(h); }
  }
  function clear() { for (const h of hosts) h.remove(); hosts.clear(); }

  const schedule = FXSched(scan, 300, 1000);
  new MutationObserver((list) => {
    // our own marks don't count as a change
    if (list.every((m) => [...m.addedNodes, ...m.removedNodes].every((x) => x.nodeType === 1 && x.dataset?.fxTrend != null))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  addEventListener('resize', schedule);

  chrome.storage.sync.get({ statTrend: true }, (s) => { enabled = !!s.statTrend; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync' || !c.statTrend) return;
    enabled = !!c.statTrend.newValue;
    if (enabled) schedule(); else clear();
  });
})();
