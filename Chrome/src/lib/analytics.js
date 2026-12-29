// FACEIT X — analytics core. Pure functions, shared by the content script and the popup.
(function (root) {
  'use strict';

  const num = (v) => {
    if (v == null || v === '') return null;
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const avg = (arr) => {
    const a = arr.filter((x) => x != null && Number.isFinite(x));
    return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  };
  const sum = (arr) => arr.reduce((s, x) => s + (Number.isFinite(x) ? x : 0), 0);
  const logistic = (x) => 1 / (1 + Math.exp(-x));
  const logit = (p) => { p = clamp(p, 0.001, 0.999); return Math.log(p / (1 - p)); };
  const normMap = (s) => String(s || '').toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
  const toTime = (v) => {
    if (v == null) return null;
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    const n = Number(v);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  };
  const DAY = 86400000;

  // ---------- Levels (CS2 ELO ranges) ----------
  const LEVELS = [[1, 100], [2, 501], [3, 751], [4, 901], [5, 1051], [6, 1201], [7, 1351], [8, 1531], [9, 1751], [10, 2001]];

  function levelInfo(elo) {
    if (elo == null) return null;
    let level = 1;
    for (const [l, min] of LEVELS) if (elo >= min) level = l;
    const cur = LEVELS[level - 1][1];
    const next = LEVELS[level] ? LEVELS[level][1] : null;
    return {
      level,
      next,
      toNext: next ? next - elo : null,
      progress: next ? clamp((elo - cur) / (next - cur), 0, 1) : 1
    };
  }

  function levelColor(level) {
    if (level == null) return '#8a8a8a';
    if (level <= 1) return '#eeeeee';
    if (level <= 3) return '#1ce400';
    if (level <= 7) return '#ffc800';
    if (level <= 9) return '#ff6309';
    return '#fe1f00';
  }

  // ---------- Performance rating (~1.00 = average FACEIT player) ----------
  function computeRating({ kd, kr, adr }) {
    const parts = [];
    if (kr != null) parts.push([kr / 0.72, 0.35]);
    if (adr != null) parts.push([adr / 78, 0.35]);
    if (kd != null) parts.push([kd, 0.30]);
    if (!parts.length) return null;
    const w = sum(parts.map((p) => p[1]));
    return sum(parts.map(([v, wt]) => v * wt)) / w;
  }

  // ---------- One match's rating on FACEIT's scale ----------
  // HLTV 2.0 without KAST (estimated from survival, kills and assists), pulled towards 1.0 — the same
  // formula as the "≈" estimate on the scoreboard (ratingest.js): off by ~0.07 from FACEIT's own number.
  function matchRating(r) {
    const R = r?.rounds > 0 ? r.rounds : r?.kr > 0 && r.kills > 0 ? r.kills / r.kr : null;
    if (!R || r.kills == null || r.deaths == null || r.adr == null) return null;
    const k = r.kills, d = r.deaths, a = r.assists || 0;
    const kpr = k / R, dpr = d / R, apr = a / R;
    const kast = Math.min(0.95, (R - d + k * 0.35 + a * 0.45) / R);
    const impact = 2.13 * kpr + 0.42 * apr - 0.41;
    const hltv = 0.0073 * kast * 100 + 0.3591 * kpr - 0.5329 * dpr + 0.2372 * impact + 0.0032 * r.adr + 0.1587;
    return Math.max(0.2, 0.41 + 0.66 * hltv);
  }

  // ---------- FX form (0..100): how a player will play in the next matches ----------
  // Fitted on real FACEIT histories (41 players, 860 cuts "30 matches before → the next 10"):
  //  · the best sign of the next matches is the per-match rating with fresh matches weighing more
  //    (a match 10 games ago counts half) — better than a plain 30-match mean or the last 10 alone;
  //  · a run of wins predicts a WORSE next 10: the ELO went up and the lobbies got stronger;
  //  · the trend "last 10 vs before" adds nothing on top.
  // The score is the expected rating of the next ~10 matches: 50 = an ordinary lobby player
  // (≈1.08 by this formula), 15 / 85 = the weakest / strongest 5% of the sample.
  const FORM = { HALF: 10, A: 0.533, B: 0.595, C: -0.194, MID: 1.08, SCALE: 520 };
  function formScore(p) {
    const rows = (p.recentRows || []).slice(0, 30).map((r) => ({ r, v: matchRating(r) })).filter((x) => x.v != null);
    const n = rows.length;
    if (n < 5) return null;
    let sw = 0, sx = 0;
    rows.forEach((x, i) => { const w = Math.pow(0.5, i / FORM.HALF); sw += w; sx += w * x.v; });
    const ew = sx / sw;
    const last = rows.slice(0, 10);
    const wins = last.filter((x) => x.r.win).length;
    const wr = (wins + 1) / (last.length + 2);
    // fitted on 30-match windows: fewer matches → less sure → closer to an ordinary player
    const conf = Math.min(1, (n / (n + 5)) * (35 / 30));
    const pred = FORM.MID + (FORM.A + FORM.B * ew + FORM.C * wr - FORM.MID) * conf;
    const score = Math.round(clamp(50 + (pred - FORM.MID) * FORM.SCALE, 1, 99));
    const grade = score >= 75 ? 'Отличная' : score >= 60 ? 'Хорошая' : score > 40 ? 'Обычная' : score > 25 ? 'Слабая' : 'Плохая';
    const tone = score >= 60 ? 'good' : score <= 40 ? 'bad' : '';
    return { score, grade, tone, pred, ew, n, wins, lastN: last.length, ratings: rows.slice(0, 10).map((x) => x.v), hotStreak: last.length >= 6 && wins / last.length >= 0.7 };
  }

  // ---------- Recent matches (internal stats/time endpoint: i*/c* keys) ----------
  // i1 map, i6 kills, i7 assists, i8 deaths, i12 rounds, c2 K/D, c3 K/R, c4 HS%, c5 own rounds, c10 ADR
  function parseRecent(items) {
    return (items || []).filter((it) => it && it.played !== '0').map((it) => {
      const rounds = num(it.i12), own = num(it.c5), delta = num(it.elo_delta);
      const win = it.i2 && it.teamId ? it.i2 === it.teamId : (delta != null ? delta > 0 : false);
      return {
        matchId: it.matchId || null,
        map: normMap(it.i1),
        mapRaw: it.i1 || '',
        score: own != null && rounds != null ? `${own} / ${rounds - own}` : (it.i18 || ''),
        rounds,
        kills: num(it.i6),
        deaths: num(it.i8),
        assists: num(it.i7),
        kd: num(it.c2),
        kr: num(it.c3),
        adr: num(it.c10),
        hs: num(it.c4),
        win,
        resultKnown: Boolean(it.i2 && it.teamId) || (delta != null && delta !== 0),
        date: toTime(it.date || it.created_at),
        elo: num(it.elo),
        eloDelta: delta
      };
    }).sort((a, b) => (b.date || 0) - (a.date || 0));
  }
  function summarize(rows) {
    const n = rows.length;
    if (!n) return { n: 0, form: [], perMap: {}, streak: 0 };
    const kills = sum(rows.map((r) => r.kills));
    const deaths = sum(rows.map((r) => r.deaths));
    const wins = rows.filter((r) => r.win).length;
    const kd = deaths ? kills / deaths : (kills || null);
    const kr = avg(rows.map((r) => r.kr));
    const adr = avg(rows.map((r) => r.adr));
    const hs = avg(rows.map((r) => r.hs));

    let streak = 0;
    for (const r of rows) { if (r.win === rows[0].win) streak++; else break; }

    const perMap = {};
    for (const r of rows) {
      if (!r.map) continue;
      const m = perMap[r.map] || (perMap[r.map] = { n: 0, wins: 0, kills: 0, deaths: 0 });
      m.n++; m.wins += r.win ? 1 : 0; m.kills += r.kills || 0; m.deaths += r.deaths || 0;
    }
    for (const m of Object.values(perMap)) {
      m.wr = m.wins / m.n;
      m.kd = m.deaths ? m.kills / m.deaths : null;
    }

    return {
      n, wins, wr: wins / n, kd, kr, adr, hs,
      avgKills: kills / n,
      avgDeaths: deaths / n,
      avgAssists: sum(rows.map((r) => r.assists)) / n,
      rating: computeRating({ kd, kr, adr }),
      form: rows.slice(0, 10).map((r) => r.win),
      streak: rows[0].win ? streak : -streak,
      perMap,
      lastDate: rows[0].date
    };
  }

  // ---------- ELO outlook helpers ----------
  // standard normal CDF (Abramowitz–Stegun 7.1.26)
  function Phi(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
    return x >= 0 ? (1 + e) / 2 : (1 - e) / 2;
  }
  // chance that a random walk with drift mu and spread sigma per match gains `need` ELO
  // at some point within n matches (first passage of a Brownian motion with drift)
  function reachProb(need, mu, sigma, n) {
    if (need <= 0) return 1;
    const s = sigma * Math.sqrt(n);
    const p = Phi((mu * n - need) / s) + Math.exp(clamp(2 * mu * need / (sigma * sigma), -50, 50)) * Phi((-need - mu * n) / s);
    return clamp(p, 0, 1);
  }

  // ---- ELO pulls back to your real level ----
  // ELO is not a free random walk: once it is above your real strength you lose more often and slide
  // back (and the other way round). Your own skill is a fifth of the team, so the pull is weak:
  // ~1.5% of the gap per match (half of a gap closes in ~45 matches). Model: dE = θ(S − E) + σ·noise.
  const THETA = 0.015;
  const ouMean = (gap, n) => gap * (1 - Math.exp(-THETA * n));                       // expected change after n
  const ouSd = (sigma, n) => sigma * Math.sqrt((1 - Math.exp(-2 * THETA * n)) / (2 * THETA));
  // chance to touch `need` ELO above (or, need < 0, below) the start within n matches — simulated with a
  // fixed seed so the number doesn't jitter between renders
  function reachOU(need, gap, sigma, n, paths = 3000) {
    if (need === 0) return 1;
    let s = 0x9e3779b9 ^ Math.round(need * 7 + gap * 13 + n);
    const rand = () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    let hit = 0;
    for (let i = 0; i < paths; i++) {
      let e = 0;
      for (let k = 0; k < n; k++) {
        e += THETA * (gap - e) + sigma * gauss();
        if (need > 0 ? e >= need : e <= need) { hit++; break; }
      }
    }
    return hit / paths;
  }

  // How ELO moves per match for this player: the spread of the real changes (default ±28).
  function eloSpread(rows) {
    const e = rows.map((r) => r.elo).filter((v) => v != null && Number.isFinite(v));
    const d = [];
    for (let i = 0; i + 1 < e.length; i++) { const x = e[i] - e[i + 1]; if (Math.abs(x) <= 80) d.push(x); }
    if (d.length < 8) return 28;
    const m = avg(d);
    return clamp(Math.sqrt(avg(d.map((x) => (x - m) ** 2))), 15, 45);
  }

  // Honest check on the player's own history: hide the next `horizon` matches, forecast them from the
  // `sample` matches before, compare with what really happened; slide back through the history.
  // Gives: the average error vs. the no-forecast guess "ELO stays the same", a scale for the drift
  // (k: 1 = as is, 0 = ignore), and how wide the range has to be on THIS player's history to hold 8 of 10
  // real outcomes (spread) — ELO comes in streaks, so it often moves more than ±25 per match suggests.
  function formBacktest(rows, sample = 30, horizon = 20, step = 2) {
    const all = (rows || []).filter((r) => r.elo != null);
    const res = [];
    for (let s = 0; s + horizon + sample <= all.length; s += step) {
      const future = all.slice(s, s + horizon), hist = all.slice(s + horizon, s + horizon + sample);
      const base = hist[0].elo, actual = future[0].elo - base;
      const o = formOutlook({ recentRows: hist, elo: base }, horizon, { raw: true });
      if (!o || o.projected == null) continue;
      res.push({ pred: o.projected - base, actual, peak: Math.max(...future.map((r) => r.elo)) - base, gap: o.gap, sigma: o.sigma });
    }
    const n = res.length;
    if (n < 3) return null;
    const mae = avg(res.map((r) => Math.abs(r.actual - r.pred)));
    const mae0 = avg(res.map((r) => Math.abs(r.actual)));
    const spp = sum(res.map((r) => r.pred * r.pred));
    const kFit = spp > 0 ? clamp(sum(res.map((r) => r.actual * r.pred)) / spp, 0, 1.2) : 0;
    // windows overlap, so trust the fit only gradually
    const k = Math.round((1 + (kFit - 1) * n / (n + 6)) * 100) / 100;
    const resid = res.map((r) => r.actual - k * r.pred);
    const maeK = avg(resid.map(Math.abs));
    // the range that held 8 of 10 real outcomes here, and how much more the ELO moved than the model's luck
    const abs = resid.map(Math.abs).sort((a, b) => a - b);
    const spread = abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.8))];
    const rms = Math.sqrt(avg(resid.map((x) => x * x)));
    const sigmaK = clamp(rms / avg(res.map((r) => ouSd(r.sigma, horizon))), 0.8, 2);
    const pHit = avg(res.map((r) => reachOU(UP, k * r.gap, r.sigma * sigmaK, horizon, 600)));
    return { n, mae, mae0, maeK, k, spread: Math.round(spread), sigmaK, betterK: maeK < mae0 - 1, better: mae < mae0,
      up: UP, pHit, hitRate: res.filter((r) => r.peak >= UP).length / n };
  }
  const UP = 60; // "climb +60 ELO within 20 matches" — the event used to check the chances

  // ---------- ELO outlook: where the ELO is likely to be in ~20 matches ----------
  // One engine for everything: the FX form (formScore) — the rating we expect from the player next —
  // gives the win chance (one player is a fifth of the team: +0.10 rating ≈ +5.5% wins), the win chance
  // gives ELO per match, and ELO also slides back towards the real level (THETA). Luck rules 20 matches,
  // so the range matters more than the point; the check on the player's own history (formBacktest) widens
  // it to what really happened there and tones the drift down if it didn't come true (opts.k).
  const wrOfForm = (pred) => clamp(0.5 + (pred - FORM.MID) * 0.55, 0.3, 0.7);
  function formOutlook(p, horizon = 20, opts = {}) {
    const rows = (opts.rows || p.recentRows || []).filter((r) => r.kd != null || r.adr != null);
    const n = rows.length;
    if (n < 8) return null;
    const fs = formScore({ recentRows: rows });
    if (!fs) return null;
    const expWr = wrOfForm(fs.pred);
    // ELO per win / loss for this player (FACEIT gives ~25, less when the lobbies are uneven)
    const ds = rows.map((r) => r.eloDelta).filter((d) => d != null && Number.isFinite(d) && d !== 0 && Math.abs(d) < 60).map(Math.abs);
    const per = ds.length >= 5 ? clamp(avg(ds), 15, 40) : 25;
    const scale = opts.raw ? 1 : (opts.k ?? 1);
    const drift = (2 * expWr - 1) * per * scale;
    const elo = p.elo ?? rows[0].elo ?? null;
    const gap = clamp(drift / THETA, -400, 400);
    const projected = elo != null ? Math.round(elo + ouMean(gap, horizon)) : null;
    const sigma = eloSpread(rows) * (opts.sigmaK || 1);
    const spread = Math.max(opts.spread || 0, Math.round(1.2816 * ouSd(sigma, horizon)));
    const delta = projected != null && elo != null ? projected - elo : 0;
    const verdict = delta >= 15 ? 'up' : delta <= -15 ? 'down' : 'flat';

    // ELO over the sample, oldest -> newest (the chart), and what it gained
    // with each match behind its point (the chart's hover)
    const pts = rows.slice(0, 30).filter((r) => r.elo != null && Number.isFinite(r.elo)).reverse()
      .map((r) => ({ elo: r.elo, d: r.eloDelta, win: r.win, map: r.mapRaw, score: r.score, date: r.date }));
    // the match history lags behind the profile for a while after a match: the ELO now ends the line,
    // so the forecast starts where the player really is
    if (elo != null && pts.length && Math.round(pts[pts.length - 1].elo) !== Math.round(elo)) {
      pts.push({ elo, d: elo - pts[pts.length - 1].elo });
    }
    const elos = pts.map((x) => x.elo);
    const gained = elos.length >= 5 ? elos[elos.length - 1] - elos[0] : null;

    // next level: the chance to get there (or drop) within 50 matches, with the same drift and luck
    const li = levelInfo(elo);
    let eta = null;
    const W = 50;
    if (!opts.raw && li) {
      if (verdict !== 'down' && li.next) eta = { level: li.level + 1, within: W, p: reachOU(li.toNext, gap, sigma, W) };
      else if (verdict === 'down' && li.level > 1) eta = { level: li.level - 1, within: W, p: reachOU(-(elo - LEVELS[li.level - 1][1] + 1), gap, sigma, W), down: true };
    }

    // the way up, whatever the drift says (the banner on the matchmaking page asks for it)
    const up = !opts.raw && li?.next ? { level: li.level + 1, within: W, p: reachOU(li.toNext, gap, sigma, W), need: li.toNext } : null;

    const f = [];
    const pc = (x) => Math.round(x * 100);
    f.push({ tone: expWr >= 0.52 ? 'good' : expWr <= 0.48 ? 'bad' : 'dim',
      text: `Форма ${fs.score}/100 — ждём ~${pc(expWr)}% побед в ближайших матчах` });
    if (gained != null) f.push({ tone: 'dim', text: `ELO за последние ${elos.length} матчей: ${gained > 0 ? '+' : ''}${Math.round(gained)} — уже в прошлом, на прогноз не влияет` });
    if ((opts.sigmaK || 1) >= 1.2) f.push({ tone: 'dim', text: 'Ваш ELO ходит сериями — диапазон шире обычного' });

    return { n, horizon, verdict, drift, delta, projected, low: projected != null ? projected - spread : null, high: projected != null ? projected + spread : null,
      spread, eta, up, sigma, scale, gap, expWr, per, fs, elos, pts, elo, level: li, factors: f };
  }

  // ---------- Lifetime (internal stats endpoint) ----------
  // m1 matches, m2 wins, k5 K/D, k6 win rate %, k8 HS %, k17 ADR; per-map data lives in segment "csgo_map"
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  function parseLifetime(stats) {
    if (!stats) return null;
    const lt = stats.lifetime || {};
    const maps = {};
    for (const seg of stats.segments || []) {
      if (seg._id?.segmentId !== 'csgo_map') continue;
      if (seg._id.gameMode && seg._id.gameMode !== '5v5') continue;
      for (const [name, s] of Object.entries(seg.segments || {})) {
        const key = normMap(name);
        if (!key) continue;
        const prev = maps[key];
        const matches = num(s.m1) || 0, wins = num(s.m2) || 0;
        if (prev) { prev.matches += matches; prev.wins += wins; }
        else maps[key] = { label: cap(String(name).replace(/^de_/, '')), matches, wins, kd: num(s.k5), adr: num(s.k17), img: null };
      }
    }
    for (const m of Object.values(maps)) m.wr = m.matches ? m.wins / m.matches : null;
    const matches = num(lt.m1), wins = num(lt.m2), wr = num(lt.k6);
    return {
      matches, wins,
      wr: wr != null ? wr / 100 : (matches ? wins / matches : null),
      kd: num(lt.k5),
      hs: num(lt.k8),
      adr: num(lt.k17),
      maps,
      deep: parseDeep(lt)
    };
  }
  // CS2's extended lifetime stats come under bare codes. Read off a real profile by matching totals and
  // rates (2026-10-24): m20 rounds, m21 kills, m22/m23 entry wins/attempts (k18 = success, k19 = per
  // round), m25/m26 and m27/m28 the two clutch kinds (wins/attempts; 1v1 and 1v2 — summed, so which is
  // which doesn't matter), m29 enemies flashed (k22 per round), m30/m31 flash successes/flashes (k23),
  // m32 utility damage, m33/m34 utility thrown/successful (k27), m24 sniper kills (k43 = share of kills),
  // m35 matches with these stats. EXT reads them by English names that this response doesn't have.
  function parseDeep(lt) {
    const m = (k) => num(lt[k]) || 0;
    const xm = m('m35'), rounds = m('m20');
    if (!xm || !rounds) return null;
    const cw = m('m25') + m('m27'), cn = m('m26') + m('m28');
    return {
      xm, rounds,
      entryN: m('m23'), entry: m('m23') ? m('m22') / m('m23') : null,
      clutchN: cn, clutch: cn ? cw / cn : null,
      flashed: m('m29') / rounds,
      flashOk: m('m31') ? m('m30') / m('m31') : null,
      util: m('m32') / rounds,
      awp: m('m21') ? m('m24') / m('m21') : null
    };
  }

  // ---------- Player model ----------
  // info: normalized profile from FXApi, stats: raw lifetime stats, rows: raw stats/time rows
  // FACEIT bans (sheriff endpoint): field names vary, so read them loosely
  function parseBans(list) {
    if (!Array.isArray(list)) return null;
    return list.map((b) => {
      const start = toTime(b.starts_at ?? b.startsAt ?? b.created_at ?? b.createdAt ?? b.start);
      const end = toTime(b.ends_at ?? b.endsAt ?? b.expires_at ?? b.expiresAt ?? b.end);
      return {
        reason: String(b.reason ?? b.reason_text ?? b.type ?? b.ban_type ?? '').replace(/_/g, ' ').trim(),
        start, end,
        active: end == null ? !(b.expired || b.lifted) : end > Date.now()
      };
    });
  }
  // Steam profile (?xml=1, public part): account age, "limited" account, VAC
  function parseSteam(s) {
    if (!s) return null;
    const since = toTime(s.memberSince);
    return {
      private: s.privacy !== 'public',
      ageDays: since ? Math.floor((Date.now() - since) / DAY) : null,
      limited: s.limited === true,
      vac: s.vac === true,
      tradeBan: !!s.tradeBan && s.tradeBan !== 'None'
    };
  }

  function buildPlayer({ info, stats, rows, fallback, bans, steam, role }) {
    const f = fallback || {};
    const elo = info?.elo ?? f.elo ?? null;
    const recentRows = parseRecent(rows);
    const recent = summarize(recentRows);
    const lifetime = parseLifetime(stats);
    const activated = toTime(info?.activatedAt);
    const accountAgeDays = activated ? Math.floor((Date.now() - activated) / DAY) : null;
    const daysSinceLast = recent.lastDate ? Math.floor((Date.now() - recent.lastDate) / DAY) : null;
    const eloHistory = recentRows.filter((r) => r.elo != null).map((r) => ({ elo: r.elo, delta: r.eloDelta, date: r.date, matchId: r.matchId }));

    const p = {
      id: info?.player_id || f.player_id,
      nickname: info?.nickname || f.nickname || '?',
      avatar: info?.avatar || f.avatar || '',
      country: info?.country || '',
      elo,
      level: info?.level ?? f.level ?? levelInfo(elo)?.level ?? null,
      levelInfo: levelInfo(elo),
      accountAgeDays,
      daysSinceLast,
      recent,
      recentRows,
      lifetime,
      eloHistory,
      steamId: info?.steamId || null,
      bans: parseBans(bans),
      steam: parseSteam(steam),
      role: role?.role ? role : null,   // { role: 'awp'|'entry'|'support'|'lurker'|'rifler', label, why[] }
      flags: []
    };
    p.smurf = smurfScore(p);
    p.trend = formTrend(p);
    p.fs = formScore(p);
    p.flags = computeFlags(p);
    return p;
  }

  // ---------- Form trend: the last 10 matches against the player's usual level ----------
  // "Usual" = lifetime stats (30+ matches), else the older part of the recent sample. Both sides are
  // rated from K/D and ADR only (lifetime has no K/R), so the comparison is like for like.
  function formTrend(p) {
    const rows = p.recentRows || [];
    if (rows.length < 6) return null;
    const last = summarize(rows.slice(0, 10));
    const lt = p.lifetime;
    let base, src;
    if (lt?.matches >= 30 && lt.kd != null) { base = lt; src = `за все ${lt.matches} матчей`; }
    else if (rows.length >= 20) { base = summarize(rows.slice(10)); src = `в прошлых ${rows.length - 10} матчах`; }
    else return null;
    const now = computeRating({ kd: last.kd, adr: last.adr }), was = computeRating({ kd: base.kd, adr: base.adr });
    if (now == null || was == null) return null;
    const d = now - was;
    return {
      dir: d >= 0.08 ? 1 : d <= -0.08 ? -1 : 0,
      d, n: last.n, src,
      now: { kd: last.kd, adr: last.adr, hs: last.hs, wr: last.wr },
      was: { kd: base.kd, adr: base.adr, hs: base.hs, wr: base.wr }
    };
  }
  const trendText = (t) => {
    const f = (v, k = 2) => (v == null ? '—' : v.toFixed(k));
    return `последние ${t.n}: K/D ${f(t.now.kd)}, ADR ${f(t.now.adr, 0)} — обычно ${t.src}: K/D ${f(t.was.kd)}, ADR ${f(t.was.adr, 0)}`;
  };

  // ---------- Smurf score (0..100) ----------
  // A smurf is one of two things — nothing else:
  //  1. a NEW account (few matches / weeks old) with stats no newcomer has, climbing fast:
  //     an experienced player who started over;
  //  2. a BOOSTED / shared account: years of ordinary play, then suddenly the last matches are far
  //     above the player's own usual level (green and gold ratings) and the ELO shoots up — somebody
  //     else is playing on it.
  // A strong player whose level has been the same for hundreds of matches (a pro, a high-level regular)
  // is NOT a smurf, however good: an old account never scores on "plays well", only on a sudden jump.
  const ratingOf = (s) => (s ? computeRating({ kd: s.kd, adr: s.adr }) : null);
  const f2 = (v) => (v == null ? '—' : v.toFixed(2));
  function smurfScore(p) {
    const r = p.recent || {}, lt = p.lifetime, lm = lt?.matches, age = p.accountAgeDays, st = p.steam;
    const rows = p.recentRows || [];
    const elos = (p.eloHistory || []).map((x) => x.elo);
    const strong = (r.rating != null && r.rating >= 1.15) || (r.kd != null && r.kd >= 1.3) || (r.adr != null && r.adr >= 90);
    const very = (r.rating != null && r.rating >= 1.3) || (r.kd != null && r.kd >= 1.6);

    // ---- 1. a new account playing like a veteran ----
    let fresh = 0;
    const freshWhy = [];
    const isNew = (lm != null && lm < 200) || (age != null && age < 120);
    if (isNew) {
      // how it plays: all its FACEIT matches if there are enough, else the recent ones
      const own = lm >= 15 && lt?.kd != null ? lt : r.n >= 5 ? r : null;
      const rt = ratingOf(own), kd = own?.kd;
      const tier = rt == null ? 0 : rt >= 1.35 || kd >= 1.6 ? 3 : rt >= 1.2 || kd >= 1.35 ? 2 : rt >= 1.1 || kd >= 1.2 ? 1 : 0;
      // a newcomer who plays like a newcomer is just a newcomer — nothing else counts then
      if (tier) {
        let pts = [0, 4, 12, 22][tier];
        const add = (n, text) => { pts += n; freshWhy.push(text); };
        freshWhy.push(`${tier === 3 ? 'аномально сильная' : 'сильная'} игра для нового аккаунта: K/D ${f2(kd)}, ADR ${own.adr?.toFixed(0) ?? '—'}`);
        if (lm != null) { if (lm < 30) add(30, `всего ${lm} матчей на FACEIT`); else if (lm < 80) add(24, `всего ${lm} матчей на FACEIT`); else if (lm < 130) add(16, `${lm} матчей на FACEIT`); else if (lm < 200) add(8, `${lm} матчей на FACEIT`); }
        // high ELO reached in very few matches: a newcomer climbs, but not that far that fast
        if (p.elo != null && lm != null) { if (p.elo >= 2000 && lm < 200) add(15, `${p.elo} ELO всего за ${lm} матчей`); else if (p.elo >= 1600 && lm < 150) add(12, `${p.elo} ELO всего за ${lm} матчей`); }
        if (age != null) { if (age < 30) add(20, `аккаунту FACEIT ${age} дн.`); else if (age < 60) add(14, `аккаунту FACEIT ${age} дн.`); else if (age < 120) add(8, `аккаунту FACEIT ${Math.round(age / 30)} мес.`); }
        if (elos.length >= 10) {
          const per = (elos[0] - elos[elos.length - 1]) / (elos.length - 1);
          if (per >= 10) add(25, `ELO +${elos[0] - elos[elos.length - 1]} за ${elos.length} матчей`);
          else if (per >= 6) add(15, `ELO +${elos[0] - elos[elos.length - 1]} за ${elos.length} матчей`);
          else if (per >= 3) add(6, `ELO растёт: +${elos[0] - elos[elos.length - 1]} за ${elos.length} матчей`);
        }
        if (own.hs != null && own.hs >= 58) add(6, `HS ${Math.round(own.hs)}%`);
        if (st) {
          if (st.ageDays != null) { if (st.ageDays < 180) add(12, `Steam-аккаунту ${st.ageDays} дн.`); else if (st.ageDays < 365) add(6, `Steam-аккаунту ${Math.round(st.ageDays / 30)} мес.`); }
          if (st.limited) add(12, 'Steam ограничен (не потрачено $5)');
          if (st.private) add(4, 'профиль Steam скрыт');
        }
        fresh = pts * [0, 0.45, 0.8, 1][tier];
      }
    }

    // ---- 2. a boosted / shared account: a sudden jump above its own usual level ----
    // The usual level = all its FACEIT matches (an old account has hundreds). The jump must be recent
    // (the last 10, or the last 20), the matches before it must look like the usual level (so it is a
    // jump, not a player who simply got better over months), the new level must be high in absolute
    // terms (green / gold ratings) and the ELO must climb with it.
    let boost = 0;
    const boostWhy = [];
    if (lm >= 100 && lt?.kd != null && rows.length >= 10) {
      const was = ratingOf(lt);
      for (const w of [10, 20]) {
        if (rows.length < w) continue;
        const cur = summarize(rows.slice(0, w)), before = rows.length >= w + 10 ? summarize(rows.slice(w, w + 20)) : null;
        const now = ratingOf(cur), prev = ratingOf(before);
        if (now == null || was == null) continue;
        const gap = now - was;
        const gain = elos.length > w ? elos[0] - elos[w] : null;
        const sudden = prev == null || prev - was < 0.15;   // before the jump it played as usual
        if (gap < 0.3 || now < 1.2 || !sudden || (gain != null && gain < 60)) continue;
        let pts = 30 + Math.min(40, (gap - 0.3) * 100);
        if (now >= 1.5 || cur.kd >= 1.8) pts += 10;
        if (gain != null && gain >= w * 12) pts += 15; else if (gain != null && gain >= w * 7) pts += 8;
        if (pts > boost) {
          boost = pts;
          boostWhy.length = 0;
          boostWhy.push(`последние ${cur.n}: K/D ${f2(cur.kd)}, ADR ${cur.adr?.toFixed(0) ?? '—'} — а обычно за ${lm} матчей K/D ${f2(lt.kd)}, ADR ${lt.adr?.toFixed(0) ?? '—'}: как будто играет другой, намного более сильный игрок`);
          if (prev != null) boostWhy.push(`до этого играл как обычно (K/D ${f2(before.kd)})`);
          if (gain != null) boostWhy.push(`ELO ${gain >= 0 ? '+' : ''}${gain} за ${w} матчей`);
        }
      }
    }

    const score = Math.round(clamp(Math.max(fresh, boost), 0, 100));
    const why = boost >= fresh ? boostWhy : freshWhy;
    return { score, why, strong, very, jump: boost > 0 && boost >= fresh, kind: !score ? null : boost >= fresh ? 'boost' : 'new' };
  }

  function computeFlags(p) {
    const f = [];
    const r = p.recent;
    const lm = p.lifetime?.matches;
    const ban = (p.bans || []).find((b) => b.active) || (p.bans || []).find((b) => b.start && Date.now() - b.start < 365 * DAY);
    if (ban) f.push({ key: 'ban', label: ban.active ? 'Бан FACEIT' : 'Был бан', tone: 'bad', hint: `${ban.reason || 'бан'}${ban.start ? ` · ${new Date(ban.start).toLocaleDateString('ru-RU')}` : ''} · всего банов: ${p.bans.length}` });
    if (p.steam?.vac) f.push({ key: 'vac', label: 'VAC-бан', tone: 'bad', hint: 'В Steam есть VAC-бан (может быть и в другой игре)' });
    const sm = p.smurf || smurfScore(p);
    if (sm.score >= 45) {
      // new account — "Смурф"; somebody else playing on an old one — "Буст"
      const name = sm.kind === 'boost' ? 'Буст' : 'Смурф';
      f.push({ key: 'smurf', label: `${name}${sm.score >= 70 ? '' : '?'} ${sm.score}%`, tone: 'bad', hint: sm.why.join(' · ') });
    }
    const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
    const t = p.trend;
    if (t?.dir > 0) f.push({ key: 'formup', label: '▲ В форме', tone: 'good', hint: trendText(t) });
    if (t?.dir < 0) f.push({ key: 'formdown', label: '▼ Спад', tone: 'warn', hint: trendText(t) });
    if (r.streak <= -4) f.push({ key: 'tilt', label: `${-r.streak} ${plural(-r.streak, 'поражение', 'поражения', 'поражений')} подряд`, tone: 'warn', hint: `Проиграл ${-r.streak} подряд` });
    if (r.streak >= 4) f.push({ key: 'hot', label: `${r.streak} ${plural(r.streak, 'победа', 'победы', 'побед')} подряд`, tone: 'good', hint: `Выиграл ${r.streak} подряд` });
    if (r.n >= 5 && r.kd != null && r.kd >= 1.4) f.push({ key: 'carry', label: 'Керри', tone: 'good', hint: `K/D ${r.kd.toFixed(2)} за ${r.n} матчей` });
    if (p.daysSinceLast != null && p.daysSinceLast >= 30) f.push({ key: 'inactive', label: 'Не играл ' + p.daysSinceLast + ' дн.', tone: 'warn', hint: 'Может быть «ржавым»' });
    if (lm != null && lm < 30 && sm.score < 45) f.push({ key: 'new', label: 'Новичок', tone: 'warn', hint: `Всего ${lm} матчей на FACEIT` });
    return f;
  }

  // ---------- Maps ----------
  const PRIOR = 8; // pseudo-matches at 50% — stops 3/3 on a map from looking like 100%

  function playerMapScore(p, mapKey) {
    const lm = p.lifetime?.maps?.[mapKey];
    const rm = p.recent?.perMap?.[mapKey];
    const m = lm?.matches || 0, w = lm?.wins || 0;
    const rn = rm?.n || 0, rw = rm?.wins || 0;
    // recent matches are already inside lifetime; adding them twice more = recency weight x3
    const wr = (w + 2 * rw + PRIOR * 0.5) / (m + 2 * rn + PRIOR);
    return { wr, rawWr: m ? w / m : null, matches: m, recent: rn, kd: rm?.kd ?? lm?.kd ?? null };
  }

  function teamMapScore(team, mapKey) {
    const s = team.map((p) => playerMapScore(p, mapKey));
    return {
      wr: avg(s.map((x) => x.wr)),
      rawWr: avg(s.map((x) => x.rawWr)),
      matches: sum(s.map((x) => x.matches)),
      exp: avg(s.map((x) => Math.min(x.matches, 100) / 100)),
      kd: avg(s.map((x) => x.kd)),
      unplayed: s.filter((x) => x.matches < 5).length
    };
  }

  function mapAdvantage(A, B, mapKey) {
    const a = teamMapScore(A, mapKey), b = teamMapScore(B, mapKey);
    const adv = (a.wr - b.wr) + 0.06 * (a.exp - b.exp);
    return { map: mapKey, a, b, adv, p: logistic(adv * 8) };
  }

  function mapAdvisor(A, B, pool) {
    const rows = pool.map((m) => ({ ...mapAdvantage(A, B, m.key), label: m.label, img: m.img }));
    rows.sort((x, y) => y.adv - x.adv);
    rows.forEach((r, i) => {
      if (i < 2 && r.adv > 0.01) r.tag = { label: 'Пик', tone: 'good' };
      else if (i >= rows.length - 2 && r.adv < -0.01) r.tag = { label: 'Бан', tone: 'bad' };
    });
    return rows;
  }

  // ---------- Forecast ----------
  // Each player gets an "effective ELO": FACEIT ELO plus what the recent games say on top of it.
  // Matchmaking pairs equal ELO, so a 1.00 rating and ~50% wins are exactly what the ELO predicts;
  // anything above means the player is stronger than the number (smurf, improving), below — weaker
  // (tilt, rust). Those edges are shrunk toward zero when they rest on few matches. Team strength is
  // the mean effective ELO, the gap goes through the ELO formula, and the map adds a small term.
  // Evidence is summed in logit space (not averaged), each term with its own weight (`EXACT` below).
  const ELO_PER_LOGIT = 400 / Math.LN10; // ≈174 ELO = 1 logit, the ELO formula's own scale
  const ELO_PER_RATING = 1000;           // +0.10 rating sustained over many games ≈ +100 ELO of real strength

  function playerEdge(p) {
    const r = p.recent || {}, n = r.n || 0;
    const shrink = n / (n + 12); // 30 matches → 0.71, 5 matches → 0.29
    const perfRaw = r.rating != null ? (r.rating - 1) * ELO_PER_RATING * shrink : 0;
    const perf = clamp(perfRaw, -220, 260);
    // the form term: the rating against the player's OWN usual one (lifetime), not against 1.00 — a support
    // who always sits at 0.90 at a steady ELO is not "below his ELO", only a change from his usual is form.
    // Both sides as FACEIT averages them (K/D and ADR per match); the fewer lifetime matches, the more it
    // leans on 1.00 (a new account has no usual yet)
    let own = r.rating != null ? r.rating - 1 : 0;
    const lt = p.lifetime, rows = p.recentRows || [];
    const nowR = rows.length ? computeRating({ kd: avg(rows.map((x) => x.kd)), adr: avg(rows.map((x) => x.adr)) }) : null;
    const lifeR = lt?.kd != null && lt?.adr != null ? computeRating({ kd: lt.kd, adr: lt.adr }) : null;
    if (nowR != null && lifeR != null && lt.matches) {
      const trust = lt.matches / (lt.matches + 100); // 100 matches → half, 900 → 0.9
      own = trust * (nowR - lifeR) + (1 - trust) * own;
    }
    const perfOwn = clamp(own * ELO_PER_RATING * shrink, -220, 260);
    // A smurf / booster is far stronger than the ELO says, and the 30-match mix hides it (a boost is
    // only the last 10-20 matches; a fresh account's ELO hasn't caught up yet). Their real level —
    // the new account's own stats, or the boosted matches — counts on top, scaled by how sure we are.
    // All of a flagged player's strength goes into this one term, not split with "form": the form term
    // carries every player's small ups and downs and its weight was low (0.18 in an early model),
    // which made a 1.80 K/D smurf worth −3% — the smurf term keeps its own weight (≈1)
    let smurf = 0, perfForm = perfOwn;
    const sm = p.smurf;
    if (sm?.score >= 45) {
      const rows = p.recentRows || [];
      const lvl = sm.kind === 'boost' ? summarize(rows.slice(0, 10)) : (p.lifetime?.matches >= 15 && p.lifetime?.kd != null ? p.lifetime : r);
      const real = computeRating({ kd: lvl?.kd, adr: lvl?.adr });
      if (real != null) {
        smurf = Math.max(clamp((real - 1) * ELO_PER_RATING, 0, 450) * (sm.score / 100), Math.max(0, perf));
        perfForm = Math.min(0, perfOwn);
      }
    }
    // in form / slumping: the last 10 matches against the player's own usual level (▲ / ▼ flags)
    const t = p.trend;
    const hot = t ? clamp(t.d * 250 * (t.n / (t.n + 4)), -70, 70) : 0;
    let wr = 0;
    if (n) {
      const w = clamp((r.wins + 1) / (n + 2), 0.05, 0.95); // Laplace: 3/3 is not 100%
      wr = clamp(logit(w) * ELO_PER_LOGIT * 0.35 * shrink, -60, 60);
    }
    // momentum: an ELO that keeps climbing is still behind the player's real level (and vice versa)
    const el = (p.eloHistory || []).map((x) => x.elo);
    const trend = el.length >= 8 ? clamp(((el[0] - el[el.length - 1]) / (el.length - 1)) * 4 * shrink, -40, 60) : 0;
    const rust = p.daysSinceLast != null && p.daysSinceLast >= 21 ? -Math.min(40, p.daysSinceLast) : 0;
    const form = perfForm + wr + trend + rust;
    return { perf: perfForm, wr, trend, rust, smurf, hot, form, total: form + smurf + hot, known: n >= 5 };
  }

  // More of the model's terms, per player (in ELO, like the edges above):
  //  · day — today: K/D and K/D/A in the matches of the last 24 h against the player's last 30 (tilt, warm-up)
  //  · under — a lifetime rating above what the ELO says (a climbing account, a quiet smurf)
  //  · mapkd — K/D on this map against the player's own lifetime K/D (tried once on a leaky history: again)
  const kdaOf = (r) => (r.kills != null && r.deaths != null ? (r.kills + (r.assists || 0)) / Math.max(1, r.deaths) : null);
  function playerExtra(p, mapKey) {
    const rows = p.recentRows || [], at = p.at || Date.now();
    const today = rows.filter((r) => r.date && at - r.date < DAY && r.date < at);
    const norm = rows.slice(0, 30);
    let day = 0;
    const kdN = avg(norm.map((r) => r.kd)), kdaN = avg(norm.map(kdaOf));
    if (today.length && kdN > 0 && kdaN > 0) {
      const rel = 0.5 * (avg(today.map((r) => r.kd)) / kdN - 1) + 0.5 * (avg(today.map(kdaOf)) / kdaN - 1);
      if (Number.isFinite(rel)) day = clamp(rel, -0.4, 0.4) * 300 * (today.length / (today.length + 3));
    }
    const lt = p.lifetime;
    let under = 0;
    const lifeR = lt?.kd != null && lt?.adr != null ? computeRating({ kd: lt.kd, adr: lt.adr }) : null;
    if (lifeR != null && lt.matches) under = clamp(lifeR - 1, -0.3, 0.4) * ELO_PER_RATING * (lt.matches / (lt.matches + 100));
    let mapkd = 0;
    const lm = mapKey && lt?.maps?.[mapKey];
    if (lm?.kd > 0 && lt?.kd > 0 && lm.matches) mapkd = clamp(lm.kd / lt.kd - 1, -0.4, 0.4) * 300 * (lm.matches / (lm.matches + 20));
    // 2026-10-25, the user's own idea of the best model: how well the player plays in ABSOLUTE terms (not
    // against his usual) — d24: the last 24 h (average kills per round, K/D, ADR), r30: the last 30 matches
    const r24 = perfOf(today), r30 = perfOf(norm);
    const d24 = r24 != null ? clamp(r24 - 1, -0.4, 0.5) * ELO_PER_RATING * (today.length / (today.length + 3)) : 0;
    const p30 = r30 != null ? clamp(r30 - 1, -0.3, 0.4) * ELO_PER_RATING * (norm.length / (norm.length + 12)) : 0;
    // tilt (2026-10-26, the user's idea): losses in a row in the session right before the match (no gap over
    // SESSION_GAP, the last one within it of the match) — from the second on, 20 ELO each, 6 and more as 6
    let lost = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], prev = i ? rows[i - 1].date : at;
      if (!r.date || r.win || prev - r.date > SESSION_GAP || r.date >= at) break;
      lost++;
    }
    const tilt = lost >= 2 ? -20 * Math.min(lost, 6) : 0;
    return { day, under, mapkd, d24, r30: p30, tilt, lost };
  }
  // EXT's (3.3.8) own win chance, rebuilt from its formula (the model weighs it as one more term):
  // a player is kills per match 35 %, K/D 40 %, ADR 25 % (its deep-stat extras read field names FACEIT
  // doesn't return — always 0 there, so left out), then its map blend, ELO/1500, streak and win-rate factors;
  // a team is the mean, damped when its ELOs are spread out; 50 + 1.4 × (share − 50), 5..95, whole percent.
  // Battery, "perf" and roles (its own data) are left out. In logits, as the "ext" term.
  // one player's EXT score (null without matches); the popup's "why" details show it per player
  function extOne(p, mapKey) {
    const rows = (p.recentRows || []).slice(0, 30);
    if (!rows.length) return null;
    const k = sum(rows.map((x) => x.kills)), d = sum(rows.map((x) => x.deaths));
    const r = clamp(d ? k / d : k || 0, 0.3, 1.3), a = clamp(avg(rows.map((x) => x.adr)) ?? 20, 20, 120), avgK = avg(rows.map((x) => x.kills)) ?? 0;
    let o = (0.35 * Math.min(Math.pow(Math.min(2, avgK / 30) / 0.75, 1.1), 1) + 0.4 * Math.pow(Math.min(r / 1.1, 1.3), 1.3) + 0.25 * Math.pow(Math.min(a / 85, 1.2), 1.15))
      * (r > 0.7 ? 1 : Math.pow(Math.max(0.4, 1 - 1.2 * (0.7 - r)), 1.1)) * 100 * 0.55;
    const lm = mapKey && p.lifetime?.maps?.[mapKey];
    if (lm?.matches >= 5 && lm.wr != null) o = 0.8 * o + 0.2 * (lm.wr * 60 + 40 * Math.min(1.3, Math.max(0.3, lm.kd || 0)));
    o *= clamp((p.elo || 1000) / 1500, 0.5, 1.5);
    let run = 0;
    for (const x of rows) { if (x.win === rows[0].win) run++; else break; }
    if (run >= 2) o *= rows[0].win ? Math.min(1.2, 1 + 0.15 * (1 - Math.exp(-0.2 * run))) : Math.max(0.7, 1 - 0.25 * (1 - Math.exp(-0.18 * run)));
    const wr = (rows.filter((x) => x.win).length / rows.length) * 100;
    if (wr > 0) o *= clamp(wr / 50, 0.85, 1.15);
    return Math.max(0, o);
  }
  function extTeam(T, mapKey) {
    const os = T.map((p) => extOne(p, mapKey)).filter((o) => o != null);
    if (!os.length) return null;
    const elos = T.map((p) => p.elo || 1000), m = sum(elos) / elos.length;
    const sd = Math.sqrt(sum(elos.map((e) => (e - m) * (e - m))) / elos.length);
    return (sum(os) / os.length) * (sd > 600 ? 0.93 : sd > 400 ? 0.97 : 1);
  }
  function extLogit(A, B, mapKey) {
    const a = extTeam(A, mapKey), b = extTeam(B, mapKey);
    if (a == null || b == null || a + b <= 0) return 0;
    const pct = clamp(Math.round(50 + 1.4 * ((a / (a + b)) * 100 - 50)), 5, 95);
    return logit(pct / 100);
  }
  // a stretch of matches as one rating: kills per round, K/D and ADR (FACEIT-scale, 1.00 = average)
  function perfOf(rs) {
    if (!rs.length) return null;
    const k = sum(rs.map((r) => r.kills)), rd = sum(rs.map((r) => r.rounds));
    return computeRating({ kd: avg(rs.map((r) => r.kd)), kr: rd > 0 ? k / rd : null, adr: avg(rs.map((r) => r.adr)) });
  }
  // Deep stats and the line-up. Per team, in ELO: the mean over the players who have the stats (fewer than
  // three — no term), so a constant offset cancels between the teams and only the gap counts.
  //  · entry — opening duels won;  · clutch — 1v1 / 1v2 won;  · util — utility damage per round;
  //  · flash — enemies flashed per round;  · awp — a team with an AWPer (≥ 20 % of kills with the sniper)
  const DEEP = {
    entry: (d) => (d.entryN >= 30 ? d.entry * 400 * (d.entryN / (d.entryN + 150)) : null),
    clutch: (d) => (d.clutchN >= 15 ? d.clutch * 300 * (d.clutchN / (d.clutchN + 60)) : null),
    util: (d) => (d.xm >= 10 ? d.util * 8 : null),
    flash: (d) => (d.xm >= 10 ? d.flashed * 150 : null)
  };
  function teamDeep(T) {
    const out = {};
    for (const [key, f] of Object.entries(DEEP)) {
      const vs = T.map((p) => (p.lifetime?.deep ? f(p.lifetime.deep) : null)).filter((v) => v != null && Number.isFinite(v));
      out[key] = vs.length >= 3 ? avg(vs) : null;
    }
    out.awp = T.some((p) => p.lifetime?.deep?.xm >= 30 && p.lifetime.deep.awp >= 0.2) ? 25 : 0;
    return out;
  }
  const EXTRA = ['day', 'under', 'mapkd', 'entry', 'clutch', 'util', 'flash', 'awp', 'top', 'spread', 'd24', 'r30', 'ext', 'tilt'];
  const EXTRA_LABEL = { day: 'Форма за сегодня', under: 'Сильнее своего ELO', mapkd: 'K/D на карте', entry: 'Энтри',
    clutch: 'Клатчи', util: 'Урон гранатами', flash: 'Флешки', awp: 'AWP в составе',
    top: 'Лучший игрок', spread: 'Ровность состава', d24: 'Игра за 24 часа', r30: 'Игра за 30 матчей', ext: 'Прогноз EXT', tilt: 'Тильт после поражений' };

  // «Точная» — the model, fixed for good (2026-11-06). Learned on the FACEIT X server from 43 893 finished
  // matches; on later matches it wasn't fitted on it called 58.7 % of them, ahead of every other model tried.
  // Each term [w, v]: its weight at a lobby averaging c thousand ELO is w, and it leans with the lobby's
  // level — weight = w + v · (lobby ELO / 1000 − c). Some weights are below zero: with the other terms
  // in, that term counts the other way.
  const EXACT_C = 1.8;
  const EXACT = {
    elo: [0.4794, -0.1426], own: [-1.5782, 0.1336], hot: [0.5738, 0.1437], smurf: [-0.004, -0.0472],
    party: [0.5211, 0.2715], weak: [0.2013, -0.3111], star: [-0.022, 0.3889], map: [1.2851, 0.3891],
    day: [-0.7127, -0.0575], under: [-0.9438, 0.4302], mapkd: [1.3496, -0.0652], entry: [-0.6732, -1.1954],
    clutch: [0.5625, 0.1364], util: [0.7966, -0.2553], flash: [0.4473, 0.2886], awp: [-0.3091, 0.3557],
    top: [-0.003, 0.0599], spread: [-0.0331, 0.1485], d24: [0.7338, -0.2838], r30: [2.1543, 0.1237],
    ext: [0.0311, -0.1652], tilt: [-0.0978, 0.0749]
  };

  // Party (premade) bonus in ELO: people who queue together communicate and trade better.
  // A rough, deliberately small estimate — its weight in `EXACT` scales it.
  const PARTY_ELO = { 2: 8, 3: 16, 4: 24, 5: 32 };
  const partyBonus = (groups) => sum((groups || []).map((g) => PARTY_ELO[Math.min(5, g.players.length)] || 0));

  // Lobby leader: a player far above the lobby's average ELO carries a weak lobby further than the
  // team's mean ELO shows — the mean is linear and can't tell a 1700 among 1500s from five 1540s (and a
  // star's usual K/D was earned among his own, stronger, level). Only the part above STAR_FROM counts, and
  // it is the one place the lobby's level enters a term (the weights lean with it too, see `EXACT`).
  const STAR_FROM = 60, STAR_K = 0.5;

  function teamStrength(T, groups, lobby) {
    const known = avg(T.map((p) => p.elo));
    const rows = T.map((p) => ({ elo: p.elo ?? known, edge: playerEdge(p) }));
    const effs = rows.filter((x) => x.elo != null).map((x) => x.elo + x.edge.total);
    const eff = avg(effs);
    // weak link: in CS the weakest player gets hunted — the team is a bit worse than its mean
    // (measured from the median, so one strong player — a smurf — doesn't count as a "weak" rest)
    const med = effs.length ? effs.slice().sort((x, y) => x - y)[Math.floor(effs.length / 2)] : 0;
    const weak = effs.length >= 3 ? Math.max(-60, -0.1 * (med - Math.min(...effs))) : 0;
    const star = lobby != null ? avg(T.map((p) => (p.elo != null ? STAR_K * clamp(p.elo - lobby - STAR_FROM, 0, 400) : 0))) || 0 : 0;
    // how far the team's best player stands above its own average, and how uneven the five are — one carry
    // and four weak players play differently from five equal ones. The term "spread" is turned so that the
    // MORE EVEN team gets the plus
    const top = effs.length >= 3 ? clamp(Math.max(...effs) - eff, 0, 500) : 0;
    const spread = effs.length >= 3 ? clamp(Math.sqrt(avg(effs.map((e) => (e - eff) * (e - eff)))), 0, 400) : 0;
    return {
      elo: known, eff, star, top, spread,
      form: avg(rows.map((x) => x.edge.form)) || 0,
      smurf: avg(rows.map((x) => x.edge.smurf)) || 0,
      hot: avg(rows.map((x) => x.edge.hot)) || 0,
      weak,
      party: partyBonus(groups),
      known: rows.filter((x) => x.edge.known).length / (rows.length || 1)
    };
  }

  function forecast(A, B, mapKey, opts = {}) {
    const lobby = avg([...A, ...B].map((p) => p.elo));
    const sa = teamStrength(A, opts.stacksA, lobby), sb = teamStrength(B, opts.stacksB, lobby);
    const eloA = sa.elo, eloB = sb.elo;
    const eElo = eloA != null && eloB != null ? 1 / (1 + Math.pow(10, (eloB - eloA) / 400)) : 0.5;

    const terms = [
      { key: 'elo', label: 'ELO команд', x: eloA != null && eloB != null ? (eloA - eloB) / ELO_PER_LOGIT : 0 },
      // "own" — the form against each player's own usual level
      { key: 'own', label: 'Форма к своей норме', x: (sa.form - sb.form) / ELO_PER_LOGIT }
    ];
    if (Math.abs(sa.hot - sb.hot) >= 3) terms.push({ key: 'hot', label: 'Последние 10 матчей', x: (sa.hot - sb.hot) / ELO_PER_LOGIT });
    if (sa.smurf || sb.smurf) terms.push({ key: 'smurf', label: 'Смурфы и бусты', x: (sa.smurf - sb.smurf) / ELO_PER_LOGIT });
    if (sa.party || sb.party) terms.push({ key: 'party', label: 'Пати', x: (sa.party - sb.party) / ELO_PER_LOGIT });
    if (Math.abs(sa.weak - sb.weak) >= 5) terms.push({ key: 'weak', label: 'Слабое звено', x: (sa.weak - sb.weak) / ELO_PER_LOGIT });
    if (Math.abs(sa.star - sb.star) >= 3) terms.push({ key: 'star', label: 'Лидер лобби', x: (sa.star - sb.star) / ELO_PER_LOGIT });
    let mapRow = null;
    if (mapKey) {
      mapRow = mapAdvantage(A, B, mapKey);
      terms.push({ key: 'map', label: 'Карта', x: clamp(mapRow.adv * 2.5, -0.4, 0.4) });
    }
    const extraA = A.map((p) => playerExtra(p, mapKey)), extraB = B.map((p) => playerExtra(p, mapKey));
    const deepA = teamDeep(A), deepB = teamDeep(B);
    const gap = (key) => (key === 'ext' ? extLogit(A, B, mapKey) * ELO_PER_LOGIT : key === 'top' ? sa.top - sb.top : key === 'spread' ? sb.spread - sa.spread : key in deepA
      ? (deepA[key] != null && deepB[key] != null ? deepA[key] - deepB[key] : 0)
      : (avg(extraA.map((t) => t[key])) || 0) - (avg(extraB.map((t) => t[key])) || 0));
    for (const key of EXTRA) {
      const x = gap(key) / ELO_PER_LOGIT;
      if (Math.abs(x) > 0.005) terms.push({ key, label: EXTRA_LABEL[key], x });
    }
    // every term's weight at this lobby's level
    const d = lobby > 0 ? Math.round(lobby) / 1000 - EXACT_C : 0;
    const wOf = (k) => (EXACT[k] ? EXACT[k][0] + EXACT[k][1] * d : 0);
    const p = logistic(sum(terms.map((t) => wOf(t.key) * t.x)));

    const rA = avg(A.map((p) => p.recent.rating)), rB = avg(B.map((p) => p.recent.rating));
    const wA = avg(A.map((p) => p.recent.n ? p.recent.wr : null)), wB = avg(B.map((p) => p.recent.n ? p.recent.wr : null));
    return {
      p,
      comps: terms.map((t) => ({ key: t.key, label: t.label, p: logistic(wOf(t.key) * t.x), pp: Math.round((logistic(wOf(t.key) * t.x) - 0.5) * 100) })),
      eloA, eloB, effA: sa.eff, effB: sb.eff, rA, rB, wA, wB, mapRow,
      // share of the 10 players with enough matches to judge their form (the rest ride on ELO alone)
      conf: (sa.known + sb.known) / 2,
      gain: Math.max(1, Math.round(50 * (1 - eElo))),
      loss: Math.max(1, Math.round(50 * eElo))
    };
  }

  // The player as they were right before `matchId`: drop that match and everything after it, ELO
  // before it. Used for finished rooms, so the forecast shown is an honest pre-match one.
  // FACEIT's lifetime numbers are today's: they already hold that match and everything played since —
  // its result too. Taking them as they were means taking those matches back out (all of them are in the
  // history: a match is judged only while it is within its players' recent rows). K/D and ADR are FACEIT's
  // per-match averages, so they come out as averages. Without this the collected matches told the model
  // the answer: "Карта" grew to the 3.7 ceiling on a map win rate that included the match being predicted
  function lifetimeBefore(lt, later) {
    if (!lt || !later.length) return lt;
    const out1 = (n, mean, xs) => {
      const k = xs.filter((v) => v != null);
      return mean != null && n > k.length ? (mean * n - sum(k)) / (n - k.length) : mean;
    };
    const n = lt.matches || 0, k = later.length, w = later.filter((r) => r.win).length;
    const maps = {};
    for (const [key, m] of Object.entries(lt.maps || {})) {
      const on = later.filter((r) => r.map === key);
      const mm = Math.max(0, (m.matches || 0) - on.length), mw = Math.max(0, (m.wins || 0) - on.filter((r) => r.win).length);
      maps[key] = { ...m, matches: mm, wins: Math.min(mw, mm), wr: mm ? Math.min(mw, mm) / mm : null,
        kd: out1(m.matches || 0, m.kd, on.map((r) => r.kd)), adr: out1(m.matches || 0, m.adr, on.map((r) => r.adr)) };
    }
    const mn = Math.max(0, n - k), wn = Math.min(mn, Math.max(0, (lt.wins || 0) - w));
    return { ...lt, deep: null, matches: mn, wins: wn, wr: mn ? wn / mn : null,
      kd: out1(n, lt.kd, later.map((r) => r.kd)), adr: out1(n, lt.adr, later.map((r) => r.adr)), maps };
  }

  function asOf(p, matchId, historicalElo = null) {
    const rows = p.recentRows || [];
    const idx = rows.findIndex((r) => r.matchId === matchId);
    if (idx < 0) return { player: p, row: null };
    const row = rows[idx], before = rows.slice(idx + 1);
    const q = { ...p, recentRows: before, recent: summarize(before), lifetime: lifetimeBefore(p.lifetime, rows.slice(0, idx + 1)) };
    q.at = row.date || null;   // "today" for the day / d24 / tilt terms is the day of that match
    if (p.accountAgeDays != null && row.date) q.accountAgeDays = Math.max(0, p.accountAgeDays - Math.floor((Date.now() - row.date) / DAY));
    const reconstructedElo = row.elo != null && row.eloDelta != null ? row.elo - row.eloDelta : null;
    q.elo = historicalElo >= 100 ? historicalElo : reconstructedElo >= 100 ? reconstructedElo : null;
    q.daysSinceLast = before[0]?.date && row.date ? Math.floor((row.date - before[0].date) / DAY) : null;
    q.eloHistory = before.filter((r) => r.elo != null && r.date && row.date && r.date < row.date)
      .map((r) => ({ elo: r.elo, delta: r.eloDelta, date: r.date, matchId: r.matchId }));
    q.smurf = smurfScore(q);
    q.trend = formTrend(q);
    q.fs = formScore(q);
    q.flags = computeFlags(q);
    return { player: q, row };
  }

  // ---------- Parties ----------
  // Teammates who keep turning up in each other's recent matches on the same side (same match, same
  // result) are almost certainly queueing together. `exclude` is the current match, which every
  // teammate shares by definition. Returns groups of 2+ players and a lookup id → group.
  function stacks(team, exclude, minShared = 3) {
    const hist = team.map((p) => new Map((p.recentRows || []).filter((r) => r.matchId && r.matchId !== exclude).map((r) => [r.matchId, r.win])));
    const parent = team.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const best = team.map(() => 0);
    for (let i = 0; i < team.length; i++) for (let j = i + 1; j < team.length; j++) {
      let n = 0;
      for (const [m, w] of hist[i]) if (hist[j].get(m) === w) n++;
      if (n < minShared) continue;
      parent[find(i)] = find(j);
      best[i] = Math.max(best[i], n); best[j] = Math.max(best[j], n);
    }
    const byRoot = new Map();
    team.forEach((p, i) => { const r = find(i); (byRoot.get(r) || byRoot.set(r, []).get(r)).push(i); });
    const groups = [...byRoot.values()].filter((g) => g.length > 1)
      .map((g) => ({ players: g.map((i) => team[i]), shared: Math.max(...g.map((i) => best[i])) }));
    const of = new Map();
    groups.forEach((g, k) => g.players.forEach((p) => of.set(p.id, { no: k + 1, group: g })));
    return { groups, of };
  }

  // ---------- Sessions, tilt, synergy (the matchmaking page) ----------
  // Today: the matches since local midnight — the same day as "ELO за сегодня" by the avatar.
  // rows: parseRecent (newest first). SESSION_GAP splits the history into sittings for the tilt numbers
  const SESSION_GAP = 2 * 3600e3;
  function session(rows, now = Date.now()) {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const out = (rows || []).filter((x) => x.date && x.date >= start.getTime() && x.date <= now);
    if (!out.length) return null;
    const wins = out.filter((x) => x.win).length;
    let streak = 1;
    while (streak < out.length && out[streak].win === out[0].win) streak++;
    return { rows: out, n: out.length, wins, losses: out.length - wins, elo: sum(out.map((x) => x.eloDelta || 0)), streak: { win: out[0].win, n: streak } };
  }
  // How the player does right after K losses in a row within one session, against his usual win rate:
  // tilt is real for some players and luck for others, their own history tells which.
  function tilt(rows, k = 3) {
    const r = (rows || []).filter((x) => x.date).slice().reverse();   // oldest first
    let lossRun = 0, after = 0, afterWins = 0;
    for (let i = 0; i < r.length; i++) {
      if (i && r[i].date - r[i - 1].date > SESSION_GAP) lossRun = 0;
      if (lossRun >= k) { after++; if (r[i].win) afterWins++; }
      lossRun = r[i].win ? 0 : lossRun + 1;
    }
    const n = r.length, wins = r.filter((x) => x.win).length;
    return { k, n, wr: n ? wins / n : null, after, afterWr: after ? afterWins / after : null };
  }
  // Playing with a friend: the matches you two share (the same match id; the same result = the same team),
  // your win rate in them and in the rest of your matches
  function synergy(mine, theirs) {
    const their = new Map((theirs || []).filter((x) => x.matchId).map((x) => [x.matchId, x.win]));
    let n = 0, wins = 0, vs = 0, restN = 0, restWins = 0;
    for (const x of mine || []) {
      if (!x.matchId) continue;
      const t = their.get(x.matchId);
      if (t === undefined) { restN++; if (x.win) restWins++; continue; }
      if (t !== x.win) { vs++; continue; }
      n++; if (x.win) wins++;
    }
    return { n, wins, wr: n ? wins / n : null, vs, restN, restWr: restN ? restWins / restN : null };
  }

  // The next match, from the player's own history: how he plays (match rating) at this hour, on this day of
  // the week, at this place in a sitting and after a break this long, each against his usual. A bucket of a
  // few matches is mostly luck, so each difference is pulled towards 0 by n / (n + SHRINK); the four together
  // give a score around 50 (= as usual). rows: parseRecent, newest first; 60+ rated matches wanted.
  const NF_SHRINK = 25, NF_MIN = 5;
  function nextForm(rows, now = Date.now()) {
    const r = (rows || []).filter((x) => x.date && x.date <= now).map((x) => ({ x, rt: matchRating(x) }))
      .filter((o) => o.rt != null && Number.isFinite(o.rt));
    if (r.length < 40) return null;
    const base = avg(r.map((o) => o.rt));
    if (!(base > 0)) return null;
    // place in its sitting and the break before it (oldest first, so each match sees the one before)
    const old = r.slice().reverse();
    old.forEach((o, i) => {
      const gap = i ? o.x.date - old[i - 1].x.date : Infinity;
      o.rest = gap;
      o.pos = gap > SESSION_GAP ? 1 : old[i - 1].pos + 1;
    });
    const last = r[0].x.date, gapNow = now - last;
    const posNow = gapNow > SESSION_GAP ? 1 : r[0].pos + 1;
    const restB = (ms) => (ms < 20 * 60e3 ? 0 : ms < 2 * 3600e3 ? 1 : ms < 12 * 3600e3 ? 2 : 3);
    const posB = (p) => (p <= 1 ? 1 : p <= 3 ? 2 : p <= 5 ? 3 : 4);
    const hourOf = (t) => new Date(t).getHours(), dayOf = (t) => new Date(t).getDay();
    const hNow = hourOf(now), dNow = dayOf(now);
    const near = (h) => Math.min(Math.abs(h - hNow), 24 - Math.abs(h - hNow)) <= 1;
    const part = (key, pick) => {
      const in_ = r.filter(pick);
      if (in_.length < NF_MIN) return { key, n: in_.length, pct: null };
      const raw = (avg(in_.map((o) => o.rt)) / base - 1) * 100;
      return { key, n: in_.length, pct: Math.round(raw * in_.length / (in_.length + NF_SHRINK) * 10) / 10 };
    };
    const parts = [
      part('hour', (o) => near(hourOf(o.x.date))),
      part('day', (o) => dayOf(o.x.date) === dNow),
      part('session', (o) => posB(o.pos) === posB(posNow)),
      part('rest', (o) => restB(o.rest) === restB(gapNow))
    ];
    const total = sum(parts.map((p) => p.pct || 0));
    // +10% match rating ≈ 25 points: 75 is a clearly better game than usual, 25 a clearly worse one
    const score = Math.round(clamp(50 + total * 2.5, 5, 95));
    const verdict = score >= 60 ? 'up' : score <= 40 ? 'down' : 'flat';
    return { score, verdict, total, parts, n: r.length, posNow, gapNow };
  }

  root.FX = {
    nextForm,
    session, tilt, synergy,
    stacks,
    num, clamp, avg, sum, normMap, levelInfo, levelColor, computeRating,
    parseRecent, summarize, parseLifetime, buildPlayer, formOutlook, formBacktest, reachProb, reachOU,
    playerMapScore, teamMapScore, mapAdvantage, mapAdvisor, forecast, playerEdge, asOf, smurfScore, formTrend,
    matchRating, formScore, extOne
  };
})(typeof window !== 'undefined' ? window : globalThis);
