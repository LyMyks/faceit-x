// FACEIT X popup — the "Обои" tab: your own wallpaper for faceit.com (a picture, GIF or video, kept in the
// extension's IndexedDB — lib/wpdb.js; shown by content/wallpaper.js), how it looks, and the wallpapers other
// players shared (a moderator checks each one before it shows up here).
// storage.local: fxWallpaper — what is on now { on, key, kind, w, h, bytes, name, ver, from, h? };
// fxWpMine — your own upload; fxWpThumb — a small preview of what is on; fxWpOpts — the sliders.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || { error: 'offline' }); }));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
  const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0).replace('.', ',')} МБ`);
  const KIND = { image: 'Картинка', gif: 'GIF', video: 'Видео', scene: 'Живые' };
  const DEF = { glass: 0.4, dim: 0.45, blur: 0, speed: 1, quality: 'auto', fps: 60, view: 'side' };
  const LOCAL_MAX = 50 * 1048576;          // your own file
  const SHARE_MAX = 8 * 1048576;           // a file for the catalog (the server keeps them)
  const errText = (e) => (e === 'noaccount' ? 'Сначала войдите через FACEIT (кнопка вверху)' : e === 'offline' ? 'Сервер FACEIT X недоступен' : String(e || 'Ошибка'));

  let meta = null, mine = null, thumb = '', opts = { ...DEF };

  // ---------- the "Обои" tab opened: the catalog is asked for only then, the live tiles start then ----------
  function opened() {
    if (!loadedOnce) { loadedOnce = true; load(); status(); }
    playScenes();
  }

  // ---------- my wallpaper ----------
  const pct = (v) => `${Math.round(v * 100)}%`;
  function showOpts() {
    $('wpGlass').value = Math.round(opts.glass * 100); $('wpGlassV').textContent = pct(opts.glass);
    $('wpDim').value = Math.round(opts.dim * 100); $('wpDimV').textContent = pct(opts.dim);
    $('wpBlur').value = opts.blur; $('wpBlurV').textContent = `${opts.blur} px`;
    $('wpSpeed').value = Math.round(opts.speed * 100); $('wpSpeedV').textContent = pct(opts.speed);
    document.querySelectorAll('#wpQual button').forEach((b) => b.classList.toggle('on', b.dataset.v === opts.quality));
    document.querySelectorAll('#wpView button').forEach((b) => b.classList.toggle('on', b.dataset.v === opts.view));
    live.forEach((r) => r.setView(opts.view)); // the tiles show the chosen view too
    document.querySelectorAll('#wpFps button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === Number(opts.fps)));
    // the preview follows the sliders
    $('wpShade').style.opacity = String(opts.dim);
    $('wpCard').style.background = `rgba(18,18,18,${(1 - opts.glass * 0.85).toFixed(2)})`;
    $('wpPrevImg').style.filter = opts.blur ? `blur(${Math.max(1, opts.blur / 3)}px)` : '';
    $('wpPrevImg').style.transform = opts.blur ? 'scale(1.06)' : '';
  }
  function showMine() {
    const has = !!meta?.key;
    $('wpPrevImg').src = has ? thumb || '' : '';
    $('wpNone').hidden = has;
    $('wpCard').hidden = $('wpShade').hidden = !has;
    $('wpTag').hidden = !has || meta.kind === 'image';
    $('wpTag').textContent = has ? KIND[meta.kind] || '' : '';
    $('wpName').textContent = has ? meta.name || (meta.from === 'cat' ? 'Из каталога' : 'Мои обои') : '—';
    $('wpMeta').textContent = !has ? '' : meta.kind === 'scene' ? 'Живые обои · рисуются в реальном времени' : `${KIND[meta.kind] || ''} · ${meta.w}×${meta.h} · ${mb(meta.bytes || 0)}`;
    $('wpOn').checked = !!meta?.on;
    $('wpOn').disabled = !has;
    $('wpRemove').disabled = !has;
    $('wpSl').classList.toggle('off', !has || !meta.on);
    $('wpSpeedRow').hidden = meta?.kind !== 'video' && meta?.kind !== 'scene';
    $('wpViewRow').hidden = $('wpQualRow').hidden = $('wpFpsRow').hidden = meta?.kind !== 'scene';
    $('wpSpeedL').textContent = meta?.kind === 'scene' ? 'Скорость анимации' : 'Скорость видео';
    scenes();
    // only your own upload can go to the catalog
    $('wpShare').hidden = !(has && meta.from === 'mine');
    // the popup's own glass sits on a frame of the wallpaper that is on
    const bg = has && meta.on && thumb;
    document.body.classList.toggle('has-wp', !!bg);
    if (bg) document.body.style.setProperty('--wp', `url("${thumb}")`);
    showOpts();
  }

  let saveT = 0;
  const saveOpts = () => { clearTimeout(saveT); saveT = setTimeout(() => chrome.storage.local.set({ fxWpOpts: { ...opts } }), 80); };
  for (const [id, key, k] of [['wpGlass', 'glass', 100], ['wpDim', 'dim', 100], ['wpBlur', 'blur', 1], ['wpSpeed', 'speed', 100]]) {
    $(id).addEventListener('input', (e) => { opts[key] = Number(e.target.value) / k; showOpts(); saveOpts(); });
  }
  // live wallpapers: how sharp (pixels per frame) and how smooth (frames per second)
  for (const [id, key, conv] of [['wpView', 'view', String], ['wpQual', 'quality', String], ['wpFps', 'fps', Number]]) {
    $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; opts[key] = conv(b.dataset.v); showOpts(); saveOpts(); });
  }
  $('wpOn').addEventListener('change', () => {
    if (!meta) return;
    meta = { ...meta, on: $('wpOn').checked };
    chrome.storage.local.set({ fxWallpaper: meta });
    showMine();
  });
  $('wpRemove').addEventListener('click', async () => {
    if (!meta) return;
    const key = meta.key;
    meta = null; thumb = '';
    await chrome.storage.local.remove(['fxWallpaper', 'fxWpThumb', ...(key === 'mine' ? ['fxWpMine'] : [])]);
    if (key === 'mine') mine = null;
    FXWpDb.del(key).catch(() => {});
    say('Обои убраны ●', 'ok');
    showMine();
    render();
  });

  // ---------- live wallpapers (lib/blackhole.js): drawn on the page, no file ----------
  // the tiles play live while the tab is open; their WebGL starts only once the tab is shown
  const live = new Map(); // scene -> renderer
  function scenes() {
    const box = $('wpScenes');
    if (!box || !window.FXScene) return;
    if (!box.children.length) {
      box.innerHTML = Object.entries(FXScene.SCENES).map(([k, s]) => `
        <button type="button" class="wp-cardx" data-scene="${k}">
          <span class="t"><canvas width="192" height="108"></canvas></span>
          <span class="a"><b>${esc(s.name)}</b><small></small></span>
        </button>`).join('');
    }
    box.querySelectorAll('[data-scene]').forEach((b) => {
      const on = meta?.kind === 'scene' && meta.scene === b.dataset.scene;
      b.classList.toggle('on', on);
      b.querySelector('small').textContent = on ? 'у вас' : '';
    });
  }
  function playScenes() {
    if (live.size || !window.FXScene) return;
    scenes();
    $('wpScenes').querySelectorAll('[data-scene]').forEach((b) => {
      const r = FXScene.start(b.querySelector('canvas'), { scene: b.dataset.scene, budget: 192 * 108 * 2, fps: 30, view: opts.view });
      if (r) live.set(b.dataset.scene, r);
    });
  }
  $('wpScenes')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-scene]');
    if (!b) return;
    const k = b.dataset.scene, s = FXScene.SCENES[k];
    const prev = meta?.key;
    meta = { on: true, key: `scene:${k}`, kind: 'scene', scene: k, w: 0, h: 0, bytes: 0, name: s.name, ver: Date.now(), from: 'scene' };
    thumb = live.get(k)?.snapshot() || '';
    await chrome.storage.local.set({ fxWallpaper: meta, fxWpThumb: thumb });
    // a file from the catalog isn't needed any more (your own upload stays for later)
    if (prev && prev !== 'mine' && !prev.startsWith('scene:')) FXWpDb.del(prev).catch(() => {});
    say('Готово ● Живые обои уже на faceit.com', 'ok');
    showMine();
    render();
  });

  function say(text, tone = '') { $('wpMsg').textContent = text; $('wpMsg').className = `wp-msg ${tone}`; }

  // a frame of the picture / video, cut to 16:9 — the preview here and in the catalog
  function thumbOf(src, w, h) {
    const W = 384, H = 216, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const s = Math.max(W / w, H / h), dw = w * s, dh = h * s;
    c.getContext('2d').drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
    return c.toDataURL('image/jpeg', 0.8);
  }
  function videoInfo(blob) {
    return new Promise((ok, fail) => {
      const v = document.createElement('video'), url = URL.createObjectURL(blob);
      const done = (fn) => (x) => { URL.revokeObjectURL(url); fn(x); };
      v.muted = true; v.preload = 'auto'; v.playsInline = true;
      v.onerror = done(() => fail('Видео не открывается — нужен MP4 (H.264) или WebM'));
      v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); };
      v.onseeked = done(() => ok({ w: v.videoWidth, h: v.videoHeight, dur: v.duration, thumb: thumbOf(v, v.videoWidth, v.videoHeight) }));
      v.src = url;
    });
  }
  // a big picture is made smaller (the frame shows it full screen, more than 4K is only weight)
  async function shrink(bmp, side, quality, type = 'image/jpeg') {
    const s = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { blob: await new Promise((r) => c.toBlob(r, type, quality)), w: c.width, h: c.height };
  }

  $('wpFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const kind = /^video\//.test(file.type) ? 'video' : file.type === 'image/gif' ? 'gif' : /^image\//.test(file.type) ? 'image' : '';
    if (!kind) return say('Нужна картинка (PNG, JPG, WebP), GIF или видео (MP4, WebM)', 'err');
    if (file.size > LOCAL_MAX) return say(`Файл ${mb(file.size)} — больше 50 МБ`, 'err');
    say('Готовлю…', 'wait');
    try {
      let blob = file, w, h, th, dur = 0;
      if (kind === 'video') ({ w, h, thumb: th, dur } = await videoInfo(file));
      else {
        const bmp = await createImageBitmap(file);
        w = bmp.width; h = bmp.height;
        if (kind === 'image' && (Math.max(w, h) > 3840 || file.size > 12 * 1048576)) ({ blob, w, h } = await shrink(bmp, 3840, 0.9));
        th = thumbOf(bmp, bmp.width, bmp.height);
      }
      if (w < 320 || h < 180) return say('Слишком маленькая картинка — нужна хотя бы 320×180', 'err');
      await FXWpDb.put('mine', blob);
      const ver = Date.now();
      mine = { kind, w, h, bytes: blob.size, dur: Math.round(dur || 0), name: file.name.replace(/\.[^.]+$/, '').slice(0, 60), ver, thumb: th };
      meta = { on: true, key: 'mine', kind, w, h, bytes: blob.size, name: mine.name, ver, from: 'mine' };
      thumb = th;
      await chrome.storage.local.set({ fxWpMine: mine, fxWallpaper: meta, fxWpThumb: th });
      say('Готово ● Обои уже на faceit.com', 'ok');
      showMine();
      render();
    } catch (err) {
      say(typeof err === 'string' ? err : 'Не получилось открыть файл', 'err');
    }
  });

  // ---------- my wallpaper → the catalog ----------
  // a picture goes as JPEG up to 2560 px; a GIF or a video as it is, up to 8 MB
  $('wpShare').addEventListener('click', async () => {
    if (meta?.from !== 'mine' || !mine) return;
    const b = $('wpShare');
    b.disabled = true;
    say('Готовлю файл…', 'wait');
    try {
      const src = await FXWpDb.get('mine');
      if (!src) throw 'Файл обоев не найден — загрузите его заново';
      let out = src, w = mine.w, h = mine.h, ext;
      if (mine.kind === 'image') {
        const bmp = await createImageBitmap(src);
        for (const [side, q] of [[2560, 0.86], [2560, 0.75], [1920, 0.75]]) {
          ({ blob: out, w, h } = await shrink(bmp, side, q));
          if (out.size <= SHARE_MAX) break;
        }
        ext = 'jpg';
      } else ext = mine.kind === 'gif' ? 'gif' : /webm/.test(src.type) ? 'webm' : 'mp4';
      if (out.size > SHARE_MAX) throw `Для каталога нужен файл до 8 МБ, а этот — ${mb(out.size)}`;
      await FXWpDb.put('share', out);
      say('Отправляю…', 'wait');
      const r = await send({ type: 'wp:share', kind: mine.kind, ext, w, h, dur: mine.dur || 0, thumb: mine.thumb, name: mine.name });
      FXWpDb.del('share').catch(() => {});
      if (r.error) throw errText(r.error);
      say('Отправлено ● Появится в каталоге после проверки модератором', 'ok');
      status();
    } catch (err) {
      say(typeof err === 'string' ? err : 'Не получилось отправить', 'err');
    } finally { b.disabled = false; }
  });

  // what the moderator said about my latest wallpapers
  async function status() {
    const r = await send({ type: 'wp:status' });
    const it = (r.items || [])[0];
    if (!it || $('wpMsg').textContent) return;
    if (it.state === 'pending') say('Ваши обои на проверке у модератора', 'wait');
    else if (it.state === 'approved') say('Ваши обои в каталоге ●', 'ok');
    else if (it.state === 'rejected') say(`Обои не прошли проверку${it.reason ? `: ${it.reason}` : ''}`, 'err');
  }

  // ---------- the players' wallpapers ----------
  let sort = 'top', kindF = 'all', items = [], sel = null, myId = null, loadedOnce = false, gen = 0;
  const thumbs = new Map(); // hash -> data: URL
  async function loadThumbs(list, g) {
    const queue = list.filter((x) => !thumbs.has(x.h));
    const worker = async () => {
      while (queue.length && g === gen) {
        const it = queue.shift();
        const { url } = await send({ type: 'wp:thumb', h: it.h });
        if (!url) continue;
        thumbs.set(it.h, url);
        document.querySelectorAll(`[data-wh="${it.h}"] img`).forEach((i) => (i.src = url));
        if (sel?.h === it.h) info(sel);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  function render() {
    $('wpGrid').innerHTML = items.map((it) => `
      <button type="button" class="wp-cardx${sel?.h === it.h ? ' on' : ''}" data-wh="${it.h}">
        <span class="t"><img alt="" src="${thumbs.get(it.h) || ''}">${it.kind !== 'image' ? `<i class="wp-tag">${KIND[it.kind]}</i>` : ''}</span>
        <span class="a"><b>${esc(it.author)}</b><small>⬇ ${it.downloads}${meta?.from === 'cat' && meta.hash === it.h ? ' · у вас' : ''}</small></span>
      </button>`).join('');
  }
  async function load() {
    const g = ++gen;
    $('wpEmpty').hidden = true;
    if (!items.length) $('wpGrid').innerHTML = '<div class="gl-wait">Загружаю…</div>';
    const [r, me] = await Promise.all([send({ type: 'wp:gallery', sort, kind: kindF }), send({ type: 'account' })]);
    if (g !== gen) return;
    myId = me.account?.id || null;
    if (r.error) {
      $('wpGrid').innerHTML = '';
      $('wpEmpty').hidden = false;
      $('wpEmpty').innerHTML = 'Сервер FACEIT X не отвечает — возможно, он перезапускается.<br><button type="button" class="bd-btn ghost" id="wpRetry">Повторить</button>';
      $('wpRetry').addEventListener('click', load);
      return;
    }
    items = r.items || [];
    if (sel) sel = items.find((x) => x.h === sel.h) || null;
    render();
    if (!items.length) {
      $('wpEmpty').hidden = false;
      $('wpEmpty').textContent = kindF === 'all'
        ? 'Пока пусто. Загрузите свои обои в разделе «Мои обои» и нажмите «Выложить в каталог» — после проверки они появятся здесь.'
        : 'Таких обоев пока нет.';
    }
    info(sel);
    loadThumbs(items, g);
  }
  function info(it) {
    sel = it;
    $('wpInfo').hidden = !it;
    document.querySelectorAll('.wp-cardx').forEach((c) => c.classList.toggle('on', c.dataset.wh === it?.h));
    if (!it) return;
    $('wpBigImg').src = thumbs.get(it.h) || '';
    $('wpBigTag').hidden = it.kind === 'image';
    $('wpBigTag').textContent = KIND[it.kind] || '';
    $('wpAuthor').innerHTML = `Автор: <span>${esc(it.author)}</span>`;
    $('wpInfoMeta').textContent = `${KIND[it.kind]} · ${it.w}×${it.hh} · ${mb(it.bytes)} · ${it.downloads} ${plural(it.downloads, 'установка', 'установки', 'установок')}`;
    const on = meta?.from === 'cat' && meta.hash === it.h;
    $('wpUse').disabled = on;
    $('wpUse').textContent = on ? 'Уже у вас' : 'Поставить';
    $('wpDel').hidden = !(myId && it.aid === myId);
    $('wpDel').classList.remove('sure');
    $('wpDel').textContent = 'Удалить';
    $('wpInfoMsg').textContent = '';
    $('wpInfoMsg').className = '';
  }
  $('wpGrid').addEventListener('click', (e) => {
    const c = e.target.closest('.wp-cardx');
    if (c) info(items.find((x) => x.h === c.dataset.wh));
  });
  $('wpSort').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.sort === sort) return;
    sort = b.dataset.sort;
    document.querySelectorAll('#wpSort button').forEach((x) => x.classList.toggle('on', x === b));
    load();
  });
  $('wpFilter').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.kind === kindF) return;
    kindF = b.dataset.kind;
    document.querySelectorAll('#wpFilter button').forEach((x) => x.classList.toggle('on', x === b));
    sel = null;
    load();
  });
  $('wpUse').addEventListener('click', async () => {
    if (!sel) return;
    const it = sel;
    $('wpUse').disabled = true;
    $('wpInfoMsg').className = '';
    $('wpInfoMsg').textContent = it.bytes > 2 * 1048576 ? `Скачиваю ${mb(it.bytes)}…` : 'Скачиваю…';
    const r = await send({ type: 'wp:use', h: it.h, kind: it.kind, ext: it.ext, w: it.w, hh: it.hh, thumb: thumbs.get(it.h) || '', name: `Обои ${it.author}` });
    if (r.error) {
      $('wpUse').disabled = false;
      $('wpInfoMsg').className = 'err';
      $('wpInfoMsg').textContent = errText(r.error);
      return;
    }
    if (!it.__counted) { it.downloads++; it.__counted = true; }
    await reload();
    render();
    info(it);
    $('wpInfoMsg').textContent = 'Готово ● Обои уже на faceit.com';
  });
  // first click asks, the second one deletes
  $('wpDel').addEventListener('click', async () => {
    if (!sel) return;
    const b = $('wpDel');
    if (!b.classList.contains('sure')) {
      b.classList.add('sure');
      b.textContent = 'Точно удалить?';
      $('wpInfoMsg').className = '';
      $('wpInfoMsg').textContent = 'Обои пропадут из каталога (у тех, кто их поставил, останутся)';
      return;
    }
    const it = sel;
    b.disabled = true;
    const r = await send({ type: 'wp:drop', h: it.h });
    b.disabled = false;
    if (r.error) { $('wpInfoMsg').className = 'err'; $('wpInfoMsg').textContent = errText(r.error); return; }
    items = items.filter((x) => x.h !== it.h);
    info(null);
    render();
  });

  // ---------- state ----------
  async function reload() {
    const v = await chrome.storage.local.get(['fxWallpaper', 'fxWpMine', 'fxWpThumb', 'fxWpOpts']);
    meta = v.fxWallpaper || null;
    mine = v.fxWpMine || null;
    thumb = v.fxWpThumb || '';
    opts = { ...DEF, ...(v.fxWpOpts || {}) };
    showMine();
  }
  reload();

  window.addEventListener('fx:tab', (e) => { if (e.detail === 'walls') opened(); });
  if (!$('glWalls').closest('section').hidden) opened();
})();
