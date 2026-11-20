// FACEIT X popup — "Каталог": badges other players made (approved by a moderator).
// Pick one to see the author, effect and how many people use it; put it on yourself or save the PNG.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const FX = window.FXBadgeFx;
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || { error: 'offline' }); }));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fxName = (id) => FX.list.find((e) => e.id === id)?.name || 'Искры';
  const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
  function ago(t) {
    const d = Math.max(0, Date.now() / 1000 - t);
    if (d < 3600) return 'только что';
    if (d < 86400) { const h = Math.floor(d / 3600); return `${h} ${plural(h, 'час', 'часа', 'часов')} назад`; }
    const n = Math.floor(d / 86400);
    return `${n} ${plural(n, 'день', 'дня', 'дней')} назад`;
  }

  let sort = 'top', items = [], sel = null, mine = null, myId = null, loadedOnce = false, gen = 0;
  const pics = new Map();   // hash -> data: URL

  // pictures come from the worker (the registry is plain http); a few at a time
  async function loadPics(list, g) {
    const queue = list.filter((x) => !pics.has(x.h));
    const worker = async () => {
      while (queue.length && g === gen) {
        const it = queue.shift();
        const { url } = await send({ type: 'badge:img', h: it.h, temp: true });
        if (!url) continue;
        pics.set(it.h, url);
        document.querySelectorAll(`[data-h="${it.h}"] img`).forEach((i) => (i.src = url));
        if (sel?.h === it.h) info(sel);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  function render() {
    $('glGrid').innerHTML = items.map((it) => `
      <button type="button" class="gl-card${sel?.h === it.h ? ' on' : ''}" data-h="${it.h}">
        <span class="m"><img alt="" src="${pics.get(it.h) || ''}"></span>
        <b>${esc(it.author)}</b>
        <small>⬇ ${it.downloads}${it.h === mine ? ' · у вас' : ''}${myId && it.aid === myId ? ' · ваш' : ''}</small>
      </button>`).join('');
  }

  async function load() {
    const g = ++gen;
    $('glEmpty').hidden = true;
    if (!items.length) $('glGrid').innerHTML = '<div class="gl-wait">Загружаю…</div>';
    const [r, st] = await Promise.all([send({ type: 'gallery', sort }), send({ type: 'badge:status' })]);
    if (g !== gen) return;
    mine = st.img || null;
    myId = st.me?.id || null;
    if (r.error) {
      $('glGrid').innerHTML = '';
      $('glEmpty').hidden = false;
      $('glEmpty').innerHTML = 'Сервер FACEIT X не отвечает — возможно, он перезапускается.<br><button type="button" class="bd-btn ghost" id="glRetry">Повторить</button>';
      $('glRetry').addEventListener('click', load);
      return;
    }
    items = r.items || [];
    if (sel) sel = items.find((x) => x.h === sel.h) || null;
    render();
    if (!items.length) {
      $('glEmpty').hidden = false;
      $('glEmpty').textContent = 'Пока пусто. Когда модератор одобрит чей-нибудь значок, он появится здесь — свой можно загрузить выше.';
    }
    info(sel);
    loadPics(items, g);
  }

  function info(it) {
    sel = it;
    $('glInfo').hidden = !it;
    document.querySelectorAll('.gl-card').forEach((c) => c.classList.toggle('on', c.dataset.h === it?.h));
    if (!it) return;
    const url = pics.get(it.h) || '';
    $('glBigImg').src = url;
    $('glAuthor').innerHTML = `Автор: <span>${esc(it.author)}</span>`;
    $('glMeta').textContent = `Эффект: ${fxName(it.fx)} · ${it.downloads} ${plural(it.downloads, 'установка', 'установки', 'установок')} · ${ago(it.t)}`;
    $('glSave').href = url || '#';
    $('glSave').download = `faceitx-${it.author}.png`;
    $('glUse').disabled = it.h === mine;
    $('glUse').textContent = it.h === mine ? 'Уже у вас' : 'Поставить себе';
    // your own picture: you may delete it (from the catalog and from everyone who put it on)
    $('glDel').hidden = !(myId && it.aid === myId);
    $('glDel').classList.remove('sure');
    $('glDel').textContent = 'Удалить';
  }

  // first click asks, the second one deletes
  $('glDel').addEventListener('click', async () => {
    if (!sel) return;
    const b = $('glDel');
    if (!b.classList.contains('sure')) {
      b.classList.add('sure');
      b.textContent = 'Точно удалить?';
      $('glMsg').className = '';
      $('glMsg').textContent = 'Значок пропадёт из каталога и у всех, кто его поставил';
      return;
    }
    const it = sel;
    b.disabled = true;
    $('glMsg').textContent = 'Удаляю…';
    const r = await send({ type: 'badge:drop', h: it.h });
    b.disabled = false;
    if (r.error) {
      $('glMsg').className = 'err';
      $('glMsg').textContent = r.error === 'noaccount' ? 'Сначала войдите через FACEIT (кнопка вверху)'
        : r.error === 'offline' ? 'Сервер FACEIT X недоступен' : r.error;
      return;
    }
    items = items.filter((x) => x.h !== it.h);
    if (mine === it.h) mine = null;
    pics.delete(it.h);
    info(null);
    render();
    $('glMsg').textContent = 'Значок удалён ●';
    window.dispatchEvent(new Event('fx:badge-changed'));
  });

  $('glGrid').addEventListener('click', (e) => {
    const c = e.target.closest('.gl-card');
    if (!c) return;
    const it = items.find((x) => x.h === c.dataset.h);
    $('glMsg').textContent = '';
    info(it);
    FX.play($('glBig'), it.fx, true);
  });
  $('glGrid').addEventListener('mouseover', (e) => {
    const c = e.target.closest('.gl-card');
    if (!c || c.__on) return;
    c.__on = true;
    FX.play(c.querySelector('.m'), items.find((x) => x.h === c.dataset.h)?.fx || 'sparks');
  });
  $('glGrid').addEventListener('mouseout', (e) => { const c = e.target.closest('.gl-card'); if (c && !c.contains(e.relatedTarget)) c.__on = false; });
  $('glBig').addEventListener('mouseenter', () => sel && FX.play($('glBig'), sel.fx));

  $('glSort').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.sort === sort) return;
    sort = b.dataset.sort;
    document.querySelectorAll('#glSort button').forEach((x) => x.classList.toggle('on', x === b));
    load();
  });

  $('glUse').addEventListener('click', async () => {
    if (!sel) return;
    const it = sel;
    $('glUse').disabled = true;
    $('glMsg').className = '';
    $('glMsg').textContent = 'Ставлю…';
    const r = await send({ type: 'badge:use', h: it.h, fx: it.fx });
    if (r.error) {
      $('glUse').disabled = false;
      $('glMsg').className = 'err';
      $('glMsg').textContent = r.error === 'noaccount' ? 'Сначала войдите через FACEIT (кнопка вверху)'
        : r.error === 'offline' ? 'Сервер FACEIT X недоступен' : r.error;
      return;
    }
    mine = it.h;
    if (!items.some((x) => x.h === it.h && x.__counted)) { it.downloads++; it.__counted = true; }
    render();
    info(it);
    $('glMsg').textContent = 'Готово ● Эффект при наведении — выше, в «Мой значок»';
    window.dispatchEvent(new Event('fx:badge-changed'));
  });
  $('glSave').addEventListener('click', (e) => { if (!sel || !pics.get(sel.h)) e.preventDefault(); });

  window.addEventListener('fx:tab', (e) => {
    if (e.detail !== 'badge') return;
    if (!loadedOnce) { loadedOnce = true; load(); }
  });
  if (!$('glGrid').closest('section').hidden) { loadedOnce = true; load(); }
})();
