// FACEIT X — ready-made effects for the badge next to a nickname. Shared by the content scripts
// (hover / click on faceit.com) and the popup (live previews when picking an effect).
// play(el, id, big): particles fly out of el on a fixed full-screen layer of el's document.
(() => {
  'use strict';
  if (window.FXBadgeFx) return;

  const LIST = [
    { id: 'sparks', name: 'Искры', desc: 'Белые искры со свечением разлетаются в стороны' },
    { id: 'glow', name: 'Сияние', desc: 'Значок вспыхивает, от него расходится световое кольцо' },
    { id: 'fire', name: 'Огонь', desc: 'Языки пламени и угольки поднимаются вверх' },
    { id: 'stars', name: 'Звёзды', desc: 'Золотые звёздочки крутятся и разлетаются' },
    { id: 'confetti', name: 'Конфетти', desc: 'Цветное конфетти взлетает и падает' },
    { id: 'electric', name: 'Разряд', desc: 'Голубые молнии бьют вокруг значка' },
    { id: 'frost', name: 'Мороз', desc: 'Снежинки и ледяное свечение' },
    { id: 'hearts', name: 'Сердца', desc: 'Сердечки всплывают вверх' },
    { id: 'kagune', name: 'Кагуне', desc: 'Из значка вырываются красные чешуйчатые щупальца гуля и прячутся обратно' },
    { id: 'headshot', name: 'Хедшот', desc: 'Прицел наводится на значок, красный хитмаркер и брызги' },
    { id: 'casings', name: 'Гильзы', desc: 'Латунные гильзы вылетают вбок и падают' },
    { id: 'smoke', name: 'Смок', desc: 'Значок окутывает облако дыма, как от смоук-гранаты' },
    { id: 'coins', name: 'Монеты', desc: 'Золотые монеты подпрыгивают и звенят вниз' },
    { id: 'sakura', name: 'Сакура', desc: 'Розовые лепестки кружатся и плавно опадают' },
    { id: 'vortex', name: 'Воронка', desc: 'Фиолетовые частицы закручиваются и втягиваются в значок' },
    { id: 'matrix', name: 'Матрица', desc: 'Зелёные символы стекают дождём вокруг значка' },
    { id: 'mchearts', name: 'Майнкрафт', desc: 'Пиксельные сердечки, как в Minecraft, всплывают вверх' },
    { id: 'none', name: 'Без эффекта', desc: 'Только лёгкое увеличение при наведении' }
  ];
  const IDS = new Set(LIST.map((e) => e.id));
  const GLOW = {
    sparks: 'rgba(255,255,255,.9)', glow: 'rgba(255,255,255,1)', fire: 'rgba(255,120,30,.95)', stars: 'rgba(255,205,60,.95)',
    confetti: 'rgba(255,255,255,.7)', electric: 'rgba(80,190,255,1)', frost: 'rgba(170,225,255,.95)', hearts: 'rgba(255,80,140,.95)',
    kagune: 'rgba(220,20,40,.95)', headshot: 'rgba(255,60,60,.95)', casings: 'rgba(230,180,80,.9)', smoke: 'rgba(200,200,205,.8)',
    coins: 'rgba(255,205,60,.95)', sakura: 'rgba(255,170,200,.95)', vortex: 'rgba(170,90,255,.95)', matrix: 'rgba(60,255,120,.9)',
    mchearts: 'rgba(230,30,30,.95)'
  };
  // the Minecraft health heart, 9×9, pixel by pixel: K black outline, R red, D the darker red rim
  // along the lower edges, W the pale shine in the left lobe
  const MC_HEART = ['..KK.KK..', '.KRRKRRK.', 'KRWRRRRRK', 'KRRRRRRRK', 'KDRRRRRDK', '.KDRRRDK.', '..KDRDK..', '...KDK...', '....K....'];
  const MC_COL = { K: '#000000', R: '#ff1313', D: '#bf1212', W: '#ffdad3' };
  const mcHeart = (px) => `<svg width="${9 * px}" height="${9 * px}" viewBox="0 0 9 9" shape-rendering="crispEdges" style="display:block">${
    MC_HEART.flatMap((row, y) => [...row].map((c, x) => (MC_COL[c] ? `<rect x="${x}" y="${y}" width="1" height="1" fill="${MC_COL[c]}"/>` : ''))).join('')}</svg>`;
  let kid = 0; // unique ids for the kagune masks/patterns
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const T = (x, y, r = 0, s = 1) => `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${r}deg) scale(${s})`;

  function layerOf(doc) {
    let l = doc.__fxBadgeLayer;
    if (!l?.isConnected) {
      l = doc.createElement('div');
      l.dataset.fxBadge = 'layer';
      l.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden';
      doc.documentElement.appendChild(l);
      doc.__fxBadgeLayer = l;
      // the effect is drawn where the badge was when it started: on any scroll it would hang in
      // mid-air, so it is simply cleared
      if (!doc.__fxBadgeScroll) {
        doc.__fxBadgeScroll = true;
        doc.addEventListener('scroll', () => { const x = doc.__fxBadgeLayer; if (x?.firstChild) x.replaceChildren(); }, { capture: true, passive: true });
      }
    }
    return l;
  }
  // one particle: absolutely placed at (x, y), animated through frames, removed afterwards
  // (also by a timer: in a background tab the animation may never run)
  function particle(l, x, y, css, frames, dur, { text = '', html = '', easing = 'cubic-bezier(.15,.7,.3,1)', delay = 0 } = {}) {
    const p = l.ownerDocument.createElement('i');
    p.style.cssText = `position:absolute;left:${x}px;top:${y}px;transform:${frames[0].transform};opacity:0;font-style:normal;${css}`;
    if (text) p.textContent = text;
    if (html) p.innerHTML = html;
    l.appendChild(p);
    const a = p.animate(frames, { duration: dur, delay, easing, fill: 'both' });
    a.onfinish = () => p.remove();
    setTimeout(() => p.remove(), dur + delay + 200);
    return p;
  }

  // one kagune tentacle as an SVG: a tapered scaly body along an S-curve, revealed from the base by
  // a mask stroke (grows out, sways, pulls back in). Origin (0,0) = the svg's centre = the badge.
  // like Kaneki's: the upper pair rises high and arches down to the sides, the lower pair sweeps
  // out sideways and droops; long and slim, nearly the same thickness up to the tip
  function tentacle(s, upper, L, W0, gap) {
    const id = 'fxk' + kid++;
    const j = () => rnd(-0.08, 0.08) * L;
    const P = upper
      ? [[s * gap * 0.3, -gap], [s * 0.1 * L + j(), -1.05 * L + j()], [s * 0.95 * L + j(), -1.05 * L + j()], [s * 1.05 * L + j(), -0.1 * L + j()]]
      : [[s * gap, gap * 0.2], [s * 0.55 * L + j(), -0.05 * L + j()], [s * 0.85 * L + j(), 0.7 * L + j()], [s * 1.15 * L + j(), 0.45 * L + j()]];
    const at = (t) => {
      const u = 1 - t;
      return [0, 1].map((k) => u * u * u * P[0][k] + 3 * u * u * t * P[1][k] + 3 * u * t * t * P[2][k] + t * t * t * P[3][k]);
    };
    const N = 28, L1 = [], R1 = [], spine = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N, p = at(t), q = at(Math.min(1, t + 0.01)), o = at(Math.max(0, t - 0.01));
      let tx = q[0] - o[0], ty = q[1] - o[1];
      const len = Math.hypot(tx, ty) || 1; tx /= len; ty /= len;
      const w = W0 * (0.85 + 0.15 * Math.sin(Math.PI * t)) * (1 - 0.75 * t * t * t) / 2; // even, a sharp-ish tip
      L1.push(`${(p[0] - ty * w).toFixed(1)},${(p[1] + tx * w).toFixed(1)}`);
      R1.unshift(`${(p[0] + ty * w).toFixed(1)},${(p[1] - tx * w).toFixed(1)}`);
      spine.push(`${p[0].toFixed(1)},${p[1].toFixed(1)}`);
    }
    const c = (P) => P.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
    const d = `M${c([P[0]])} C${c(P.slice(1))}`;
    const box = L * 1.3, sc = Math.max(2.2, W0 / 3.2);
    return `<svg width="${box * 2}" height="${box * 2}" viewBox="${-box} ${-box} ${box * 2} ${box * 2}" style="display:block;overflow:visible">
      <defs>
        <pattern id="${id}p" width="${sc * 2}" height="${sc * 1.6}" patternUnits="userSpaceOnUse">
          <path d="M0 ${sc * 1.6} Q${sc} ${-sc * 0.2} ${sc * 2} ${sc * 1.6}" fill="none" stroke="rgba(255,150,150,.45)" stroke-width=".7"/>
        </pattern>
        <linearGradient id="${id}g" x1="0" y1="0" x2="${P[3][0].toFixed(1)}" y2="${P[3][1].toFixed(1)}" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#4a0610"/><stop offset=".45" stop-color="#a3101f"/><stop offset="1" stop-color="#e0283a"/>
        </linearGradient>
        <mask id="${id}m" maskUnits="userSpaceOnUse" x="${-box}" y="${-box}" width="${box * 2}" height="${box * 2}">
          <path class="rv" d="${d}" pathLength="1" fill="none" stroke="#fff" stroke-width="${W0 * 2.4}" stroke-dasharray="1 1" stroke-dashoffset="1"/>
        </mask>
      </defs>
      <g mask="url(#${id}m)">
        <polygon points="${L1.join(' ')} ${R1.join(' ')}" fill="url(#${id}g)" stroke="#2a0207" stroke-width=".8" stroke-linejoin="round"/>
        <polygon points="${L1.join(' ')} ${R1.join(' ')}" fill="url(#${id}p)"/>
        <polyline points="${spine.join(' ')}" fill="none" stroke="rgba(255,170,170,.3)" stroke-width="${Math.max(0.6, W0 * 0.12)}" stroke-linecap="round"/>
      </g>
    </svg>`;
  }

  const FX = {
    sparks(l, x, y, n, reach) {
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n + rnd(0, 0.6), d = reach * rnd(0.55, 1.15), s = rnd(1.5, 3.7), streak = Math.random() < 0.45;
        const dx = Math.cos(a) * d, dy = Math.sin(a) * d + 6, deg = (a * 180) / Math.PI;
        particle(l, x, y, `width:${streak ? s * 3.2 : s}px;height:${s}px;border-radius:${s}px;background:#fff;box-shadow:0 0 4px 1px rgba(255,255,255,.9),0 0 10px 2px rgba(255,255,255,.35)`, [
          { transform: T(0, 0, deg), opacity: 1 },
          { transform: T(dx * 0.7, dy * 0.6, deg, 0.9), opacity: 0.9, offset: 0.55 },
          { transform: T(dx, dy, deg, 0.2), opacity: 0 }
        ], rnd(450, 850));
      }
    },
    glow(l, x, y, n, reach, size) {
      for (let k = 0; k < (n > 12 ? 2 : 1); k++) {
        particle(l, x, y, `width:${size}px;height:${size}px;border-radius:50%;border:2px solid rgba(255,255,255,.9);box-shadow:0 0 12px 3px rgba(255,255,255,.6),inset 0 0 8px rgba(255,255,255,.5)`, [
          { transform: T(0, 0, 0, 0.9), opacity: 0.95 },
          { transform: T(0, 0, 0, 1 + (reach * 2) / size), opacity: 0 }
        ], 750, { easing: 'cubic-bezier(.2,.6,.3,1)', delay: k * 220 });
      }
    },
    fire(l, x, y, n, reach, size) {
      for (let i = 0; i < n * 1.4; i++) {
        const s = rnd(3, 7), dx = rnd(-0.5, 0.5) * size, sway = rnd(-8, 8), up = reach * rnd(0.9, 1.7);
        const col = ['#fff3b0', '#ffd23f', '#ff9f1c', '#ff5a1f', '#e8361c'][Math.floor(rnd(0, 5))];
        particle(l, x + dx, y + size * 0.25, `width:${s}px;height:${s * 1.3}px;border-radius:50% 50% 50% 50% / 60% 60% 40% 40%;background:${col};box-shadow:0 0 6px 2px rgba(255,110,20,.75)`, [
          { transform: T(0, 0, 0, 1), opacity: 1 },
          { transform: T(sway, -up * 0.55, 0, 0.8), opacity: 0.9, offset: 0.5 },
          { transform: T(-sway * 0.6, -up, 0, 0.15), opacity: 0 }
        ], rnd(550, 950), { easing: 'cubic-bezier(.3,.5,.5,1)', delay: rnd(0, 180) });
      }
    },
    stars(l, x, y, n, reach) {
      for (let i = 0; i < n * 0.8; i++) {
        const a = rnd(0, Math.PI * 2), d = reach * rnd(0.6, 1.25), s = rnd(8, 14);
        particle(l, x, y, `font:${s}px/1 sans-serif;color:#ffd23f;text-shadow:0 0 6px rgba(255,200,40,.9),0 0 12px rgba(255,170,0,.5)`, [
          { transform: T(0, 0, 0, 0.3), opacity: 1 },
          { transform: T(Math.cos(a) * d * 0.75, Math.sin(a) * d * 0.75, 140, 1), opacity: 1, offset: 0.6 },
          { transform: T(Math.cos(a) * d, Math.sin(a) * d, 260, 0.4), opacity: 0 }
        ], rnd(650, 1000), { text: '★' });
      }
    },
    confetti(l, x, y, n, reach) {
      const cols = ['#FF3B30', '#ffd23f', '#34c759', '#0a84ff', '#bf5af2', '#ff9f0a', '#ffffff'];
      for (let i = 0; i < n * 1.3; i++) {
        const dx = rnd(-1, 1) * reach * 1.1, up = reach * rnd(0.7, 1.4), fall = reach * rnd(0.6, 1.2), w = rnd(3, 6);
        particle(l, x, y, `width:${w}px;height:${w * rnd(1.4, 2.2)}px;border-radius:1px;background:${cols[i % cols.length]}`, [
          { transform: T(0, 0, 0, 1), opacity: 1 },
          { transform: T(dx * 0.6, -up, rnd(180, 400), 1), opacity: 1, offset: 0.4 },
          { transform: T(dx, -up + fall + up * 0.6, rnd(500, 900), 0.9), opacity: 0 }
        ], rnd(900, 1300), { easing: 'cubic-bezier(.2,.8,.4,1)' });
      }
    },
    electric(l, x, y, n, reach, size) {
      for (let i = 0; i < Math.max(4, n * 0.55); i++) {
        const a = rnd(0, 360), len = reach * rnd(0.45, 0.8), h = 8, pts = [];
        for (let k = 0; k <= 6; k++) pts.push(`${(len * k) / 6},${h / 2 + (k && k < 6 ? rnd(-h / 2, h / 2) : 0)}`);
        const svg = `<svg width="${len}" height="${h}" style="display:block;overflow:visible"><polyline points="${pts.join(' ')}" fill="none" stroke="#bfefff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
        const r = size * 0.45, rad = (a * Math.PI) / 180;
        particle(l, x + Math.cos(rad) * r, y + Math.sin(rad) * r, `width:${len}px;height:${h}px;transform-origin:0 50%;filter:drop-shadow(0 0 3px #4cc3ff) drop-shadow(0 0 6px #0a84ff)`, [
          { transform: `translate(0,-50%) rotate(${a}deg) scaleX(.2)`, opacity: 1 },
          { transform: `translate(0,-50%) rotate(${a}deg) scaleX(1)`, opacity: 1, offset: 0.25 },
          { transform: `translate(0,-50%) rotate(${a}deg) scaleX(1)`, opacity: 0.15, offset: 0.45 },
          { transform: `translate(0,-50%) rotate(${a}deg) scaleX(1)`, opacity: 1, offset: 0.6 },
          { transform: `translate(0,-50%) rotate(${a}deg) scaleX(1.1)`, opacity: 0 }
        ], rnd(380, 560), { html: svg, easing: 'linear', delay: rnd(0, 260) });
      }
    },
    frost(l, x, y, n, reach) {
      for (let i = 0; i < n; i++) {
        const a = rnd(0, Math.PI * 2), d = reach * rnd(0.4, 1), s = rnd(7, 12);
        particle(l, x, y, `font:${s}px/1 sans-serif;color:#e6f7ff;text-shadow:0 0 6px rgba(150,220,255,.95)`, [
          { transform: T(0, 0, 0, 0.4), opacity: 1 },
          { transform: T(Math.cos(a) * d, Math.sin(a) * d * 0.6, 90, 1), opacity: 1, offset: 0.45 },
          { transform: T(Math.cos(a) * d * 1.1, Math.sin(a) * d * 0.6 + reach * 0.8, 200, 0.7), opacity: 0 }
        ], rnd(1000, 1500), { text: '❄', easing: 'cubic-bezier(.25,.6,.4,1)' });
      }
    },
    hearts(l, x, y, n, reach) {
      for (let i = 0; i < n * 0.8; i++) {
        const dx = rnd(-0.8, 0.8) * reach, up = reach * rnd(0.9, 1.6), s = rnd(9, 14);
        particle(l, x, y, `font:${s}px/1 sans-serif;color:#ff4d8d;text-shadow:0 0 6px rgba(255,60,130,.8)`, [
          { transform: T(0, 0, 0, 0.3), opacity: 1 },
          { transform: T(dx * 0.5 + rnd(-6, 6), -up * 0.5, rnd(-15, 15), 1), opacity: 1, offset: 0.5 },
          { transform: T(dx, -up, rnd(-25, 25), 0.8), opacity: 0 }
        ], rnd(900, 1300), { text: '❤', easing: 'cubic-bezier(.3,.6,.4,1)', delay: rnd(0, 200) });
      }
    },
    // Kaneki's kagune: 2–3 tentacles to each side burst out of the badge, sway, and pull back in
    kagune(l, x, y, n, reach, size) {
      const L = reach * 1.1, W0 = Math.max(2.6, size * 0.32);
      for (const s of [-1, 1]) {
        [true, false].forEach((upper, i) => {     // always 4: two to each side
          const dur = rnd(1250, 1500), delay = i * 70 + rnd(0, 60), sw = s * rnd(3, 6);
          const p = particle(l, x, y + size * 0.15, 'filter:drop-shadow(0 0 3px rgba(200,10,30,.75))', [
            { transform: T(0, 0, 0), opacity: 1 },
            { transform: T(0, 0, sw), opacity: 1, offset: 0.4 },
            { transform: T(0, 0, -sw * 0.6), opacity: 1, offset: 0.7 },
            { transform: T(0, 0, sw * 0.3), opacity: 0.9 }
          ], dur, { html: tentacle(s, upper, L * rnd(0.9, 1.05), W0, size * 0.3), easing: 'ease-in-out', delay });
          p.querySelector('.rv')?.animate([
            { strokeDashoffset: '1', easing: 'cubic-bezier(.15,.8,.3,1)' },   // bursts out
            { strokeDashoffset: '0', offset: 0.3 },
            { strokeDashoffset: '0', offset: 0.68, easing: 'cubic-bezier(.5,0,.8,.6)' }, // pulls back in
            { strokeDashoffset: '1' }
          ], { duration: dur, delay, fill: 'both' });
        });
      }
    },
    // a crosshair snaps onto the badge, a red hitmarker flashes, a few red drops fly off
    headshot(l, x, y, n, reach, size) {
      const c = size * 1.6;
      const svg = `<svg width="${c}" height="${c}" viewBox="-10 -10 20 20" style="display:block;overflow:visible" fill="none" stroke="#7CFF6B" stroke-width="1.2" stroke-linecap="round">
        <path d="M0 -9V-3.5M0 3.5V9M-9 0H-3.5M3.5 0H9"/><circle r="0.8" fill="#7CFF6B" stroke="none"/></svg>`;
      particle(l, x, y, 'filter:drop-shadow(0 0 2px rgba(0,0,0,.8))', [
        { transform: T(-reach * 0.8, -reach * 0.5, 0, 1.6), opacity: 0 },
        { transform: T(0, 0, 0, 1), opacity: 1, offset: 0.35 },
        { transform: T(0, 0, 0, 1), opacity: 1, offset: 0.75 },
        { transform: T(0, 0, 0, 1.3), opacity: 0 }
      ], 750, { html: svg, easing: 'cubic-bezier(.2,.8,.3,1)' });
      const hit = `<svg width="${c}" height="${c}" viewBox="-10 -10 20 20" style="display:block" stroke="#ff3b3b" stroke-width="1.6" stroke-linecap="round">
        <path d="M-7 -7L-3 -3M7 -7L3 -3M-7 7L-3 3M7 7L3 3"/></svg>`;
      particle(l, x, y, 'filter:drop-shadow(0 0 4px rgba(255,40,40,.9))', [
        { transform: T(0, 0, 0, 0.6), opacity: 1 },
        { transform: T(0, 0, 0, 1.15), opacity: 1, offset: 0.4 },
        { transform: T(0, 0, 0, 1.3), opacity: 0 }
      ], 420, { html: hit, delay: 260 });
      for (let i = 0; i < n * 0.6; i++) {
        const a = rnd(-Math.PI * 0.9, -Math.PI * 0.1), d = reach * rnd(0.4, 0.9), s = rnd(2, 4);
        particle(l, x, y, `width:${s}px;height:${s}px;border-radius:50%;background:#d0121e;box-shadow:0 0 3px rgba(255,30,40,.8)`, [
          { transform: T(0, 0), opacity: 1 },
          { transform: T(Math.cos(a) * d, Math.sin(a) * d, 0, 1), opacity: 1, offset: 0.5 },
          { transform: T(Math.cos(a) * d * 1.2, Math.sin(a) * d + reach * 0.6, 0, 0.6), opacity: 0 }
        ], rnd(600, 850), { delay: 280, easing: 'cubic-bezier(.2,.7,.5,1)' });
      }
    },
    // brass casings eject to the right in an arc, spinning, and drop down
    casings(l, x, y, n, reach, size) {
      for (let i = 0; i < Math.max(4, n * 0.5); i++) {
        const dx = reach * rnd(0.5, 1.2), up = reach * rnd(0.35, 0.7), fall = reach * rnd(0.6, 1), w = rnd(3, 4.5);
        particle(l, x + size * 0.3, y, `width:${w}px;height:${w * 2.6}px;border-radius:${w * 0.4}px ${w * 0.4}px 1px 1px;
          background:linear-gradient(90deg,#7a5517,#f3cf73 45%,#b98a2c);box-shadow:0 0 3px rgba(255,200,90,.6)`, [
          { transform: T(0, 0, 90), opacity: 1 },
          { transform: T(dx * 0.55, -up, rnd(360, 540), 1), opacity: 1, offset: 0.4 },
          { transform: T(dx, -up + fall + up, rnd(800, 1100), 1), opacity: 0 }
        ], rnd(800, 1100), { easing: 'cubic-bezier(.25,.6,.5,1)', delay: i * 90 });
      }
    },
    // soft grey puffs swell around the badge and fade, like a smoke grenade
    smoke(l, x, y, n, reach, size) {
      for (let i = 0; i < Math.max(6, n * 0.7); i++) {
        const a = rnd(0, Math.PI * 2), d = reach * rnd(0.2, 0.7), s = size * rnd(0.8, 1.4);
        particle(l, x, y, `width:${s}px;height:${s}px;border-radius:50%;
          background:radial-gradient(circle,rgba(215,215,222,.75),rgba(170,170,180,.35) 55%,rgba(150,150,160,0) 72%);filter:blur(2px)`, [
          { transform: T(0, 0, 0, 0.3), opacity: 0 },
          { transform: T(Math.cos(a) * d * 0.6, Math.sin(a) * d * 0.6 - 4, 0, 1.4), opacity: 0.9, offset: 0.35 },
          { transform: T(Math.cos(a) * d, Math.sin(a) * d - reach * 0.4, 0, 2.2), opacity: 0 }
        ], rnd(1300, 1800), { easing: 'cubic-bezier(.2,.6,.4,1)', delay: rnd(0, 200) });
      }
    },
    // gold coins pop up and bounce down, flipping
    coins(l, x, y, n, reach) {
      for (let i = 0; i < n * 0.7; i++) {
        const dx = rnd(-1, 1) * reach * 0.9, up = reach * rnd(0.6, 1.2), s = rnd(8, 12);
        particle(l, x, y, `width:${s}px;height:${s}px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#fff3b0,#ffd23f 45%,#c8901a);
          border:1px solid #9a6a10;box-shadow:0 0 5px rgba(255,200,40,.7)`, [
          { transform: T(0, 0, 0, 0.5), opacity: 1 },
          { transform: `${T(dx * 0.5, -up, 0, 1)} scaleX(.2)`, opacity: 1, offset: 0.4 },
          { transform: `${T(dx * 0.85, reach * 0.3, 0, 1)} scaleX(1)`, opacity: 1, offset: 0.75 },
          { transform: `${T(dx, reach * 0.1, 0, 0.9)} scaleX(.3)`, opacity: 0 }
        ], rnd(900, 1200), { easing: 'cubic-bezier(.3,.6,.5,1)', delay: rnd(0, 150) });
      }
    },
    // pink petals spin out and drift down
    sakura(l, x, y, n, reach) {
      for (let i = 0; i < n * 0.9; i++) {
        const a = rnd(0, Math.PI * 2), d = reach * rnd(0.4, 1), s = rnd(5, 8), sway = rnd(-12, 12);
        particle(l, x, y, `width:${s}px;height:${s * 1.3}px;border-radius:${s}px 0 ${s}px 0;background:linear-gradient(135deg,#ffe0ec,#ff9cc2);
          box-shadow:0 0 4px rgba(255,150,190,.6)`, [
          { transform: T(0, 0, 0, 0.4), opacity: 1 },
          { transform: T(Math.cos(a) * d, Math.sin(a) * d * 0.6, rnd(120, 240), 1), opacity: 1, offset: 0.35 },
          { transform: T(Math.cos(a) * d + sway, Math.sin(a) * d * 0.6 + reach * 0.5, rnd(300, 420), 1), opacity: 0.9, offset: 0.7 },
          { transform: T(Math.cos(a) * d - sway, Math.sin(a) * d * 0.6 + reach, rnd(480, 600), 0.8), opacity: 0 }
        ], rnd(1500, 2000), { easing: 'ease-out', delay: rnd(0, 200) });
      }
    },
    // purple motes start on a ring and spiral into the badge
    vortex(l, x, y, n, reach) {
      for (let i = 0; i < n * 1.2; i++) {
        const a0 = rnd(0, Math.PI * 2), d = reach * rnd(0.8, 1.2), s = rnd(2, 4);
        const at = (k) => { const a = a0 + k * 2.4, r = d * (1 - k); return [Math.cos(a) * r, Math.sin(a) * r]; };
        const [x0, y0] = at(0), [x1, y1] = at(0.35), [x2, y2] = at(0.7), [x3, y3] = at(0.98);
        particle(l, x, y, `width:${s}px;height:${s}px;border-radius:50%;background:#e2c6ff;box-shadow:0 0 5px 1px rgba(160,80,255,.9)`, [
          { transform: T(x0, y0, 0, 1), opacity: 0 },
          { transform: T(x1, y1, 0, 1), opacity: 1, offset: 0.35 },
          { transform: T(x2, y2, 0, 0.9), opacity: 1, offset: 0.7 },
          { transform: T(x3, y3, 0, 0.3), opacity: 0 }
        ], rnd(800, 1100), { easing: 'cubic-bezier(.5,0,.8,.6)', delay: rnd(0, 250) });
      }
    },
    // green glyphs fall in short columns around the badge
    matrix(l, x, y, n, reach) {
      const glyphs = '01アイウエオカキクケコサシスセソ';
      for (let i = 0; i < n * 0.8; i++) {
        const dx = rnd(-1, 1) * reach, y0 = -reach * rnd(0.3, 0.9), s = rnd(8, 11);
        particle(l, x + dx, y, `font:700 ${s}px/1 ui-monospace,Consolas,monospace;color:#7dff9b;text-shadow:0 0 4px rgba(40,255,110,.9)`, [
          { transform: T(0, y0), opacity: 0 },
          { transform: T(0, y0 + reach * 0.3), opacity: 1, offset: 0.2 },
          { transform: T(0, y0 + reach * 1.3), opacity: 0 }
        ], rnd(900, 1300), { text: glyphs[Math.floor(rnd(0, glyphs.length))], easing: 'linear', delay: rnd(0, 400) });
      }
    },
    // Minecraft's love particles: pixel hearts pop up around the badge one after another and float
    // straight up, no spin — like when you breed animals
    mchearts(l, x, y, n, reach, size) {
      const px = Math.max(2, Math.round(size / 7));
      for (let i = 0; i < Math.max(5, n * 0.4); i++) {
        const dx = rnd(-0.9, 0.9) * reach * 0.8, dy = rnd(-0.3, 0.3) * size, up = reach * rnd(0.7, 1.1);
        // pops in with a little bounce, floats straight up, blinks out — no fading, it's Minecraft
        particle(l, x + dx, y + dy, 'image-rendering:pixelated', [
          { transform: T(0, 0, 0, 0), opacity: 1 },
          { transform: T(0, -up * 0.1, 0, 1.25), opacity: 1, offset: 0.1 },
          { transform: T(0, -up * 0.18, 0, 1), opacity: 1, offset: 0.18 },
          { transform: T(0, -up * 0.9, 0, 1), opacity: 1, offset: 0.9 },
          { transform: T(0, -up, 0, 1), opacity: 0 }
        ], rnd(1100, 1400), { html: mcHeart(px), easing: 'linear', delay: i * 120 + rnd(0, 60) });
      }
    }
  };

  function play(el, id, big = false) {
    if (!el?.isConnected) return;
    id = IDS.has(id) ? id : 'sparks';
    const r = el.getBoundingClientRect(), size = Math.max(r.width, r.height) || 16;
    const pic = id === 'kagune' ? (el.tagName === 'IMG' ? el : el.querySelector('img')) : null;
    const pr = pic?.getBoundingClientRect(); // measured before the hover zoom below
    // no halo behind the picture (on an opaque square picture it turned into an ugly glowing plate);
    // only the "glow" effect keeps a soft one — that's the whole point of it
    el.style.filter = id === 'glow' ? `drop-shadow(0 0 4px ${GLOW.glow.replace(/[\d.]+\)$/, '.6)')})` : 'none';
    el.style.transform = `scale(${id === 'glow' ? 1.25 : 1.18})`;
    clearTimeout(el.__fxGlow);
    el.__fxGlow = setTimeout(() => { el.style.filter = 'drop-shadow(0 0 0 rgba(255,255,255,0))'; el.style.transform = ''; }, id === 'glow' ? 650 : 420);
    if (reduced || id === 'none' || !FX[id]) return;
    const k = Math.max(1, size / 18);
    // this play's particles in a group of their own, so they can leave together
    const doc = el.ownerDocument, l = doc.createElement('div');
    l.style.cssText = 'position:absolute;inset:0;transition:opacity .15s';
    layerOf(doc).appendChild(l);
    FX[id](l, r.left + r.width / 2, r.top + r.height / 2, big ? 22 : 10, (big ? 40 : 22) * k, size);
    if (pic) cover(l, pic, pr);
    watch(el, r, l);
  }

  // the effect is drawn where the badge was when it started: if the badge goes away meanwhile (the
  // player card closed, the list re-rendered) or moves, the effect would hang in empty space — it fades
  // out at once instead. The group goes when its last particle is gone
  function watch(el, r0, g) {
    const win = el.ownerDocument.defaultView;
    const tick = () => {
      if (!g.isConnected) return;
      if (!g.firstChild) { g.remove(); return; }
      const r = el.isConnected ? el.getBoundingClientRect() : null;
      // by the centre: the hover zoom grows the badge around it
      if (!r || !r.width || Math.abs(r.left + r.right - r0.left - r0.right) > 12 || Math.abs(r.top + r.bottom - r0.top - r0.bottom) > 12) {
        g.style.opacity = '0';
        setTimeout(() => g.remove(), 160);
        return;
      }
      win.requestAnimationFrame(tick);
    };
    win.requestAnimationFrame(tick);
    setTimeout(() => g.remove(), 3000); // in a background tab the frames may never come
  }

  // the effect layer sits above the page, so to keep the tentacles *behind* the badge a copy of the
  // badge picture is laid over them for as long as they are out
  function cover(l, pic, r) {
    if (!pic.src || !r?.width) return;
    const c = l.ownerDocument.createElement('img');
    c.src = pic.currentSrc || pic.src;
    c.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;padding:0;border:0;
      object-fit:${getComputedStyle(pic).objectFit || 'contain'};border-radius:${getComputedStyle(pic).borderRadius};transform:scale(1.18);transition:transform .2s`;
    l.appendChild(c);
    setTimeout(() => (c.style.transform = 'scale(1)'), 420);
    setTimeout(() => c.remove(), 1800);
  }

  window.FXBadgeFx = { list: LIST, has: (id) => IDS.has(id), play };
})();
