(() => {
  'use strict';
  // Native action popups need a preferred pixel width independent of their initial viewport.
  if (chrome.extension?.getViews?.({ type: 'popup' }).includes(window)) {
    document.documentElement.classList.add('action-popup');
  }
  const DEFAULTS = {
    myNickname: '', sampleSize: 30, inlineStats: true, profileCard: true, levelChip: true, friendsElo: true, statTrend: true, tilt: true, synergy: true,
    seenHistory: true, seenDepth: 50, stacks: true, notes: true, vetoHints: true, serverPing: true, mapLobby: true, partyElo: true, badge: true, historyColors: true, historyLobby: true, todayElo: true, autoAcceptDelay: 1,
    autoAccept: false, autoAcceptAway: false, autoAcceptParty: false, autoAcceptPartyDelay: 1, partyFrom: '', autoCopyConnect: true, autoVeto: false, autoChat: false, chatEarly: 0, chatTemplate: '', positions: {},
    vetoMode: 'stats', vetoOrder: []
  };
  // the current FACEIT pool (Vertigo from the extended one) with the pictures FACEIT shows in the map vote
  const MAP_IMG = 'https://assets.faceit-cdn.net/third_party/games/ce652bd4-0abb-4c90-9936-1133965ca38b/assets/votables/';
  const MAPS = [['ancient', 'Ancient', 'a7d193ca-9498-4546-bf7b-da33e3e429a5_1695819186093'],
    ['anubis', 'Anubis', '847a46ed-fbcc-4347-a64a-bc2d6a24be89_1695819226252'],
    ['cache', 'Cache', 'db483b30-8cbb-488f-8105-0b60c111cc9a_1741030130806'],
    ['dust2', 'Dust2', 'adf58ac6-b0f3-40e9-87ef-0af23fc60918_1695819116078'],
    ['inferno', 'Inferno', 'a2cb95be-1a3f-49f3-a5fa-a02503d02086_1695819214782'],
    ['mirage', 'Mirage', '796b5b23-41e4-4387-a4a9-0d28c1c57456_1695819136505'],
    ['nuke', 'Nuke', '15ff938d-a70d-4d0b-9bf9-6be215cdb193_1695819151395'],
    ['overpass', 'Overpass', '6d7e8e7f-f136-49f3-a4ca-a9afffbe8022_1695819165013'],
    ['vertigo', 'Vertigo', '57652f05-ce5a-4c89-8211-d9eb79a399f1_1695819175416']];
  const $ = (id) => document.getElementById(id);
  const boolFields = ['inlineStats', 'profileCard', 'levelChip', 'friendsElo', 'statTrend', 'tilt', 'synergy', 'seenHistory', 'stacks', 'notes', 'vetoHints', 'serverPing', 'mapLobby', 'partyElo', 'badge', 'historyColors', 'historyLobby', 'todayElo',
    'autoAccept', 'autoAcceptAway', 'autoAcceptParty', 'autoCopyConnect', 'autoVeto', 'autoChat'];
  const send = (msg) => new Promise((done) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; done(r || {}); }));

  // ---- tabs ----
  const TABS = ['match', 'profile', 'auto', 'badge', 'walls', 'own'];
  // The heading uses the same symbol as its navigation button.
  for (const tab of TABS) {
    const heading = document.querySelector(`section[data-tab="${tab}"] .section-heading`);
    const icon = document.querySelector(`#tabs [data-tab="${tab}"] svg`);
    if (heading && icon) heading.append(icon.cloneNode(true));
  }
  let wantOwn = false;   // the owner tab was open last time: reopened once the account turns out to be the owner's
  function openTab(t) {
    if (!TABS.includes(t)) t = 'match';
    const waiting = t === 'own' && $('tabOwn').hidden;
    if (waiting) { wantOwn = true; t = 'match'; } else wantOwn = false;
    document.body.dataset.view = t;
    document.querySelectorAll('#tabs button').forEach((b) => {
      const active = b.dataset.tab === t;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('main > section').forEach((s) => (s.hidden = s.dataset.tab !== t));
    if (!waiting) try { localStorage.setItem('fxTab', t); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('fx:tab', { detail: t }));
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) openTab(b.dataset.tab); });
  let first = 'match';
  try {
    first = localStorage.getItem('fxTab') || first;
    // the old "Каталог" tab (badges | wallpapers) is now two tabs: open the part that was last used
    if (first === 'gallery') first = localStorage.getItem('fxGlKind') === 'walls' ? 'walls' : 'badge';
  } catch { /* private mode */ }
  openTab(first);
  // ---- the "Стиль" tab: three parts (colour · my wallpaper · the players' catalogue), the last one kept ----
  const ST = ['color', 'walls', 'cat'];
  function openStyle(p) {
    if (!ST.includes(p)) p = 'walls';
    document.querySelectorAll('#stSub button').forEach((b) => {
      const active = b.dataset.st === p;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('section[data-tab="walls"] [data-st]:not(button)').forEach((s) => (s.hidden = s.dataset.st !== p));
    try { localStorage.setItem('fxStyle', p); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('fx:style', { detail: p }));
  }
  $('stSub').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) openStyle(b.dataset.st); });
  let style = 'walls';
  try { style = localStorage.getItem('fxStyle') || style; } catch { /* private mode */ }
  openStyle(style);

  // ---- the "Значок" tab: picture · hover effect · the players' catalogue. Shown by CSS from data-part on the
  // section (the login card and the badge block keep their own `hidden`, set by badge.js) ----
  const BD = ['pic', 'fx', 'cat'];
  function openBadge(p) {
    if (!BD.includes(p)) p = 'pic';
    document.querySelectorAll('#bdSub button').forEach((b) => {
      const active = b.dataset.bd === p;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    });
    document.querySelector('section[data-tab="badge"]').dataset.part = p;
    try { localStorage.setItem('fxBadgePart', p); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('fx:badgePart', { detail: p }));
  }
  $('bdSub').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) openBadge(b.dataset.bd); });
  let badgePart = 'pic';
  try { badgePart = localStorage.getItem('fxBadgePart') || badgePart; } catch { /* private mode */ }
  openBadge(badgePart);


  // ---- account (from your faceit.com session) ----
  const OWNER_ID = '20144588-6d1e-4ae0-803b-18a683647bf5'; // Babaxavod_ — sees the Моё tab
  let acc = null;
  function showAccount(a) {
    acc = a;
    const btn = $('acc');
    btn.classList.toggle('in', !!a);
    $('accName').textContent = a ? a.nickname : 'войти через FACEIT';
    $('accOut').hidden = !a;
    const ph = btn.querySelector('.acc-ph');
    ph.textContent = '';
    if (a?.avatar) { const i = new Image(); i.alt = ''; i.src = a.avatar; ph.append(i); }
    btn.title = a ? `Вы вошли как ${a.nickname} (аккаунт FACEIT)` : 'Войти через FACEIT';
    // your nickname always follows the account you signed in with
    if (a && $('myNickname').value !== a.nickname) { $('myNickname').value = a.nickname; save(); }
    // the Моё tab (users, comments) is the developer's own (Babaxavod_), by account id
    const owner = a?.id === OWNER_ID;
    $('tabOwn').hidden = !owner;
    $('tabs').classList.toggle('six', owner);
    $('own').hidden = !owner;
    if (owner) { ownShow(); if (wantOwn) openTab('own'); }
    else if (!document.querySelector('section[data-tab="own"]').hidden) openTab('match');
    window.dispatchEvent(new CustomEvent('fx:account', { detail: a }));
  }
  // ---- the owner's block: the FACEIT accounts the extension runs on, and the comments to moderate ----
  let owTab = 'users', owData = { users: null, notes: null }, owWired = false, owSort = 't';
  const OW_ERR = {
    'sign in': 'Ник вверху расширение берёт с faceit.com — серверу этого мало: иначе любой мог бы назваться вами. Подтвердите один раз через FACEIT (два клика, хватает на 30 дней):',
    'not owner': 'Сервер не узнал ваш вход — подтвердите через FACEIT ещё раз:'
  };
  const ago = (t) => {
    const s = Math.max(0, Date.now() / 1000 - t);
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))} мин назад` : s < 86400 ? `${Math.round(s / 3600)} ч назад` : `${Math.round(s / 86400)} дн. назад`;
  };
  const ownEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function ownLoad(which) {
    const r = await send({ type: which === 'users' ? 'admin:users' : 'admin:notes' });
    owData[which] = r.error ? { error: OW_ERR[r.error] || `Сервер не ответил (${r.error}).`, login: !!OW_ERR[r.error] } : r;
    ownDraw();
  }
  function ownDraw() {
    document.querySelectorAll('[data-ow]').forEach((b) => b.classList.toggle('on', b.dataset.ow === owTab));
    const box = $('owList'), d = owData[owTab], q = $('owFind').value.trim().toLowerCase();
    if (!d) { box.innerHTML = '<div class="ow-em">Загружаю…</div>'; return; }
    if (d.error) {
      box.innerHTML = `<div class="ow-em">${ownEsc(d.error)}${d.login ? '<button type="button" class="bd-btn ow-login" id="owLogin">Подтвердить через FACEIT</button>' : ''}</div>`;
      $('owSum').textContent = '';
      return;
    }
    $('owSort').hidden = owTab !== 'users';
    if (owTab === 'users') {
      const nick = (u) => u.nick || u.n;
      const list = d.users.filter((u) => !q || nick(u).toLowerCase().includes(q));
      if (owSort !== 't') list.sort((a, b) => (b[owSort] ?? -1) - (a[owSort] ?? -1));
      $('owSum').textContent = `всего ${d.n} · онлайн ${d.users.filter((u) => u.on).length}`;
      const n1 = (v, k = 0) => (v == null ? '—' : Number(v).toFixed(k).replace('.', ','));
      box.innerHTML = list.slice(0, 300).map((u, i) => {
        const lvl = Math.max(0, Math.min(10, u.lvl | 0));
        const av = /^https:\/\//.test(u.av || '') ? `<img src="${ownEsc(u.av)}" alt="" loading="lazy">` : '';
        const last = String(u.last || '').split('').map((r) => `<s class="${r === 'W' ? 'w' : 'l'}">${r === 'W' ? 'В' : 'П'}</s>`).join('');
        return `<a class="ow-u ow-pl" style="--i:${Math.min(i, 20)}" href="https://www.faceit.com/ru/players/${encodeURIComponent(nick(u))}" target="_blank" rel="noopener">
          <span class="ow-av">${av}<i class="${u.on ? 'on' : ''}"></i></span>
          <span class="ow-mid">
            <span class="ow-r1"><span class="ow-lv" data-l="${lvl}">${lvl || '?'}</span><b>${ownEsc(nick(u))}</b>${u.elo != null ? `<span class="ow-elo">${u.elo}</span>` : ''}${u.hide ? '<em>скрыт</em>' : ''}${u.img ? '<em>значок</em>' : ''}</span>
            <span class="ow-r2"><span>K/D <b>${n1(u.kd, 2)}</b></span><span>ADR <b>${n1(u.adr)}</b></span><span>WR <b>${n1(u.wr)}%</b></span><span>HS <b>${n1(u.hs)}%</b></span><span><b>${u.m != null ? Number(u.m).toLocaleString('ru-RU') : '—'}</b> м.</span></span>
          </span>
          <span class="ow-end"><small>${u.on ? 'онлайн' : u.t ? ago(u.t) : '—'}</small><span class="ow-last">${last}</span></span></a>`;
      }).join('') || '<div class="ow-em">Никого не нашёл.</div>';
      return;
    }
    const list = d.notes.filter((n) => !q || n.an.toLowerCase().includes(q) || (n.tn || '').toLowerCase().includes(q));
    $('owSum').textContent = `всего ${d.n} · с жалобами ${d.notes.filter((n) => n.reports).length}`;
    box.innerHTML = list.map((n, i) => `<div class="ow-n${n.hidden ? ' hid' : ''}" style="--i:${Math.min(i, 20)}">
        <div class="ow-nh"><b>${ownEsc(n.an)}</b> → <b>${ownEsc(n.tn || n.target.slice(0, 8))}</b><span>${n.rel === 'with' ? 'вместе' : n.rel === 'vs' ? 'против' : ''}</span>
          ${n.reports ? `<em>жалоб ${n.reports}${n.hidden ? ' · скрыт' : ''}</em>` : ''}<small>${ago(n.t)}</small></div>
        <div class="ow-nx">${ownEsc(n.x)}</div>
        <div class="ow-nb"><button type="button" data-do="del" data-t="${ownEsc(n.target)}" data-a="${ownEsc(n.a)}">Удалить</button>
          ${n.reports ? `<button type="button" data-do="ok" data-t="${ownEsc(n.target)}" data-a="${ownEsc(n.a)}">Оставить</button>` : ''}
          ${n.m ? `<a href="https://www.faceit.com/ru/cs2/room/${encodeURIComponent(n.m)}" target="_blank" rel="noopener">матч</a>` : ''}</div></div>`).join('')
      || '<div class="ow-em">Отзывов пока нет.</div>';
  }
  async function ownShow() {
    if (!owWired) {
      owWired = true;
      chrome.storage.local.remove('fxAdminKey');   // the old typed key is not needed any more
      document.querySelectorAll('[data-ow]').forEach((b) => b.addEventListener('click', () => {
        owTab = b.dataset.ow;
        ownDraw();
        if (!owData[owTab] || owData[owTab].error) ownLoad(owTab);
      }));
      $('owFind').addEventListener('input', ownDraw);
      $('owSort').addEventListener('click', (e) => {
        const b = e.target.closest('[data-s]');
        if (!b) return;
        owSort = b.dataset.s;
        document.querySelectorAll('#owSort button').forEach((x) => x.classList.toggle('on', x === b));
        ownDraw();
      });
      $('owList').addEventListener('click', async (e) => {
        if (e.target.closest('#owLogin')) return login();   // FACEIT's window; the tab reloads with the new account
        const b = e.target.closest('[data-do]');
        if (!b) return;
        if (b.dataset.do === 'del' && !confirm('Удалить этот отзыв у всех?')) return;
        b.disabled = true;
        const r = await send({ type: 'admin:notedo', target: b.dataset.t, author: b.dataset.a, act: b.dataset.do });
        if (r.error) toast(`Не вышло: ${OW_ERR[r.error] || r.error}`);
        ownLoad('notes');
      });
    }
    owData = { users: null, notes: null };
    ownDraw();
    ownLoad(owTab);
  }
  // FACEIT's own sign-in window (FACEIT Connect) when set up; otherwise your faceit.com session
  async function login() {
    $('acc').classList.add('busy');
    $('accName').textContent = 'вход…';
    const r = await send({ type: 'account:login' });
    $('acc').classList.remove('busy');
    if (r.account) return showAccount(r.account);
    showAccount(null);
    if (r.opened === 'login') return;   // FACEIT X's own sign-in window took over
    if (r.opened) toast('Войдите на faceit.com — FACEIT X подхватит аккаунт сам');
    else if (r.error && r.error !== 'cancel') toast(`Не удалось войти: ${r.error}`, true);
  }
  window.FXLogin = login;
  $('acc').addEventListener('click', () => {
    if (acc) chrome.tabs?.create?.({ url: `https://www.faceit.com/ru/players/${encodeURIComponent(acc.nickname)}` });
    else login();
  });
  $('accOut').addEventListener('click', async () => {
    await send({ type: 'account:logout' });
    showAccount(null);
    toast('Вы вышли');
  });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.fxAccount?.newValue) showAccount(ch.fxAccount.newValue); });

  // ---- how many people use FACEIT X ----
  const nf = (n) => n.toLocaleString('ru-RU');
  send({ type: 'online' });   // opening the popup counts as being here
  send({ type: 'stats' }).then((s) => {
    if (s.error || !s.total) return;
    $('usOnline').textContent = nf(Math.max(1, s.online));
    $('usMonth').textContent = nf(s.month);
    $('usTotal').textContent = nf(s.total);
    $('users').hidden = false;
  });

  // ---- settings (saved automatically) ----
  $('positions').innerHTML = MAPS.map(([k, label, img]) =>
    `<label style="--map:url('${MAP_IMG}${img}.jpeg')"><span>${label}</span><input data-map="${k}" placeholder="напр. B" autocomplete="off" spellcheck="false"></label>`).join('');
  // the auto-veto's own list: maps in the order to ban them, the rest are left to the stats
  let vMode = 'stats', vOrder = [];
  function drawVeto() {
    document.querySelectorAll('#vetoMode button').forEach((b) => b.classList.toggle('on', b.dataset.m === vMode));
    const mine = vMode === 'mine';
    $('vetoList').hidden = !mine;
    $('vetoNote').textContent = mine
      ? (vOrder.length
        ? 'Банит по порядку: первую ещё не забаненную карту из списка. Когда ваши кончатся — дальше по статистике. Нажмите на карту, чтобы убрать её.'
        : 'Нажмите на карты в том порядке, в каком их банить. Пока список пуст — банит по статистике.')
      : 'Банит карты, на которых у вашей команды хуже всего шансы против этих соперников.';
    if (!mine) return;
    const rows = [...vOrder.map((k) => MAPS.find((m) => m[0] === k)), ...MAPS.filter((m) => !vOrder.includes(m[0]))];
    $('vetoList').innerHTML = rows.map(([k, label, img]) => {
      const i = vOrder.indexOf(k);
      return `<div class="vr${i < 0 ? ' off' : ''}" data-vk="${k}" style="--map:url('${MAP_IMG}${img}.jpeg')">
        <b>${i < 0 ? '—' : i + 1}</b><span>${label}${i < 0 ? '<small>не банить</small>' : ''}</span>
        ${i < 0 ? '' : `<span class="vr-mv"><button type="button" data-mv="-1" aria-label="Выше"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" data-mv="1" aria-label="Ниже"${i === vOrder.length - 1 ? ' disabled' : ''}>↓</button></span>`}
      </div>`;
    }).join('');
  }
  $('vetoMode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.m === vMode) return;
    vMode = b.dataset.m;
    drawVeto();
    save();
  });
  $('vetoList').addEventListener('click', (e) => {
    const row = e.target.closest('.vr');
    if (!row) return;
    const k = row.dataset.vk, i = vOrder.indexOf(k), mv = e.target.closest('[data-mv]');
    if (mv) {
      const j = i + Number(mv.dataset.mv);
      if (i < 0 || j < 0 || j >= vOrder.length) return;
      [vOrder[i], vOrder[j]] = [vOrder[j], vOrder[i]];
    } else if (i < 0) vOrder.push(k);
    else vOrder.splice(i, 1);
    drawVeto();
    save();
  });
  const syncBlocks = () => {
    $('vetoBlock').hidden = !$('autoVeto').checked;
    $('posBlock').hidden = !$('autoChat').checked;
    $('seenBlock').hidden = !$('seenHistory').checked;
    $('acceptBlock').hidden = !$('autoAccept').checked;
    $('partyBlock').hidden = !$('autoAcceptParty').checked;
  };

  let loaded = false;
  function pills(groupId, inputId) {
    const set = (n) => {
      $(inputId).value = String(n);
      document.querySelectorAll(`#${groupId} button`).forEach((b) => b.classList.toggle('on', b.dataset.n === String(n)));
    };
    $(groupId).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { set(b.dataset.n); save(); } });
    return set;
  }
  const setSample = pills('samplePills', 'sampleSize');
  const setDepth = pills('seenPills', 'seenDepth');
  const setDelay = pills('acceptPills', 'autoAcceptDelay');
  const setPartyDelay = pills('partyPills', 'autoAcceptPartyDelay');
  const setEarly = pills('earlyPills', 'chatEarly');

  let toastT = 0;
  function toast(text, err) {
    $('saved').textContent = text;
    $('saved').className = 'show' + (err ? ' err' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => ($('saved').className = ''), err ? 3500 : 1200);
  }

  const num = (v, d) => (v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  let saveT = 0;
  function save() {
    if (!loaded) return;
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const positions = {};
      document.querySelectorAll('[data-map]').forEach((i) => { if (i.value.trim()) positions[i.dataset.map] = i.value.trim(); });
      const next = {
        sampleSize: Number($('sampleSize').value),
        seenDepth: Number($('seenDepth').value) || DEFAULTS.seenDepth,
        // 0 = at once, a real choice — not "unset"
        autoAcceptDelay: num($('autoAcceptDelay').value, DEFAULTS.autoAcceptDelay),
        autoAcceptPartyDelay: num($('autoAcceptPartyDelay').value, DEFAULTS.autoAcceptPartyDelay),
        chatEarly: num($('chatEarly').value, DEFAULTS.chatEarly),
        chatTemplate: $('chatTemplate').value.trim(),
        partyFrom: $('partyFrom').value.trim(),
        myNickname: acc?.nickname || $('myNickname').value.trim(),
        positions,
        vetoMode: vMode,
        vetoOrder: vOrder
      };
      boolFields.forEach((k) => (next[k] = $(k).checked));
      chrome.storage.sync.set(next, () => {
        if ((next.autoVeto || next.autoChat || next.seenHistory) && !next.myNickname) toast('Войдите через FACEIT — кнопка вверху', true);
        else toast('Сохранено ●');
      });
    }, 350);
  }
  document.querySelector('main').addEventListener('change', (e) => {
    if (e.target.closest('#bdBody')) return; // «Мой значок» — своими кнопками
    syncBlocks();
    save();
  });

  document.querySelector('main').addEventListener('input', (e) => { if (e.target.matches('#partyFrom, #chatTemplate, [data-map]')) save(); });

  chrome.storage.sync.get(DEFAULTS, (s) => {
    $('myNickname').value = acc?.nickname || s.myNickname || '';
    boolFields.forEach((k) => ($(k).checked = !!s[k]));
    setSample(s.sampleSize);
    setDepth(s.seenDepth);
    setDelay(s.autoAcceptDelay);
    setPartyDelay(s.autoAcceptPartyDelay);
    setEarly(s.chatEarly);
    $('chatTemplate').value = typeof s.chatTemplate === 'string' ? s.chatTemplate.slice(0, 160) : '';
    $('partyFrom').value = s.partyFrom || '';
    document.querySelectorAll('[data-map]').forEach((i) => (i.value = (s.positions || {})[i.dataset.map] || ''));
    vMode = s.vetoMode === 'mine' ? 'mine' : 'stats';
    vOrder = (Array.isArray(s.vetoOrder) ? s.vetoOrder : []).filter((k, i, a) => MAPS.some((m) => m[0] === k) && a.indexOf(k) === i);
    drawVeto();
    syncBlocks();
    loaded = true;
    window.dispatchEvent(new Event('fx:settings'));
    send({ type: 'account' }).then((r) => showAccount(r.account || null));
  });

  // ---------- FACEIT's colour: the accent (content/accent.js reads `accent` from sync) ----------
  (() => {
    const sw = $('acSw'), own = $('acOwn');
    if (!sw) return;
    const mark = (c) => {
      $('previewAccent').style.setProperty('--example-accent', c || '#ff4b00');
      let any = false;
      sw.querySelectorAll('button').forEach((b) => { const on = b.dataset.c === (c || ''); b.classList.toggle('on', on); any = any || on; });
      sw.querySelector('.ac-own').classList.toggle('on', !any);
      if (!any && c) own.value = c;
    };
    chrome.storage.sync.get({ accent: '' }, (s) => mark(s.accent));
    sw.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-c]');
      if (!b) return;
      chrome.storage.sync.set({ accent: b.dataset.c });
      mark(b.dataset.c);
    });
    // the picker sends "input" while you drag: saved a moment after it settles (sync storage has a write limit)
    let t = 0;
    own.addEventListener('input', () => { mark(own.value); clearTimeout(t); t = setTimeout(() => chrome.storage.sync.set({ accent: own.value }), 250); });
  })();
})();
