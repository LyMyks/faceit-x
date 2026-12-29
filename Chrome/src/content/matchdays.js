// FACEIT X — calendar-day dividers for the profile's match history and recent matches.
(() => {
  'use strict';
  if (window.__fxMatchDays) return;
  window.__fxMatchDays = true;

  const SAMPLE = 100;
  const REFRESH = 60_000;
  const language = document.documentElement.lang || navigator.language;
  const dateFormat = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short' });
  const countFormat = new Intl.NumberFormat(language, { signDisplay: 'exceptZero' });
  const ru = /^ru\b/i.test(language);
  const visibleOnly = ru ? 'ELO по показанным матчам' : 'ELO for visible matches';
  const incomplete = ru ? 'Известные изменения ELO' : 'Known ELO changes';
  const HEADERS = {
    'КАРТА': 'map', MAP: 'map', 'РЕЙТИНГ': 'rating', RATING: 'rating',
    'У/С/А': 'kda', 'K/D/A': 'kda',
    'У/С': 'kd', 'K/D': 'kd',
    'СУ/Р': 'adr', ADR: 'adr',
  };
  const dayKey = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };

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
  const posters = new Map(MAPS.map(([key, , image]) => [key, MAP_IMG + image + '.jpeg']));
  let state;
  const separators = new Map();
  const style = document.createElement('style');
  style.textContent = `
    [data-fx-match-day] { display:table-row; position:relative; }
    [data-fx-match-day] > :first-child { display:table-cell; height:39px; padding:0; }
    .fx-day-strip { position:absolute; inset:4px 0; display:grid; padding:0 9px; border-radius:8px;
      background:#1f1f20ed;
      box-shadow:inset 0 1px #ffffff0f,0 3px 9px #0003;
      grid-template-columns:auto minmax(0,1fr) auto 46px 74px;
      align-items:center; gap:8px; font-size:12px; color:#b7b7b8;
      white-space:nowrap; font-variant-numeric:tabular-nums; }
    .fx-day-strip > :nth-child(2) { overflow:hidden; text-overflow:ellipsis; }
    .fx-day-strip strong::before { content:""; display:inline-block; width:5px; height:5px; border-radius:50%; background:#ff4139; vertical-align:middle; margin-inline-end:7px; }
    .fx-day-strip strong { font-size:14px; color:#fafafa; }
    .fx-day-rating-label, [data-fx-day-elo] { border-inline-start:1px solid #333; padding-inline-start:9px; }
    [data-fx-day-elo] { text-align:end; font-weight:700; }
    [data-fx-day-elo="up"] { color:#a7df80; } [data-fx-day-elo="down"] { color:#ff726d; }
    :is(tr,a):has(> [data-fx-map-name]) {
      background-image:linear-gradient(#121213c4,#121213c4);
    }
    :is(tr,a):has(> [data-fx-map-name]):hover {
      background-image:linear-gradient(#29292ad9,#29292ad9);
    }
    .fx-match-map-label { text-shadow:0 1px 5px #000,0 1px 2px #000; }
    @media (prefers-reduced-motion:no-preference) {
      .fx-match-poster::before { transition:opacity .2s; }
      :is(tr,a):hover > [data-fx-map-name] .fx-match-poster::before { opacity:.64; }
    }
    [data-fx-map-name] {
      position:relative !important; min-width:138px; isolation:isolate;
      color:transparent !important; text-shadow:none !important;
    }
    [data-fx-map-name] > :not(.fx-match-poster) { visibility:hidden !important; }
    [data-fx-map-name] > .fx-match-poster {
      position:absolute !important; inset:0 0 0 4px !important; z-index:5; box-sizing:border-box;
      width:auto !important; height:auto !important; display:flex; gap:11px; align-items:center;
      padding:0 11px; pointer-events:none; white-space:nowrap;
      isolation:isolate;
    }
    .fx-match-poster::before {
      content:''; position:absolute; inset:0; z-index:-1;
      background:var(--fx-map-art,none) center / cover no-repeat;
      opacity:.46; border-radius:6px;
      mask-image:linear-gradient(90deg,#000 0%,#000 22%,#000a 53%,#0004 76%,transparent 100%);
    }
    .fx-match-result {
      flex:0 0 20px; height:20px; display:grid; place-items:center; border-radius:4px;
      font-size:11px; font-weight:800; color:#111; background:#aaa;
    }
    .fx-match-result[data-result="win"] { background:#a7df80; box-shadow:0 2px 9px #a7df8040; }
    .fx-match-result[data-result="loss"] { background:#ff6861; box-shadow:0 2px 9px #ff686140; }
    .fx-match-result:empty { display:none; }
    [data-fx-original-result] { visibility:hidden !important; }
    .fx-match-map-label { display:grid; min-width:0; gap:2px; line-height:1.2; }
    .fx-match-map-label strong { overflow:hidden; text-overflow:ellipsis; color:#f5f5f5; font-size:14px; }
    .fx-match-map-label small { color:#b9bcc2; font-size:11px; }
    [data-fx-day-rating] {
      position: relative; display: inline-grid; place-items: center; vertical-align: middle;
      min-width: 39px; height: 27px; box-sizing: border-box; padding: 0 4px 2px;
      border-radius: 7px; overflow: hidden; color: #fff; background: #3b3b3c;
      font-family: inherit; font-size: 14px; font-weight: 700; line-height: 20px;
    }
    [data-fx-day-rating]::after {
      content: ''; position: absolute; inset: auto 0 0; height: 3px;
      background: linear-gradient(to right, currentColor var(--fill), #ffffff18 var(--fill));
    }
    [data-fx-day-rating="low"] { color: #ff746f; background: #3e2525; }
    [data-fx-day-rating="high"] { color: #ace389; background: #23321f; }
    [data-fx-day-extra] { display: block; color: #a9adb7; font-size: 10px; font-weight: 550; }
  `;
  document.documentElement.appendChild(style);

  function load(profile, nick, game) {
    if (!state || state.profile !== profile) {
      state = { profile, byId: new Map(), byDay: new Map(), oldest: null, full: false, next: 0, pending: false };
    }
    const current = state;
    if (game !== 'cs2' || current.pending || Date.now() < current.next) return;
    current.pending = true;
    current.next = Date.now() + REFRESH;
    FXApi.userByNick(nick, 600)
      .then((user) => FXApi.recent(user.player_id, SAMPLE, 90))
      .then((items) => {
        if (!Array.isArray(items)) return;
        current.full = items.length < SAMPLE;
        current.byId.clear();
        for (const row of FX.parseRecent(items)) {
          if (!row.matchId || !Number.isFinite(row.date) || row.date <= 0) continue;
          current.byId.set(row.matchId.toLowerCase(), row);
        }
        current.byDay.clear();
        current.oldest = null;
        for (const row of current.byId.values()) {
          const key = dayKey(row.date);
          if (!current.byDay.has(key)) current.byDay.set(key, []);
          current.byDay.get(key).push(row);
          if (current.oldest == null || row.date < current.oldest) current.oldest = row.date;
        }
      })
      .catch(() => { /* The native table remains usable if FACEIT is unavailable. */ })
      .finally(() => {
        current.pending = false;
        if (state === current) schedule();
      });
  }

  function findColumns(header, row) {
    const withLobby = !row || row.querySelector(':scope > [data-fx-lobby]');
    const cells = [...(header?.children || [])].filter((cell) => withLobby || !cell.hasAttribute('data-fx-lobby'));
    const columns = {};
    cells.forEach((cell, index) => {
      const key = HEADERS[cell.innerText.replace(/\s+/g, '').toUpperCase()];
      if (key && index > 1) columns[key] = index;
    });
    return columns;
  }

  function addRecentStats(header, table) {
    const columns = findColumns(header);
    if (!header || columns.map == null || columns.kda == null) return;
    const existing = (row, key) => row.querySelector(`:scope > [data-fx-recent-stat="${key}"]`);
    const labels = { kd: ru ? 'У/С' : 'K/D', adr: ru ? 'СУ/Р' : 'ADR' };
    const nativeColumns = [...header.children].filter((cell) => !cell.matches('[data-fx-recent-stat], [data-fx-lobby]'));
    const mapHeader = header.children[columns.map];
    for (const [key, label] of Object.entries(labels)) {
      if (columns[key] != null && !existing(header, key)) continue;
      if (columns[key] == null && !table.some(({ id }) => Number.isFinite(state.byId.get(id)?.[key]))) continue;
      const add = (anchor, value) => {
        if (!anchor) return;
        let cell = existing(anchor.parentElement, key);
        if (!cell) {
          cell = document.createElement(anchor.tagName.toLowerCase());
          cell.className = anchor.className;
          cell.dataset.fxRecentStat = key;
          anchor.before(cell);
        }
        if (cell.textContent !== value) cell.textContent = value;
      };
      add(mapHeader, label);
      for (const { row, id } of table) {
        const cells = [...row.children].filter((cell) => !cell.matches('[data-fx-recent-stat], [data-fx-lobby]'));
        const value = state.byId.get(id)?.[key];
        add(cells[nativeColumns.indexOf(mapHeader)], Number.isFinite(value) ? value.toFixed(key === 'kd' ? 2 : 1) : '—');
      }
    }
  }

  const numberIn = (text) => /^\d{1,4}(?:[.,]\d+)?$/.test(text) ? Number(text.replace(',', '.')) : null;
  const cellText = (row, index) => (row.children[index]?.innerText || '').replace(/\p{Cf}/gu, '').trim();

  function readRow(row, id, columns) {
    const api = state.byId.get(id);
    const first = row.firstElementChild;
    const dateText = first ? [...first.childNodes]
      .filter((node) => !node.classList?.contains('fx-match-poster'))
      .map((node) => node.textContent).join(' ') : '';
    const raw = dateText.replace(/\s*\d{1,2}:\d{2}[\s\S]*$/, '').trim();
    if (!api && (!/\d/.test(raw) || !/\p{L}/u.test(raw))) return null;

    const kda = cellText(row, columns.kda).match(/^(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)$/);
    const rating = numberIn(cellText(row, columns.rating));
    const adr = numberIn(cellText(row, columns.adr));
    const resultCell = row.children[1];
    const score = [...(resultCell?.querySelectorAll('div, span') || [])]
      .map((el) => el.textContent.trim().match(/^[^\d]*(\d{1,2})\s*:\s*(\d{1,2})$/))
      .find((parts) => parts && +parts[1] <= 50 && +parts[2] <= 50);
    const result = score ? (+score[1] > +score[2] ? 'win' : +score[1] < +score[2] ? 'loss' : 'draw') :
      api?.resultKnown ? (api.win ? 'win' : 'loss') : '';
    const originalResult = result && [...(resultCell?.querySelectorAll('span,div') || [])]
      .find((el) => /^(?:[ПВWЛL]|WIN|LOSS)$/i.test(el.textContent.trim()) &&
        !el.children.length);
    // The native result cell has its own rank icon and ELO. Ignore injected lobby cells and SVG text.
    let delta = api?.eloDelta ?? null;
    if (!Number.isFinite(delta)) {
      const cells = [...row.children].filter((cell) => !cell.hasAttribute('data-fx-lobby'));
      const eloCell = cells.find((cell) => cell.querySelector('svg[class*="SkillIcon"]'));
      if (eloCell) {
        const vals = [...eloCell.querySelectorAll('span, div')]
          .filter((el) => !el.children.length && !el.closest('svg'))
          .map((el) => el.textContent.trim());
        const elo = vals.findIndex((v) => /^\d[\d\s\u00a0\u202f]{2,6}$/.test(v));
        const change = elo < 0 ? null : vals.slice(elo + 1).find((v) => /^[+\-−↑↓]?\s*\d{1,3}$/.test(v));
        if (change) {
          const value = Number(change.replace(/\D/g, ''));
          if (/^[\-−↓]/.test(change)) delta = -value;
          else if (/^[+↑]/.test(change) || value === 0) delta = value;
          else if (score && +score[1] !== +score[2]) delta = +score[1] > +score[2] ? value : -value;
        }
      }
    }
    return {
      row, id, raw, date: api?.date, eloDelta: delta, rating, result, originalResult,
      clock: dateText.match(/\d{1,2}:\d{2}\b/)?.[0],
      mapName: cellText(row, columns.map) || api?.mapRaw?.replace(/^de_/i, ''),
      kills: kda ? +kda[1] : api?.kills, deaths: kda ? +kda[2] : api?.deaths,
      assists: kda ? +kda[3] : api?.assists, adr: adr ?? api?.adr,
      rounds: api?.rounds ?? (score ? +score[1] + +score[2] : null),
    };
  }

  function summarize(rows, partial) {
    const totals = [0, 0, 0];
    let kdaCount = 0, ratingCount = 0, ratingSum = 0, ratingEstimated = false;
    let adrCount = 0, adrSum = 0, adrRounds = 0, damage = 0, weightedCount = 0;
    for (const row of rows) {
      const kda = [row.kills, row.deaths, row.assists];
      if (kda.every(Number.isFinite)) {
        kda.forEach((n, index) => { totals[index] += n; });
        kdaCount++;
      }
      const rating = row.rating ?? FX.matchRating(row);
      if (Number.isFinite(rating)) {
        ratingCount++;
        ratingSum += rating;
        ratingEstimated ||= row.rating == null;
      }
      if (Number.isFinite(row.adr)) {
        adrCount++;
        adrSum += row.adr;
        if (row.rounds > 0) {
          weightedCount++;
          adrRounds += row.rounds;
          damage += row.adr * row.rounds;
        }
      }
    }
    const weighted = weightedCount === adrCount;
    const rating = ratingCount ? Number((ratingSum / ratingCount).toFixed(2)) : null;
    const fmt = (value, count, estimated = false) =>
      count ? `${partial || estimated || count < rows.length ? '≈' : ''}${value}` : '—';
    return {
      rating: fmt(rating?.toFixed(2), ratingCount, ratingEstimated),
      ratingTone: rating == null ? null : rating < 0.90 ? 'low' : rating >= 1.30 ? 'high' : 'mid',
      kda: fmt(totals.map((n) => (n / kdaCount).toFixed(1)).join(' / '), kdaCount),
      kd: fmt(totals[1] ? (totals[0] / totals[1]).toFixed(2) : totals[0] ? '∞' : '0.00', kdaCount),
      adr: fmt((weighted ? damage / adrRounds : adrSum / adrCount).toFixed(1), adrCount, !weighted),
    };
  }

  function draw(group, overview) {
    const { row, key, label } = group[0];
    let bar = separators.get(row);
    if (!bar) {
      bar = document.createElement(row.tagName === 'TR' ? 'tr' : 'div');
      bar.dataset.fxMatchDay = '';
      separators.set(row, bar);
    }
    if (!bar.firstElementChild) bar.append(document.createElement(row.tagName === 'TR' ? 'td' : 'div'));
    if (row.tagName === 'TR') bar.firstElementChild.colSpan = row.children.length;
    if (bar.nextElementSibling !== row) row.before(bar);

    const apiRows = state.byDay.get(key);
    const fullDay = !overview && apiRows && (state.full || key !== dayKey(state.oldest)) &&
      group.every((r) => state.byId.has(r.id));
    const visible = new Map(group.map((r) => [r.id, r]));
    const matches = fullDay ? apiRows.map((r) => visible.get(r.matchId.toLowerCase()) || r) : group;
    const known = matches.map((r) => r.eloDelta).filter(Number.isFinite);
    const total = known.reduce((sum, n) => sum + n, 0);
    const partial = (!overview && !fullDay) || known.length < matches.length;
    const value = known.length ? `${partial ? '≈' : ''}${countFormat.format(total)} ELO` : '— ELO';
    const hint = known.length < matches.length ? incomplete : (overview || partial) ? visibleOnly : '';
    const n = matches.length;
    const unit = ru ? (n % 10 === 1 && n % 100 !== 11 ? 'матч' :
      n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 'матча' : 'матчей')
      : n === 1 ? 'match' : 'matches';
    const stats = summarize(matches, !fullDay && !overview);
    const times = [];
    for (const m of matches) {
      if (m.clock) times.push(m.clock.padStart(5, '0'));
      if (m.date) times.push(new Date(m.date).toTimeString().slice(0, 5));
    }
    times.sort();
    const range = times.length ? [...new Set([times[0], times.at(-1)])].join(' – ') + ' · ' : '';
    const now = new Date(), yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const title = key === dayKey(now) ? (ru ? 'Сегодня' : 'Today') :
      key === dayKey(yesterday) ? (ru ? 'Вчера' : 'Yesterday') : label;
    const details = range + n + ' ' + unit;
    const tooltip = (ru ? 'У/С/А ' : 'K/D/A ') + stats.kda + ' · K/D ' + stats.kd + ' · ADR ' + stats.adr;
    const signature = JSON.stringify([title, details, stats.rating, value, hint, tooltip]);
    if (bar.dataset.fxDayValue === signature) return;
    bar.dataset.fxDayValue = signature;
    const strip = document.createElement('div');
    strip.className = 'fx-day-strip';
    strip.title = tooltip;
    function add(tag, text) {
      const el = document.createElement(tag);
      el.textContent = text;
      strip.append(el);
      return el;
    }
    add('strong', title);
    add('span', details);
    add('span', ru ? 'рейтинг' : 'rating').className = 'fx-day-rating-label';
    const badge = add('span', stats.rating);
    badge.dataset.fxDayRating = stats.ratingTone || '';
    badge.style.justifySelf = 'start';
    const numeric = Number(stats.rating.replace('≈', '')) || 0;
    badge.style.setProperty('--fill', Math.max(0, Math.min(100, (numeric - 0.6) * 90)) + '%');
    const elo = add('span', value);
    elo.dataset.fxDayElo = total > 0 ? 'up' : total < 0 ? 'down' : 'flat';
    elo.title = hint;
    bar.firstElementChild.replaceChildren(strip);
  }

  const resultLabels = {
    win: ru ? ['П', 'Победа'] : ['W', 'Win'],
    loss: ru ? ['Л', 'Поражение'] : ['L', 'Loss'],
    draw: ru ? ['Н', 'Ничья'] : ['D', 'Draw'],
  };

  function drawMap(item) {
    const cell = item.row.firstElementChild;
    const name = item.mapName?.trim();
    let poster = cell.querySelector(':scope > .fx-match-poster');
    const previousResult = item.row.querySelector('[data-fx-original-result]');
    if (previousResult && (!name || previousResult !== item.originalResult)) {
      previousResult.removeAttribute('data-fx-original-result');
    }
    if (!name) {
      poster?.remove();
      delete cell.dataset.fxMapName;
      return;
    }
    cell.dataset.fxMapName = name[0].toUpperCase() + name.slice(1);
    const url = posters.get(name.toLowerCase().replace(/\s+/g, ''));
    cell.style.setProperty('--fx-map-art', url ? 'url("' + url + '")' : 'none');
    if (!poster) {
      poster = document.createElement('span');
      poster.className = 'fx-match-poster';
      const badge = document.createElement('span');
      badge.className = 'fx-match-result';
      const label = document.createElement('span');
      label.className = 'fx-match-map-label';
      label.append(document.createElement('strong'), document.createElement('small'));
      poster.append(badge, label);
      cell.append(poster);
    }
    if (item.originalResult) item.originalResult.setAttribute('data-fx-original-result', '');
    const [badge, label] = poster.children;
    const [map, time] = label.children;
    const [letter, resultLabel] = resultLabels[item.result] || ['', ''];
    badge.dataset.result = item.result;
    badge.setAttribute('aria-label', resultLabel);
    if (badge.textContent !== letter) badge.textContent = letter;
    if (map.textContent !== cell.dataset.fxMapName) map.textContent = cell.dataset.fxMapName;
    const clock = item.clock || '';
    if (time.textContent !== clock) time.textContent = clock;
  }

  function scan() {
    const page = location.pathname.match(FXUI.PROFILE_MATCHES);
    const keep = new Set();
    if (page) {
      const tables = new Map();
      for (const item of FXUI.profileMatchRows()) {
        const { row } = item;
        if (!tables.has(row.parentElement)) tables.set(row.parentElement, []);
        tables.get(row.parentElement).push(item);
      }
      if (tables.size) {
        let nick = page[1];
        try { nick = decodeURIComponent(nick); } catch { /* malformed profile URL */ }
        const game = page[2]?.toLowerCase() || 'cs2';
        const overview = FXUI.PROFILE_OVERVIEW.test(location.pathname);
        load(`${nick.toLowerCase()}/${game}`, nick, game);
        for (const table of tables.values()) {
          const header = FXUI.profileMatchHeader(table[0].row);
          if (overview) addRecentStats(header, table);
          const rows = table.map(({ row, id }) => readRow(row, id, findColumns(header, row))).filter(Boolean);
          for (const item of rows) drawMap(item);
          const knownDates = new Map();
          for (const item of rows) {
            if (item.raw && item.date) knownDates.set(item.raw, item.date);
          }
          const groups = [];
          for (const item of rows) {
            const date = item.date || knownDates.get(item.raw);
            item.key = date ? dayKey(date) : item.raw;
            item.label = date ? dateFormat.format(date) : item.raw;
            let group = groups[groups.length - 1];
            if (!group || group[0].key !== item.key) groups.push(group = []);
            group.push(item);
          }
          groups.forEach((group) => { keep.add(group[0].row); draw(group, overview); });
        }
      }
    }
    for (const [row, bar] of separators) {
      if (keep.has(row)) continue;
      bar.remove();
      separators.delete(row);
    }
  }

  const schedule = FXSched(scan, 300, 1000);
  new MutationObserver((changes) => {
    if (changes.some((change) => !(change.target.nodeType === Node.ELEMENT_NODE ? change.target :
      change.target.parentElement)?.closest('[data-fx-match-day]') &&
      !(change.type === 'childList' && [...change.addedNodes, ...change.removedNodes].every(
        (node) => node.nodeType === Node.ELEMENT_NODE && node.hasAttribute('data-fx-match-day'),
      )))) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  setInterval(schedule, 5_000);
  schedule();
})();
