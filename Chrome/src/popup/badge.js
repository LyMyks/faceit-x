// FACEIT X popup — "Мой значок": your own picture (goes to moderation) and a ready-made effect
// (applies right away), with live previews of every effect.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const FX = window.FXBadgeFx;
  const LOGO = chrome.runtime.getURL('icons/icon48.png');
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || { error: 'offline' }); }));

  let fx = 'sparks', saved = { fx: 'sparks', img: null, share: true };
  let approvedUrl = null, draft = null, pending = false;
  let newPic = null, reset = false;

  const picNow = () => newPic || (reset ? LOGO : (pending && draft?.url) || approvedUrl || LOGO);
  function paint() {
    const url = picNow();
    $('bdImg').src = url;
    document.querySelectorAll('#bdFx .m img').forEach((i) => (i.src = url));
    document.querySelectorAll('#bdFx button').forEach((b) => b.classList.toggle('on', b.dataset.fx === fx));
    describe(fx);
    const dirty = !!newPic || reset || fx !== saved.fx || $('bdShare').checked !== saved.share;
    $('bdSend').disabled = !dirty;
    $('bdSend').textContent = newPic ? 'Отправить на модерацию' : 'Применить';
  }
  function describe(id) {
    const e = FX.list.find((x) => x.id === id);
    $('bdDesc').innerHTML = e ? `<b>${e.name}</b> — ${e.desc}` : '';
  }
  function state(text, cls = '') { $('bdState').textContent = text; $('bdState').className = 'bd-state ' + cls; }
  function msg(text, err = false) { $('bdMsg').textContent = text; $('bdMsg').className = err ? 'err' : ''; }

  // effect tiles: hover plays the effect over and over, click picks it
  $('bdFx').innerHTML = FX.list.map((e) => `<button type="button" data-fx="${e.id}" title="${e.desc}"><span class="m"><img alt=""></span>${e.name}</button>`).join('');
  let loop = null;
  $('bdFx').addEventListener('mouseover', (e) => {
    const b = e.target.closest('button');
    if (!b || b.__on) return;
    b.__on = true;
    describe(b.dataset.fx);
    const m = b.querySelector('.m');
    FX.play(m, b.dataset.fx);
    clearInterval(loop);
    loop = setInterval(() => FX.play(m, b.dataset.fx), 1200);
  });
  $('bdFx').addEventListener('mouseout', (e) => {
    const b = e.target.closest('button');
    if (!b || b.contains(e.relatedTarget)) return;
    b.__on = false;
    clearInterval(loop);
    describe(fx);
  });
  // scrolling moves the tile away from under the cursor without a mouseout: stop the replay
  document.addEventListener('scroll', () => {
    clearInterval(loop);
    document.querySelectorAll('#bdFx button').forEach((b) => (b.__on = false));
  }, { capture: true, passive: true });
  $('bdFx').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    fx = b.dataset.fx;
    paint();
    FX.play($('bdMark'), fx, true);
  });
  $('bdMark').addEventListener('mouseenter', () => FX.play($('bdMark'), fx));
  $('bdMark').addEventListener('click', () => FX.play($('bdMark'), fx, true));

  // ---- picture editor: crop (drag + zoom) -> 64×64 PNG ----
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const ed = { src: null, cut: null, W: 0, H: 0, cx: 0, cy: 0, s: 0, sMin: 8, sMax: 1 };
  const stage = $('bdStage'), sg = stage.getContext('2d');

  async function openEditor(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
    const c = canvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
    const g = c.getContext('2d', { willReadFrequently: true });   // fit() reads it back on every change
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    Object.assign(ed, { src: c, cut: c, W: c.width, H: c.height });
    ed.sMax = Math.max(ed.W, ed.H);          // whole picture fits (as before)
    ed.sMin = Math.max(8, Math.min(ed.W, ed.H) / 8);
    whole();
    $('bdEd').hidden = false;
    draw(true);
  }
  function whole() { ed.cx = ed.W / 2; ed.cy = ed.H / 2; ed.s = ed.sMax; }
  function closeEditor() { $('bdEd').hidden = true; ed.src = ed.cut = null; }

  // the square you see on the stage -> PNG (step-down resize keeps small details crisp)
  function render(side) {
    let c = canvas(256, 256), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(ed.cut, ed.cx - ed.s / 2, ed.cy - ed.s / 2, ed.s, ed.s, 0, 0, 256, 256);
    while (c.width / 2 >= side) {
      const h = canvas(c.width / 2, c.width / 2), hg = h.getContext('2d');
      hg.imageSmoothingQuality = 'high';
      hg.drawImage(c, 0, 0, h.width, h.height);
      c = h;
    }
    if (c.width !== side) { const h = canvas(side, side), hg = h.getContext('2d'); hg.imageSmoothingQuality = 'high'; hg.drawImage(c, 0, 0, side, side); c = h; }
    return c;
  }
  function toPng() {
    // as sharp as the size limit allows: the badge is drawn at up to 26 px (×2 on hi-dpi screens) and
    // 40 px on its card; the server takes up to 256×256 and 60 KB
    for (const side of [128, 96, 64, 48, 32]) {
      const url = render(side).toDataURL('image/png');
      if (url.length * 0.75 < 58 * 1024) return url;
    }
    throw new Error('big');
  }

  let outT = 0;
  function draw(output) {
    if (!ed.src) return;
    sg.clearRect(0, 0, stage.width, stage.height);
    sg.imageSmoothingQuality = 'high';
    sg.drawImage(ed.cut, ed.cx - ed.s / 2, ed.cy - ed.s / 2, ed.s, ed.s, 0, 0, stage.width, stage.height);
    $('bdZoom').value = Math.log(ed.s / ed.sMax) / Math.log(ed.sMin / ed.sMax) || 0;
    if (!output) return;
    clearTimeout(outT);
    outT = setTimeout(() => {
      try { newPic = toPng(); } catch { return msg('Картинка слишком большая', true); }
      reset = false;
      msg('');
      state('Новая картинка — ещё не отправлена', 'wait');
      paint();
    }, 120);
  }
  function zoomTo(s, mx = 0.5, my = 0.5) {
    s = Math.min(ed.sMax, Math.max(ed.sMin, s));
    const px = ed.cx - ed.s / 2 + mx * ed.s, py = ed.cy - ed.s / 2 + my * ed.s;   // keep the point under the cursor
    ed.cx = px - mx * s + s / 2; ed.cy = py - my * s + s / 2; ed.s = s;
    clampView();
  }
  function clampView() { ed.cx = Math.min(ed.W, Math.max(0, ed.cx)); ed.cy = Math.min(ed.H, Math.max(0, ed.cy)); }
  function fit() {
    const d = ed.cut.getContext('2d').getImageData(0, 0, ed.W, ed.H).data;
    let x0 = ed.W, y0 = ed.H, x1 = -1, y1 = -1;
    for (let y = 0; y < ed.H; y++) for (let x = 0; x < ed.W; x++) if (d[(y * ed.W + x) * 4 + 3] > 24) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) return;
    ed.cx = (x0 + x1 + 1) / 2; ed.cy = (y0 + y1 + 1) / 2;
    ed.s = Math.min(ed.sMax * 1.5, Math.max(ed.sMin, Math.max(x1 - x0 + 1, y1 - y0 + 1) * 1.06));
  }

  $('bdZoom').addEventListener('input', () => { zoomTo(ed.sMax * Math.pow(ed.sMin / ed.sMax, +$('bdZoom').value)); draw(true); });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomTo(ed.s * (e.deltaY > 0 ? 1.12 : 1 / 1.12), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    draw(true);
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', (e) => { stage.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: 0 }; });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = stage.getBoundingClientRect(), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX; drag.y = e.clientY;
    ed.cx -= dx * ed.s / r.width; ed.cy -= dy * ed.s / r.height;
    clampView();
    draw(false);
  });
  stage.addEventListener('pointerup', () => {
    if (!drag) return;
    drag = null;
    draw(true);
  });
  document.querySelector('.bd-tools').addEventListener('click', (e) => {
    const t = e.target.closest('button')?.dataset.t;
    if (!t || !ed.src) return;
    if (t === 'fit') fit();
    else whole();
    draw(true);
  });
  $('bdEdCancel').addEventListener('click', async () => {
    closeEditor();
    clearTimeout(outT);
    newPic = null;
    msg('');
    const keep = fx;
    await show(last);
    fx = keep;
    paint();
  });

  $('bdFile').addEventListener('change', async () => {
    const f = $('bdFile').files[0];
    $('bdFile').value = '';
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) return msg('Файл больше 8 МБ', true);
    try {
      await openEditor(f);
      FX.play($('bdMark'), fx, true);
    } catch { msg('Не получилось открыть картинку', true); }
  });
  $('bdReset').addEventListener('click', () => {
    closeEditor();
    newPic = null;
    reset = !!(saved.img || pending);
    state(reset ? 'Вернётся стандартный логотип FACEIT X' : 'У вас стандартный логотип', reset ? 'wait' : '');
    paint();
  });

  $('bdSend').addEventListener('click', async () => {
    $('bdSend').disabled = true;
    msg('Отправляю…');
    const r = await send({ type: 'badge:submit', img: newPic, fx, keep: !newPic && !reset, share: $('bdShare').checked });
    if (r.error) {
      $('bdSend').disabled = false;
      if (r.error === 'noaccount') return needLogin();
      return msg(r.error === 'offline' ? 'Сервер FACEIT X недоступен, попробуйте позже' : `Ошибка: ${r.error}`, true);
    }
    if (newPic && r.pending) {
      draft = { url: newPic, h: r.pendingImg };
      await chrome.storage.local.set({ fxBadgeDraft: draft });
    }
    if (reset) { draft = null; approvedUrl = null; chrome.storage.local.remove('fxBadgeDraft'); }
    newPic = null; reset = false;
    closeEditor();
    show(r);
    msg(r.pending ? 'Отправлено ●' : 'Применено ●');
    setTimeout(() => msg(''), 2500);
  });

  let last = {};
  async function show(s) {
    last = s;
    saved = { fx: s.fx || 'sparks', img: s.img || null, share: s.share !== false };
    fx = saved.fx;
    $('bdShare').checked = saved.share;
    pending = !!s.pending;
    approvedUrl = s.img ? (await send({ type: 'badge:img', h: s.img })).url || null : null;
    if (pending && draft?.h !== s.pendingImg) draft = null;
    if (pending) state('Картинка на проверке у модератора. Пока у других — прежний значок.', 'wait');
    else if (s.rejected) state(`Картинку отклонили${s.reason ? `: ${s.reason}` : ''}. Можно загрузить другую.`, 'bad');
    else if (s.img) state('Ваша картинка одобрена — её видят все пользователи FACEIT X', 'ok');
    else state('Так значок видят другие у вашего ника. Наведите на него.');
    paint();
  }

  // no account yet: a "sign in with FACEIT" card instead of the editor
  function needLogin() { $('bdLogin').hidden = false; $('bdBody').hidden = true; }
  $('bdLoginBtn').addEventListener('click', () => window.FXLogin?.());
  $('bdShare').addEventListener('change', paint);

  let loading = false;
  async function load() {
    if (loading) return;
    loading = true;
    // the account is known locally — show the editor at once, the server status comes after
    const { account: a } = await send({ type: 'account' });
    if (!a) { loading = false; return needLogin(); }
    $('bdNick').textContent = a.nickname;
    $('bdLogin').hidden = true; $('bdBody').hidden = false;
    if (!$('bdState').dataset.ready) state('Загружаю ваш значок…');
    const s = await send({ type: 'badge:status' });
    loading = false;
    if (s.error === 'noaccount') return needLogin();
    if (s.error) return state('Сервер FACEIT X не отвечает. Картинку можно подготовить сейчас, а отправить — когда он заработает.', 'bad');
    $('bdState').dataset.ready = '1';
    if (!newPic && !reset) show(s);
  }
  window.addEventListener('fx:account', (e) => { if (e.detail && !$('bdLogin').hidden) load(); });
  window.addEventListener('fx:badge-changed', load);

  (async () => {
    ({ fxBadgeDraft: draft = null } = await chrome.storage.local.get('fxBadgeDraft'));
    paint();
    load();
  })();
})();
