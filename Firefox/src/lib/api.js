// FACEIT X — data layer. Talks to the same internal endpoints faceit.com itself uses,
// so no API key is needed (requests go out with the user's own FACEIT session).
(function (root) {
  'use strict';

  const BASE = 'https://www.faceit.com';
  const MAX_CONCURRENT = 6;

  const cache = new Map();    // path -> { t, ttl, data }
  const inflight = new Map(); // path -> Promise
  const queue = [];
  let active = 0;

  class ApiError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  const unwrap = (d) => (d && !Array.isArray(d) && d.payload !== undefined ? d.payload : d);

  function limited(fn) {
    return new Promise((resolve, reject) => {
      const run = async () => {
        active++;
        try { resolve(await fn()); } catch (e) { reject(e); }
        finally { active--; if (queue.length) queue.shift()(); }
      };
      active < MAX_CONCURRENT ? run() : queue.push(run);
    });
  }

  // Firefox: a content script's own fetch goes out as the extension, not as faceit.com (other Origin,
  // FACEIT may refuse it); content.fetch is the page's fetch — the same request the site makes.
  // Chrome has no `content`, there a content script's fetch already acts like the page's.
  const pageFetch = (() => {
    try { if (typeof content !== 'undefined' && content && typeof content.fetch === 'function') return content.fetch.bind(content); } catch { /* not Firefox */ }
    return fetch.bind(root);
  })();

  // FACEIT's stats endpoints allow ~40 requests a minute per account; past that it answers 429 and makes
  // you wait up to two minutes — the forecast collector ran into that all the time. So this tab keeps
  // itself under the limit: at most pace.max stats requests in any 60 s, the rest wait for a free slot.
  // A 429 anyway: every stats request waits as long as FACEIT said, and the budget goes down a little;
  // a long clean run brings it back up.
  const STATS = /^\/api\/stats\//;
  const pace = { max: 36, hits: [], until: 0, clean: 0 };
  async function slot() {
    for (;;) {
      const now = Date.now();
      if (now < pace.until) { await sleep(pace.until - now + 20); continue; }
      while (pace.hits.length && now - pace.hits[0] >= 60e3) pace.hits.shift();
      if (pace.hits.length < pace.max) { pace.hits.push(now); return; }
      await sleep(60e3 - (now - pace.hits[0]) + 50);
    }
  }
  function limitHit(wait) {
    pace.until = Math.max(pace.until, Date.now() + wait * 1000);
    pace.max = Math.max(20, pace.max - 4);
    pace.clean = 0;
  }

  // a player's match rounds (FACEIT's rating block) has a much tighter limit of its own: measured
  // 2026-11-09 — about 5 requests in any ~10 s, 429 past that (ten players of a room in parallel got five
  // 429s). So these go one by one, at most 4 in any 11 s (FACEIT's own page asks too), and a 429 only
  // waits and tries again
  const PSTATS = /^\/api\/statistics\/v1\/cs2\/players\//;
  const bucket = { hits: [], until: 0, max: 4, win: 11e3 };
  let bucketChain = Promise.resolve();
  function pslot() {
    const go = bucketChain.then(async () => {
      for (;;) {
        const now = Date.now();
        while (bucket.hits.length && now - bucket.hits[0] >= bucket.win) bucket.hits.shift();
        if (now >= bucket.until && bucket.hits.length < bucket.max) { bucket.hits.push(now); return; }
        await sleep(Math.max(bucket.until - now, bucket.hits.length >= bucket.max ? bucket.win - (now - bucket.hits[0]) : 0) + 30);
      }
    });
    bucketChain = go.catch(() => {});
    return go;
  }

  // urgent: skips the queue (the veto's picked map must not wait behind ten players' stats)
  async function request(path, urgent = false) {
    const stats = STATS.test(path) && !urgent, pstats = PSTATS.test(path);
    for (let attempt = 0; attempt < (pstats ? 8 : 3); attempt++) {
      let res;
      try {
        if (stats) await slot();
        if (pstats) await pslot();
        // a request that never answers must not hold a room's player forever: 20 s, then it's a network error
        // (a race, not an AbortSignal: Firefox's page fetch may not take a signal made by the content script)
        const go = () => Promise.race([
          pageFetch(BASE + path, { credentials: 'include', headers: { Accept: 'application/json' } }),
          sleep(20e3).then(() => { throw new Error('timeout'); })
        ]);
        res = await (urgent ? go() : limited(go));
      } catch {
        throw new ApiError('NETWORK', 'Нет соединения с FACEIT');
      }
      if (res.ok) {
        if (stats && ++pace.clean >= 120 && pace.max < 38) { pace.max++; pace.clean = 0; }
        try { return JSON.parse(await res.text()); } // parsed here, not by the page (Firefox: page objects are walled off)
        catch { throw new ApiError('BLOCKED', 'FACEIT вернул проверку безопасности — обновите страницу faceit.com'); }
      }
      if (res.status === 404) throw new ApiError('NOT_FOUND', 'Не найдено');
      if (res.status === 429) {
        // FACEIT says how long to wait: a long wait is the caller's business, not three quick retries
        const wait = parseFloat(res.headers.get('retry-after'));
        if (STATS.test(path)) limitHit(Number.isFinite(wait) ? wait : 20);
        if (pstats) { bucket.until = Date.now() + 4000 * (attempt + 1); continue; }
        if (wait > 5) { const e = new ApiError('RATE_LIMIT', 'FACEIT перегружен, попробуйте через минуту'); e.retryAfter = wait; throw e; }
      }
      if (res.status === 429 || res.status >= 500) { await sleep(700 * (attempt + 1)); continue; }
      if (res.status === 403) throw new ApiError('BLOCKED', 'FACEIT отклонил запрос — обновите страницу faceit.com');
      throw new ApiError('HTTP_' + res.status, `Ошибка FACEIT (${res.status})`);
    }
    throw new ApiError('RATE_LIMIT', 'FACEIT перегружен, попробуйте через минуту');
  }

  function get(path, ttl = 120, urgent = false) {
    const hit = cache.get(path);
    // fresh enough for this caller too (a 25 s ask isn't answered with what another kept for 10 min)
    if (ttl > 0 && hit && Date.now() - hit.t < Math.min(hit.ttl, ttl) * 1000) return Promise.resolve(hit.data);
    if (inflight.has(path)) return inflight.get(path);
    const p = request(path, urgent)
      .then((data) => {
        cache.set(path, { t: Date.now(), ttl: Math.max(ttl, 1), data });
        if (cache.size > 800) cache.delete(cache.keys().next().value);
        return data;
      })
      .finally(() => inflight.delete(path));
    inflight.set(path, p);
    return p;
  }

  // ---------- normalizers ----------
  function toInfo(u) {
    const g = u?.games?.cs2 || {};
    return {
      player_id: u.id,
      nickname: u.nickname,
      avatar: u.avatar || '',
      country: u.country || '',
      activatedAt: u.activated_at || null,
      steamId: [u.platforms?.steam?.id64, g.game_id].map(String).find((s) => /^7656\d{13}$/.test(s)) || null,
      elo: num(g.faceit_elo),
      level: num(g.skill_level)
    };
  }

  function matchTime(value) {
    if (value == null || value === '') return null;
    const n = Number(value);
    const time = Number.isFinite(n) ? n * (n < 1e12 ? 1000 : 1) : Date.parse(value);
    return Number.isFinite(time) && time > 0 ? time : null;
  }

  const rosterElo = (v) => { const elo = num(v); return elo >= 100 ? elo : null; };

  function toFaction(f) {
    if (!f) return null;
    const wp = f.stats?.winProbability;
    return {
      id: f.id || null,
      name: f.name || '',
      rating: num(f.stats?.rating),      // the team's average ELO when the match was made
      leader: f.leader || null,
      winProbability: typeof wp === 'number' && wp !== 0.5 ? wp : null, // 0.5 is the "not computed" default
      roster: (f.roster || []).map((r) => ({
        player_id: r.id,
        nickname: r.nickname,
        avatar: r.avatar || '',
        elo: rosterElo(r.elo),
        level: num(r.gameSkillLevel)
      }))
    };
  }

  // Server connect data is only present for participants: clientCustom.server.{ip, port} once the
  // server is up. As a fallback, a steam://connect link or a "connect ip:port" string anywhere in the payload.
  function findConnect(p) {
    const srv = p?.clientCustom?.server || p?.client_custom?.server;
    if (srv?.ip && srv?.port) {
      const pw = srv.password || srv.pass || srv.serverPassword || '';
      return `connect ${srv.ip}:${srv.port}${pw ? `; password ${pw}` : ''}`;
    }
    const s = JSON.stringify(p);
    let m = s.match(/steam:\/\/(?:run\/730\/\/\+)?connect\/([\w.-]+:\d{2,5})(?:\/([^"\\\s?#]+))?/i);
    if (m) return `connect ${m[1]}${m[2] ? `; password ${decodeURIComponent(m[2])}` : ''}`;
    m = s.match(/connect\s+([\w.-]+:\d{2,5})(?:\s*;\s*password\s+([^"\\;]+))?/i);
    if (m) return `connect ${m[1]}${m[2] ? `; password ${m[2].trim()}` : ''}`;
    return null;
  }

  // the played map straight from the veto data: { key: 'mirage', label: 'Mirage' } (no player stats needed)
  function pickOf(vm) {
    const entities = Array.isArray(vm?.entities) ? vm.entities : [];
    const selected = Array.isArray(vm?.pick) ? vm.pick[0] : vm?.pick;
    const picked = selected || entities.find((e) => /^pick(?:ed)?$/i.test(e?.status));
    const raw = typeof picked === 'object' && picked ? picked.guid || picked.class_name || picked.game_map_id || picked.name : picked;
    if (!raw) return null;
    const ent = entities.find((e) => [e?.guid, e?.class_name, e?.game_map_id, e?.name].includes(raw)) ||
      (typeof picked === 'object' ? picked : null);
    const key = String(ent?.class_name || ent?.game_map_id || ent?.name || raw).toLowerCase().replace(/^(de|cs)_/, '').replace(/[^a-z0-9]/g, '');
    const label = ent?.name || String(raw).replace(/^(de|cs)_/i, '').replace(/^./, (c) => c.toUpperCase());
    return key ? { key, label } : null;
  }

  // the match server: matchmaking assigns it (p.locations — one entry, e.g. { guid: 'Moscow' }); where the
  // players vote for it, it is in voting.location like the map
  function locationOf(p) {
    const voted = pickOf(p.voting?.location);
    if (voted) return voted;
    const list = Array.isArray(p.locations) ? p.locations : [];
    if (list.length !== 1) return null;   // several = not chosen yet
    const name = String(list[0].name || list[0].guid || list[0].class_name || '');
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    return key ? { key, label: name } : null;
  }

  function toMatch(p) {
    return {
      connect: findConnect(p),
      picked: pickOf(p.voting?.map),
      location: locationOf(p),                // the match server: { key, label } once it is chosen
      status: String(p.state || p.status || ''),
      startedAt: matchTime(p.startedAt ?? p.started_at),
      winner: p.results?.winner ?? p.result?.winner ?? null,
      teams: { faction1: toFaction(p.teams?.faction1), faction2: toFaction(p.teams?.faction2) },
      voting: {
        entities: p.voting?.map?.entities || [],
        drop: p.voting?.map?.drop || [],
        pick: p.voting?.map?.pick || []
      }
    };
  }

  const enc = encodeURIComponent;

  root.FXApi = {
    ApiError,
    clearCache() { cache.clear(); },
    pickOf,
    // urgent: past this tab's queue (the friends list asks a dozen light profiles while the collector may fill it)
    async userByNick(nick, ttl = 600, urgent = false) { return toInfo(unwrap(await get(`/api/users/v1/nicknames/${enc(nick)}`, ttl, urgent))); },
    async userById(id, ttl = 600) { return toInfo(unwrap(await get(`/api/users/v1/users/${enc(id)}`, ttl))); },
    // who is logged in on faceit.com (same request the site makes)
    async me() { const u = unwrap(await get('/api/users/v1/sessions/me', 600)); return u?.id ? { id: u.id, nickname: u.nickname, avatar: u.avatar || '' } : null; },
    async party(id) { return unwrap(await get(`/api/users/v1/users/${enc(id)}/party`, 20)); },
    lifetime(id) { return get(`/api/stats/v1/stats/users/${enc(id)}/games/cs2`, 600); },
    async bans(id) { const b = unwrap(await get(`/api/sheriff/v1/bans/${enc(id)}`, 3600)); return Array.isArray(b) ? b : []; },
    // AWP / entry / support / lurker / rifler — from our server (official FACEIT Data API); null if unknown
    role(id) {
      return new Promise((done) => {
        const to = setTimeout(() => done(null), 5000); // never hold the room up for it
        try { chrome.runtime.sendMessage({ type: 'role', id }, (r) => { void chrome.runtime.lastError; clearTimeout(to); done(r?.role || null); }); }
        catch { clearTimeout(to); done(null); }
      });
    },
    // public Steam profile (age, limited account, VAC) — fetched by the worker, steamcommunity has no CORS
    steam(id64) {
      return new Promise((done) => {
        try { chrome.runtime.sendMessage({ type: 'steam', id: id64 }, (r) => { void chrome.runtime.lastError; done(r?.steam || null); }); }
        catch { done(null); }
      });
    },
    async recent(id, size, ttl = 300) { return get(`/api/stats/v1/stats/time/users/${enc(id)}/games/cs2?size=${size}`, ttl); },
    // a longer history: FACEIT gives at most 100 matches a request, the rest page by page (page 0 is the
    // same request as recent(id, 100), so it comes from the cache)
    async history(id, pages = 3, ttl = 600) {
      const out = [];
      for (let p = 0; p < pages; p++) {
        const d = await get(`/api/stats/v1/stats/time/users/${enc(id)}/games/cs2?size=100${p ? `&page=${p}` : ''}`, ttl);
        if (!Array.isArray(d) || !d.length) break;
        out.push(...d);
        if (d.length < 100) break;
      }
      return out;
    },
    // the matches you're in right now (match found / veto / live): [{ id, state }]. FACEIT groups them
    // by state, so the state comes from the match itself or from the group it is listed under
    async myMatches(userId) {
      const d = unwrap(await get(`/api/match/v1/matches/groupByState?userId=${enc(userId)}`, 0));
      const out = new Map();
      const walk = (o, group, depth) => {
        if (!o || typeof o !== 'object' || depth > 5) return;
        if (Array.isArray(o)) { o.forEach((x) => walk(x, group, depth + 1)); return; }
        const id = o.id || o.matchId || o.match_id;
        if (typeof id === 'string' && /^1-[0-9a-f-]{36}$/.test(id)) { out.set(id, { id, state: String(o.state || o.status || group || '') }); return; }
        for (const [k, v] of Object.entries(o)) walk(v, /^[A-Z_]{4,}$/.test(k) ? k : group, depth + 1);
      };
      walk(d, '', 0);
      return [...out.values()];
    },
    async match(id, ttl = 15, urgent = false) { return toMatch(unwrap(await get(`/api/match/v2/match/${enc(id)}`, ttl, urgent))); },
    async mapVeto(id) {
      const history = unwrap(await get(`/api/democracy/v1/match/${enc(id)}/history`, 0, true));
      return (Array.isArray(history?.tickets) ? history.tickets : []).find((ticket) => ticket?.entity_type === 'map') || null;
    },
    // FACEIT's own match rating (the scoreboard's "Рейтинг") of every player: { playerId: 1.31 }; null
    // while FACEIT is still computing it (a minute or two after the match) — that answer is not kept
    async faceitRatings(id, ttl = 3600) {
      const path = `/api/statistics/v1/cs2/matches/${enc(id)}/match-rounds/1/scoreboard-summary?statsType=2`;
      const d = await get(path, ttl);
      const out = {};
      // FACEIT answers in camelCase one day and snake_case the next (faceitRating / faceit_rating): both
      for (const t of d?.payload?.cs2?.teams || []) {
        for (const p of t.players || []) {
          const v = p?.stats?.faceitRating ?? p?.stats?.faceit_rating, id = p?.playerId ?? p?.player_id;
          if (id && typeof v === 'number' && v > 0) out[id] = v;
        }
      }
      if (Object.keys(out).length) return out;
      cache.delete(path);
      return null;
    },
    // FACEIT's own rating block of a profile ("Последние матчи (30)"): the average match rating, "Влияние
    // на рез." (average round swing) and "Стабильность". FACEIT computes them in the page from these 30
    // match rounds; the stability formula is FACEIT's own: 1 − (cv / 0.35)², cv = sd / mean of the ratings
    // (at least 5 of them). → { rating: 1.14, swing: 0.0034, consistency: 0.56, n: 30 } or null
    // urgent: past this tab's queue of six (in a room ten players' stats fill it and this light request
    // would wait behind them)
    async faceitForm(id, ttl = 600, urgent = false) {
      const d = await get(`/api/statistics/v1/cs2/players/${enc(id)}/match-rounds?limit=30`, ttl, urgent);
      const cs = d?.payload?.cs2 || {};
      const rows = cs.matchRounds || cs.match_rounds || [];
      const pick = (r, a, b) => { const v = num(r?.[a] ?? r?.[b]); return v; };
      const rt = rows.map((r) => pick(r, 'faceitRating', 'faceit_rating')).filter((v) => v != null && v > 0);
      const sw = rows.map((r) => pick(r, 'faceitRoundSwingAvg', 'faceit_round_swing_avg')).filter((v) => v != null);
      if (!rt.length) return null;
      const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
      const mu = avg(rt);
      let consistency = null;
      if (rt.length >= 5 && mu > 0) {
        const cv = Math.sqrt(avg(rt.map((v) => (v - mu) ** 2))) / mu;
        consistency = Math.max(0, 1 - (cv / 0.35) ** 2);
      }
      return { rating: mu, swing: sw.length ? avg(sw) : null, consistency, n: rt.length };
    },
    // a finished match's scoreboard: both teams' player ids, the winning team, the map
    async matchStats(id, ttl = 3600) {
      const d = await get(`/api/stats/v1/stats/matches/${enc(id)}`, ttl);
      const m = Array.isArray(d) ? d[0] : d;
      if (!m?.teams?.length) return null;
      return {
        map: m.i1 || '',
        winner: m.i2 || null,
        teams: m.teams.map((t) => ({ id: t.teamId, players: (t.players || []).map((p) => p.playerId).filter(Boolean) }))
      };
    }
  };

  // the extension asks a faceit.com tab who is signed in there (Firefox doesn't send faceit.com's
  // cookies with the extension's own request; this page's request has them)
  try {
    chrome.runtime.onMessage.addListener((msg, _s, reply) => {
      if (msg?.type !== 'fx:me') return;
      root.FXApi.me().then((me) => reply(me), () => reply(null));
      return true;
    });
  } catch { /* not in an extension page */ }
})(typeof window !== 'undefined' ? window : globalThis);
