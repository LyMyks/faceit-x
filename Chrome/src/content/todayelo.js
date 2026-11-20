// FACEIT X — today's ELO under your avatar in FACEIT's right sidebar: "+47" = how far you are from where
// you finished yesterday. Hovering it: matches today, wins / losses, yesterday's final ELO → now.
// The numbers are your own match list (the same request FACEIT's profile makes): ELO after each match.
// The pill floats in a fixed layer over the free strip between the avatar and the next sidebar button,
// so FACEIT's own layout is never touched.
(() => {
  'use strict';
  if (window.__fxTodayElo) return;
  window.__fxTodayElo = true;

  const MONO = '"JetBrains Mono",ui-monospace,Consolas,monospace';
  const PIX = `Silkscreen,${MONO}`;
  const GOOD = '#5CE07E', BAD = '#FF5A52', FLAT = '#8a8a90';
  const nf = (n) => Math.abs(n).toLocaleString('ru-RU');
  const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };

  let enabled = true, me = null, avatarKey = '', day = null, host = null, avatar = null;

  // ---------- data ----------
  async function load() {
    if (!enabled || document.hidden) return;
    try {
      me = me || await FXApi.me();
      if (!me) return;
      if (!avatarKey) {
        // the same short cache as the ELO below: FXApi keeps an answer as long as its first caller asked
        const u = await FXApi.userById(me.id, 25).catch(() => null);
        // ".../images/f1b98650-….jpg" → "f1b98650-…": the sidebar may load it in another size or format
        avatarKey = (u?.avatar || '').split('?')[0].split('/').pop().replace(/\.\w+$/, '');
      }
      // the match list (stats) lags a few minutes behind a finished match; your profile has the new ELO at once
      // 100 matches: the day needs a few, the next-match form (FX.nextForm) its buckets of hours and days
      const [list, prof] = await Promise.all([FXApi.recent(me.id, 100, 55), FXApi.userById(me.id, 25).catch(() => null)]);
      const rows = FX.parseRecent(list);
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const today = rows.filter((r) => r.date && r.date >= start.getTime());
      const before = rows.find((r) => r.date && r.date < start.getTime() && r.elo != null);
      const last = rows.find((r) => r.elo != null)?.elo ?? null;
      const now = prof?.elo ?? last;
      // a match the list doesn't have yet: the profile's ELO already moved past the list's last one
      const pending = now != null && last != null && now !== last ? 1 : 0;
      // against yesterday's last match; a whole sample from today (or a brand new account) — sum of today's changes
      const delta = before && now != null ? now - before.elo
        : today.reduce((s, r) => s + (r.eloDelta || 0), 0) + (pending ? now - last : 0);
      day = { n: today.length + pending, wins: today.filter((r) => r.win).length + (pending && now > last ? 1 : 0), delta, from: before?.elo ?? null, now,
        form: FX.nextForm(rows) };
      draw();
    } catch { /* FACEIT busy or signed out: try again on the next round */ }
  }

  // ---------- where: your avatar at the top of the right sidebar ----------
  function findAvatar() {
    if (avatar?.isConnected) return avatar;
    const W = document.documentElement.clientWidth;
    let fallback = null;
    for (const img of document.images) {
      const r = img.getBoundingClientRect();
      if (r.left < W - 120 || r.top > 160 || r.width < 24 || r.width > 64 || Math.abs(r.width - r.height) > 4) continue;
      if (avatarKey && (img.currentSrc || img.src).includes(avatarKey)) return (avatar = img);
      if (!fallback || r.top < fallback.getBoundingClientRect().top) fallback = img;
    }
    return (avatar = fallback);
  }

  const CSS = `:host{all:initial}
    .w{position:relative}
    .p{box-sizing:border-box;display:flex;align-items:center;justify-content:center;height:16px;padding:0 6px;border-radius:99px;
      background:rgba(18,18,20,.55);-webkit-backdrop-filter:blur(8px) saturate(1.4);backdrop-filter:blur(8px) saturate(1.4);border:1px solid rgba(255,255,255,.12);font:700 10.5px/1 ${MONO};font-variant-numeric:tabular-nums;letter-spacing:-.2px;
      white-space:nowrap;cursor:default;animation:in .3s cubic-bezier(.2,.8,.2,1);transition:border-color .15s}
    .p:hover{border-color:rgba(255,255,255,.3)}
    .t{position:absolute;top:-6px;right:calc(100% + 10px);width:236px;box-sizing:border-box;padding:12px 14px;border-radius:14px;
      background:rgba(16,16,19,.72);-webkit-backdrop-filter:blur(20px) saturate(1.5);backdrop-filter:blur(20px) saturate(1.5);border:1px solid rgba(255,255,255,.12);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 14px 36px rgba(0,0,0,.55);color:#fff;font:500 11.5px/1.45 ${MONO};
      opacity:0;transform:translateX(6px);pointer-events:none;transition:opacity .16s ease,transform .2s cubic-bezier(.2,.8,.2,1)}
    .w:hover .t{opacity:1;transform:none}
    .t i{display:block;font:400 7.5px/1 ${PIX};font-style:normal;letter-spacing:1px;color:#777;margin-bottom:7px}
    .t b{display:block;font:800 20px/1 ${MONO};margin-bottom:8px}
    .t span{display:block;color:#cfcfd4}
    .t em{font-style:normal;color:#777}
    .t hr{border:0;border-top:1px dashed rgba(255,255,255,.1);margin:11px 0 10px}
    .t .f{display:flex;align-items:baseline;gap:8px;margin-bottom:8px}
    .t .f b{margin:0;font-size:24px}
    .t .f em{font:400 8px/1 ${PIX};letter-spacing:1px;text-transform:uppercase;color:#9a9aa0}
    .t .c{display:grid;grid-template-columns:1fr 1fr;gap:4px}
    .t .c u{text-decoration:none;display:flex;justify-content:space-between;align-items:center;padding:5px 7px;border-radius:7px;
      background:rgba(255,255,255,.05);font:400 7.5px/1 ${PIX};letter-spacing:.8px;color:#8a8a90;cursor:help}
    .t .c s{text-decoration:none;font:700 11px/1 ${MONO};letter-spacing:0}
    .t small{display:block;margin-top:8px;font-size:9.5px;line-height:1.4;color:#6f6f75}
    @keyframes in{from{opacity:0;transform:translateY(-3px)}}
    @media (prefers-reduced-motion:reduce){.p,.t{animation:none;transition:none}}`;

  // the next match: how you usually play at this hour, on this day, this far into the sitting, after this break
  const FORM_LABEL = { hour: 'ЧАС', day: 'ДЕНЬ', session: 'СЕССИЯ', rest: 'ОТДЫХ' };
  const FORM_TIP = {
    hour: 'Как вы играете в это время суток (±1 час)',
    day: 'Как вы играете в этот день недели',
    session: 'Как вы играете на таком по счёту матче подряд',
    rest: 'Как вы играете после такого перерыва'
  };
  function formHtml(f) {
    if (!f) return '';
    const color = f.verdict === 'up' ? GOOD : f.verdict === 'down' ? BAD : '#fff';
    const word = f.verdict === 'up' ? 'лучше обычного' : f.verdict === 'down' ? 'хуже обычного' : 'как обычно';
    const chips = f.parts.map((p) => {
      const v = p.pct, c = v == null || Math.abs(v) < 1 ? FLAT : v > 0 ? GOOD : BAD;
      const txt = v == null ? '—' : `${v > 0 ? '↑' : v < 0 ? '↓' : ''}${Math.abs(Math.round(v))}%`;
      return `<u title="${FORM_TIP[p.key]} · ${p.n} ${plural(p.n, 'матч', 'матча', 'матчей')}">${FORM_LABEL[p.key]} <s style="color:${c}">${txt}</s></u>`;
    }).join('');
    return `<hr><i>ФОРМА НА СЛЕДУЮЩИЙ МАТЧ</i><div class="f"><b style="color:${color}">${f.score}</b><em>${word}</em></div>` +
      `<div class="c">${chips}</div><small>По вашим ${f.n} последним матчам: как вы играете в похожих условиях против своей обычной игры.</small>`;
  }

  function draw() {
    if (!enabled || !day) return remove();
    const a = findAvatar();
    if (!a) return remove();
    const d = day.delta, color = !day.n || !d ? FLAT : d > 0 ? GOOD : BAD;
    const text = !day.n ? '±0' : `${d > 0 ? '+' : d < 0 ? '−' : '±'}${nf(d)}`;
    const losses = day.n - day.wins;
    const tip = `<i>ELO ЗА СЕГОДНЯ</i><b style="color:${color}">${text}</b>` + (day.n
      ? `<span>${day.n} ${plural(day.n, 'матч', 'матча', 'матчей')} · <em>${day.wins}W ${losses}L</em></span>` +
        (day.from != null && day.now != null ? `<span>вчера закончили на ${nf(day.from)} <em>→</em> сейчас ${nf(day.now)}</span>` : '')
      : '<span>Сегодня матчей ещё не было</span>') + formHtml(day.form);
    const html = `<style>${CSS}</style><div class="w"><div class="p" style="color:${color}">${text}</div><div class="t">${tip}</div></div>`;
    if (!host?.isConnected) {
      host = document.createElement('div');
      host.dataset.fxToday = '';
      host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }
    if (host.__html !== html) { host.shadowRoot.innerHTML = L(html); host.__html = html; }
    place();
  }

  // under the avatar, centred on it; hidden when the sidebar isn't there or something covers it
  function place() {
    if (!host?.isConnected) return;
    const a = findAvatar();
    const r = a?.getBoundingClientRect();
    let shown = !!r && r.width > 0 && !document.fullscreenElement;
    if (shown) {
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      shown = !!top && (top === a || top.contains(a) || a.parentElement?.contains(top) || !!top.closest?.('button')?.contains(a));
    }
    const css = shown
      ? `all:initial;position:fixed;z-index:2147482990;left:${Math.round(r.left + r.width / 2)}px;top:${Math.round(r.bottom + 4)}px;transform:translateX(-50%);display:block;`
      : 'all:initial;position:fixed;display:none;';
    if (host.__css !== css) { host.style.cssText = css; host.__css = css; } // the browser rewrites cssText, so keep our own copy
  }
  function remove() { host?.remove(); host = null; }

  // fresh numbers every 30 s (your profile's ELO changes right after a match), on coming back
  // to the tab, and the position every second (the sidebar may re-render or the window be resized;
  // on a fresh page load it isn't there yet when the numbers arrive — the pill comes the moment it is)
  setInterval(load, 30e3);
  setInterval(() => {
    if (document.hidden) return;
    if (!avatar?.isConnected) avatar = null;
    if (host) place(); else if (enabled && day) draw();
  }, 1000);
  addEventListener('resize', () => { avatar = null; place(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });

  chrome.storage.sync.get({ todayElo: true }, (s) => { enabled = !!s.todayElo; load(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync' || !c.todayElo) return;
    enabled = !!c.todayElo.newValue;
    if (enabled) load(); else remove();
  });
})();
