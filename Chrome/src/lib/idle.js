// FACEIT X — one scheduler for every script that re-scans the page when it changes.
// FACEIT's page changes all the time (timers, counters, chat), and each scan walks the whole page, so:
//  - runs are spaced at least `gap` ms apart, however often the page changes (no starvation either:
//    a burst of changes still gets one run right after it);
//  - nothing runs while the tab is in the background — one catch-up run when you come back.
// Auto-accept and connect copying don't use this: they must work while you're in CS2.
//
// FXPerf: how long each script's runs take. Off by default; localStorage.fxPerf = '1' on faceit.com turns
// it on, and every 2 s the totals go to <html data-fx-perf> (readable from the page, for debugging):
// { name: [runs, total ms, slowest ms] } since the page loaded.
(() => {
  'use strict';
  if (window.FXSched) return;

  // ---- after the extension is reloaded or updated, the background puts a fresh copy of the scripts into
  // the open faceit.com tabs (no F5 needed). This copy is then orphaned: it notices within 2 s, stops its
  // timers and observers and takes away what it put on the page — its elements and its data-fx marks —
  // so the new copy starts on a clean page. Only this extension's own world is patched: FACEIT's scripts
  // keep the browser's own setTimeout, MutationObserver and createElement.
  (() => {
    const nSI = window.setInterval.bind(window), nST = window.setTimeout.bind(window), nCI = window.clearInterval.bind(window);
    const timers = new Set(), observers = new Set(), mine = new WeakSet();
    let refs = [], dead = false;
    window.setInterval = (fn, ms, ...a) => { if (dead) return 0; const id = nSI(fn, ms, ...a); timers.add(id); return id; };
    window.setTimeout = (fn, ms, ...a) => {
      if (dead) return 0;
      const id = nST((...x) => { timers.delete(id); if (typeof fn === 'function') fn(...x); }, ms, ...a);
      timers.add(id);
      return id;
    };
    window.clearInterval = window.clearTimeout = (id) => { timers.delete(id); nCI(id); };
    // listeners on the window and the document (keys, visibility, resize) would still answer: dropped too
    const listens = [];
    const nAEL = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, o) {
      if (this === window || this === document) listens.push([this, type, fn, o]);
      return nAEL.call(this, type, fn, o);
    };
    const NMO = window.MutationObserver;
    window.MutationObserver = class extends NMO { constructor(cb) { super(cb); observers.add(this); } };
    const nCE = document.createElement.bind(document);
    document.createElement = (tag, o) => {
      const e = nCE(tag, o);
      mine.add(e);
      refs.push(new WeakRef(e));
      if (refs.length > 40000) refs = refs.filter((r) => r.deref()?.isConnected);
      return e;
    };
    const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
    const watch = nSI(() => {
      if (alive()) return;
      nCI(watch);
      dead = true;
      for (const id of timers) nCI(id);
      timers.clear();
      for (const o of observers) { try { o.disconnect(); } catch { /* gone */ } }
      for (const [t, type, fn, o] of listens) { try { t.removeEventListener(type, fn, o); } catch { /* gone */ } }
      // the outermost of our elements go (their insides go with them), FACEIT's keep only our marks off them
      for (const r of refs) { const e = r.deref(); if (e?.isConnected && !mine.has(e.parentElement)) e.remove(); }
      refs = [];
      for (const el of document.querySelectorAll('*')) for (const a of [...el.attributes]) if (a.name.startsWith('data-fx')) el.removeAttribute(a.name);
    }, 2000);
  })();

  const perf = (() => {
    let on = false;
    try { on = localStorage.getItem('fxPerf') === '1'; } catch { /* storage blocked */ }
    const stats = {};
    const add = (name, ms) => {
      const s = stats[name] || (stats[name] = [0, 0, 0]);
      s[0]++; s[1] += ms; if (ms > s[2]) s[2] = ms;
    };
    if (on) {
      setInterval(() => {
        const out = {};
        for (const [k, [n, t, m]] of Object.entries(stats)) out[k] = [n, Math.round(t), Math.round(m)];
        try { document.documentElement.dataset.fxPerf = JSON.stringify(out); } catch { /* page gone */ }
      }, 2000);
    }
    return {
      get on() { return on; },
      // time one call; the name is the script's file unless given
      time(name, fn) {
        if (!on) return fn();
        const t0 = performance.now();
        try { return fn(); } finally { add(name, performance.now() - t0); }
      }
    };
  })();
  window.FXPerf = perf;
  // the file that called FXSched: "maplobby", "history"… (the stack names it)
  const caller = () => {
    const m = String(new Error().stack || '').match(/content\/(\w+)\.js/g);
    return m ? m[m.length - 1].replace(/^content\/|\.js$/g, '') : 'script';
  };

  const waiting = new Set(); // runners skipped while hidden
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    for (const r of [...waiting]) r();
  });
  // FXSched(fn, delay, gap) → schedule(): call it on every change
  window.FXSched = (fn, delay = 250, gap = 800) => {
    let timer = null, last = 0;
    const name = perf.on ? `${caller()}:${fn.name || 'run'}` : '';
    const run = () => {
      timer = null;
      if (document.hidden) { waiting.add(schedule); return; }
      last = Date.now();
      if (perf.on) perf.time(name, fn); else fn();
    };
    function schedule() {
      waiting.delete(schedule);
      if (timer) return;
      if (document.hidden) { waiting.add(schedule); return; }
      timer = setTimeout(run, Math.max(delay, gap - (Date.now() - last)));
    }
    return schedule;
  };
})();
