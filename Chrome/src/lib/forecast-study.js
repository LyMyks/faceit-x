// Local evaluation of forecasts recorded after the veto and before the match starts.
(function (root) {
  'use strict';

  const prefix = 'fxForecastStudy:1:';
  const beforeStart = /^(CHECK_IN|VOTING|CONFIGURING|READY)$/i;
  const complete = /^FINISHED$/i;
  const minPendingAge = 30 * 60e3;
  const maxPendingAge = 2 * 86400e3;
  const maxMatches = 500;
  const records = new Map();
  const pending = new Set();
  const attempts = new Set();
  const capturing = new Set();
  const historicalGames = new Map();
  const difficultyByRoster = new Map();
  let cachedSummary, loadPromise;

  const key = (kind, id) => prefix + kind + ':' + id;
  const probability = (p) => Number.isFinite(p) && p >= 0 && p <= 1;
  const logit = (p) => {
    p = Math.min(1 - 1e-6, Math.max(1e-6, p));
    return Math.log(p / (1 - p));
  };
  const sigmoid = (z) => 1 / (1 + Math.exp(-z));
  const nextFrame = () => root.dispatchEvent(new Event('fx:forecastStudy'));
  function load() {
    if (!loadPromise) loadPromise = new Promise((done) => {
      try {
        chrome.storage.local.get(null, (values) => {
          if (!chrome.runtime.lastError) {
            for (const [k, v] of Object.entries(values || {})) {
              if (k.startsWith(prefix) && !records.has(k)) records.set(k, v);
            }
          }
          cachedSummary = null;
          done();
          if (records.size) nextFrame();
        });
      } catch { done(); }
    });
    return loadPromise;
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      let changed = false;
      for (const [k, { newValue }] of Object.entries(changes)) {
        if (!k.startsWith(prefix)) continue;
        if (newValue === undefined) records.delete(k);
        else records.set(k, newValue);
        changed = true;
      }
      if (!changed) return;
      cachedSummary = null;
      nextFrame();
    });
  } catch { /* storage unavailable */ }

  function write(k, value) {
    records.set(k, value);
    cachedSummary = null;
    try { chrome.storage.local.set({ [k]: value }, () => void chrome.runtime.lastError); } catch { /* extension reloaded */ }
  }

  function snapshots() {
    const start = prefix + 's:';
    return [...records].filter(([k]) => k.startsWith(start))
      .map(([k, sample]) => ({ id: k.slice(start.length), ...sample }))
      .sort((a, b) => a.t - b.t);
  }

  function prune() {
    const expired = snapshots().slice(0, -maxMatches);
    if (!expired.length) return;
    const keys = expired.flatMap(({ id }) => ['s', 'r', 'x'].map((kind) => key(kind, id)));
    for (const k of keys) records.delete(k);
    try { chrome.storage.local.remove(keys, () => void chrome.runtime.lastError); } catch { /* extension reloaded */ }
  }

  const ids = (team) => (team?.roster || []).map((p) => p.player_id).filter(Boolean).sort();
  const elo = (team) => {
    if (team?.rating > 0) return team.rating;
    const rows = team?.roster || [];
    return rows.length && rows.every((p) => p.elo > 0) ? root.FX.avg(rows.map((p) => p.elo)) : null;
  };

  function faceitProbability(a, b) {
    const pa = a?.winProbability, pb = b?.winProbability;
    if (probability(pa) && probability(pb) && Math.abs(pa + pb - 1) > 0.02) return null;
    if (probability(pa)) return pa;
    return probability(pb) ? 1 - pb : null;
  }

  function teamFromScoreboard(score, roster) {
    return score.teams.find((team) => roster.length === team.players.length && roster.every((id) => team.players.includes(id)));
  }

  async function settle(sample) {
    if (pending.has(sample.id) || records.has(key('r', sample.id))) return;
    pending.add(sample.id);
    try {
      const score = await root.FXApi.matchStats(sample.id);
      if (!score?.winner || records.get(key('s', sample.id))?.t !== sample.t) return;
      // Match phase was fixed at capture. A changed map or roster invalidates the comparison.
      const a = teamFromScoreboard(score, sample.a);
      const b = teamFromScoreboard(score, sample.b);
      const map = root.FX.normMap(score.map);
      if (!a || !b || a.id === b.id || (map && map !== sample.map) || ![a.id, b.id].includes(score.winner)) {
        write(key('r', sample.id), { t: sample.t, invalid: true });
      } else {
        write(key('r', sample.id), { t: sample.t, knownAt: Date.now(), won: Number(score.winner === a.id) });
      }
      nextFrame();
    } catch { /* Results can arrive later on FACEIT. */ }
    finally { pending.delete(sample.id); }
  }

  function refreshPending(current, now) {
    const due = snapshots().filter((s) => s.id !== current && !attempts.has(s.id) && !records.has(key('r', s.id))
      && now - s.t >= minPendingAge && now - s.t <= maxPendingAge).slice(-4);
    for (const sample of due) {
      attempts.add(sample.id);
      void settle(sample);
    }
  }

  function opponentElo(matchId, playerId) {
    if (!historicalGames.has(matchId)) {
      historicalGames.set(matchId, root.FXApi.match(matchId, 3600).catch(() => {
        historicalGames.delete(matchId);
        return null;
      }));
      if (historicalGames.size > 150) historicalGames.delete(historicalGames.keys().next().value);
    }
    return historicalGames.get(matchId).then((game) => {
      if (!complete.test(game?.status || '')) return null;
      const { faction1, faction2 } = game.teams;
      if (ids(faction1).includes(playerId)) return elo(faction2);
      return ids(faction2).includes(playerId) ? elo(faction1) : null;
    });
  }

  // Use cached games from the last 30 and fetch at most two more per player.
  async function difficulty(id, capturedAt, A, B) {
    const players = [...A, ...B];
    const values = players.map(() => []);
    const jobs = players.flatMap((p, i) => {
      const recent = (p.recentRows || []).filter((r) => r.matchId && r.matchId !== id && r.date > 0 && r.date < capturedAt).slice(0, 30);
      const cached = recent.filter((r) => historicalGames.has(r.matchId));
      const missing = recent.filter((r) => !historicalGames.has(r.matchId)).slice(0, 2);
      return [...cached, ...missing].map((r) => ({ i, player: p, id: r.matchId }));
    });
    let cursor = 0;
    async function work() {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        const opposing = await opponentElo(job.id, job.player.id);
        if (opposing > 0 && job.player.elo > 0) values[job.i].push(opposing - job.player.elo);
      }
    }
    await Promise.all([work(), work()]);
    const perPlayer = values.map(root.FX.avg);
    const a = perPlayer.slice(0, A.length).filter(Number.isFinite);
    const b = perPlayer.slice(A.length).filter(Number.isFinite);
    if (a.length < 4 || b.length < 4) return null;
    return (root.FX.avg(a) - root.FX.avg(b)) / 200;
  }

  const sameIds = (a, b) => a.join(',') === b.join(',');
  const stillBeforeStart = (match, time) => beforeStart.test(match?.status || '') && (!match.startedAt || time < match.startedAt);

  async function attachDifficulty(sample, precomputed) {
    const gap = await precomputed;
    if (!Number.isFinite(gap) || records.get(key('s', sample.id))?.t !== sample.t) return;
    const current = await root.FXApi.match(sample.id, 0);
    const now = Date.now();
    if (!stillBeforeStart(current, now) || records.get(key('s', sample.id))?.t !== sample.t) return;
    write(key('x', sample.id), { t: sample.t, availableAt: now, gap });
    nextFrame();
  }

  async function observe({ id, match, A, B, a, b, aIsFaction1, p, map, mine }) {
    // Capture the time of the actual calculation, before awaiting extension storage.
    const now = Date.now();
    await load();
    refreshPending(id, now);
    const existing = records.get(key('s', id));
    if (complete.test(match.status)) {
      if (existing && (!match.startedAt || existing.t < match.startedAt)) void settle({ id, ...existing });
      else if (existing) {
        write(key('r', id), { t: existing.t, invalid: true });
        nextFrame();
      }
      return;
    }
    if (/^(CANCELLED|ABORTED)$/i.test(match.status)) {
      if (existing && !records.has(key('r', id))) {
        write(key('r', id), { t: existing.t, invalid: true });
        nextFrame();
      }
      return;
    }
    if (!stillBeforeStart(match, now) || !probability(p)
      || A.length !== 5 || B.length !== 5 || [...A, ...B].some((x) => !x.recent?.n)) return;

    // Always store from faction 1's perspective, regardless of which team is shown on the left.
    const [first, second] = aIsFaction1 ? [a, b] : [b, a];
    const [firstPlayers, secondPlayers] = aIsFaction1 ? [A, B] : [B, A];
    const firstIds = ids(first), secondIds = ids(second);
    const eloA = elo(first), eloB = elo(second);
    if (firstIds.length !== 5 || secondIds.length !== 5 || eloA == null || eloB == null
      || new Set([...firstIds, ...secondIds]).size !== 10 || records.has(key('r', id))) return;
    if (!sameIds(firstIds, firstPlayers.map((p) => p.id).sort()) || !sameIds(secondIds, secondPlayers.map((p) => p.id).sort())) return;
    const sameRoster = existing && existing.map === map && sameIds(existing.a, firstIds) && sameIds(existing.b, secondIds);
    const faceit = faceitProbability(first, second);
    if (sameRoster && (existing.faceit != null || faceit == null)) return;

    let precomputed;
    if (mine && !sameRoster) {
      const rosterKey = [id, ...firstIds, ...secondIds].join(',');
      if (!difficultyByRoster.has(rosterKey)) {
        difficultyByRoster.set(rosterKey, difficulty(id, now, firstPlayers, secondPlayers).catch(() => null));
        if (difficultyByRoster.size > 8) difficultyByRoster.delete(difficultyByRoster.keys().next().value);
      }
      precomputed = difficultyByRoster.get(rosterKey);
    }
    if (!map || capturing.has(id)) return;
    capturing.add(id);
    try {
      const current = await root.FXApi.match(id, 0);
      if (!stillBeforeStart(current, Date.now()) || current.picked?.key !== map) return;
      const { faction1, faction2 } = current.teams;
      if (!sameIds(ids(faction1), firstIds) || !sameIds(ids(faction2), secondIds) || records.has(key('r', id))) return;
      const freshFaceit = faceitProbability(faction1, faction2);
      if (sameRoster) {
        if (freshFaceit != null && existing.faceit == null && records.get(key('s', id))?.t === existing.t) {
          write(key('s', id), { ...existing, faceit: freshFaceit });
          nextFrame();
        }
        return;
      }
      const sample = {
        id, t: now, map, a: firstIds, b: secondIds, p: aIsFaction1 ? p : 1 - p,
        elo: sigmoid((eloA - eloB) * Math.LN10 / 400), faceit: freshFaceit
      };
      write(key('s', id), sample);
      prune();
      nextFrame();
      if (precomputed) void attachDifficulty(sample, precomputed).catch(() => {});
    } catch { /* A fresh match state can be tried at the next room update. */ }
    finally {
      capturing.delete(id);
    }
  }

  // Fit one regularized coefficient on results already known when a forecast was made.
  function fit(history, feature, offset, prior, min, lowerBound = 0.05) {
    if (history.length < min) return null;
    let beta = prior;
    for (let step = 0; step < 10; step++) {
      let g = beta - prior, h = 1;
      for (const r of history) {
        const x = feature(r);
        const q = sigmoid(offset(r) + beta * x);
        g += (q - r.won) * x;
        h += q * (1 - q) * x * x;
      }
      const change = g / h;
      beta = Math.min(5, Math.max(lowerBound, beta - change));
      if (Math.abs(change) < 1e-5) break;
    }
    return beta;
  }

  const base = (r) => logit(r.p);
  const noOffset = () => 0;
  const gap = (r) => r.gap;
  function score(rows, field) {
    if (!rows.length) return null;
    let hits = 0, brier = 0, loss = 0;
    for (const r of rows) {
      const p = r[field];
      hits += p === 0.5 ? 0.5 : Number((p > 0.5) === Boolean(r.won));
      brier += (p - r.won) ** 2;
      loss += r.won ? -Math.log(Math.max(p, 1e-6)) : -Math.log(Math.max(1 - p, 1e-6));
    }
    return { n: rows.length, accuracy: hits / rows.length, brier: brier / rows.length, loss: loss / rows.length };
  }

  function calibration(rows) {
    return [0.5, 0.55, 0.6, 0.65, 0.7, 0.8].map((from, i, edges) => {
      const to = edges[i + 1] ?? 1.01;
      const bin = rows.map((r) => ({
        p: Math.max(r.p, 1 - r.p),
        won: r.p === 0.5 ? 0.5 : r.p > 0.5 ? r.won : 1 - r.won
      })).filter((r) => r.p >= from && r.p < to);
      return { from, to: Math.min(to, 1), n: bin.length, predicted: root.FX.avg(bin.map((r) => r.p)), actual: root.FX.avg(bin.map((r) => r.won)) };
    }).filter((bin) => bin.n);
  }

  function summary() {
    if (cachedSummary) return cachedSummary;
    const samples = snapshots();
    const rows = [];
    let waiting = 0;
    const now = Date.now();
    for (const s of samples) {
      const result = records.get(key('r', s.id));
      if (!result) { if (now - s.t <= maxPendingAge) waiting++; continue; }
      if (result.invalid || result.t !== s.t) continue;
      const feature = records.get(key('x', s.id));
      const r = { ...s, ...result, gap: feature?.t === s.t ? feature.gap : null, featureAt: feature?.availableAt };
      const prior = rows.filter((prev) => prev.knownAt < r.t).slice(-250);
      const scale = fit(prior, base, noOffset, 1, 50);
      const weight = r.gap != null ? fit(prior.filter((prev) => prev.gap != null && prev.featureAt < r.t), gap, base, 0, 80, -5) : null;
      if (scale != null) r.calibrated = sigmoid(scale * base(r));
      if (weight != null) r.adjusted = sigmoid(base(r) + weight * r.gap);
      rows.push(r);
    }
    const withFaceit = rows.filter((r) => probability(r.faceit));
    const calibrated = rows.filter((r) => probability(r.calibrated));
    const adjusted = rows.filter((r) => probability(r.adjusted));
    return cachedSummary = {
      waiting, total: rows.length, difficulty: rows.filter((r) => r.gap != null).length,
      all: { exact: score(rows, 'p'), elo: score(rows, 'elo') },
      paired: { exact: score(withFaceit, 'p'), elo: score(withFaceit, 'elo'), faceit: score(withFaceit, 'faceit') },
      calibration: calibration(rows),
      calibrated: { exact: score(calibrated, 'p'), variant: score(calibrated, 'calibrated') },
      adjusted: { exact: score(adjusted, 'p'), variant: score(adjusted, 'adjusted') }
    };
  }

  root.FXForecastStudy = { observe, summary };
})(globalThis);
