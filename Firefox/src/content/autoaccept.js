// FACEIT X — optional auto-accept of the "match found" dialog (off by default), after a chosen delay,
// and (its own switch, also off by default) of a party invite.
// While it counts down, a toast shows "accepting in N s" with a cancel button, and a system notification
// tells you a match was found even if you're in another window.
(() => {
  'use strict';
  if (window.__faceitXAccept) return;
  window.__faceitXAccept = true;

  const ACCEPT_RE = /^\s*(accept|принять|aceitar|aceptar|akzeptieren|accepter|accetta|kabul et|akceptuj)\s*!?\s*$/i;
  const DIALOG_SEL = '[role="dialog"], [role="alertdialog"], [data-dialog-type], [class*="modal" i], [class*="popup" i], [class*="overlay" i]';
  // a party invite is a dialog with the same "Принять" button — told apart by FACEIT's own line
  // ("Нажмите «Принять», чтобы присоединиться к группе") in any of its languages
  const PARTY_RE = /join the party|присоединиться к группе|приклучиш на групата|um beizutreten|unirte al grupo|rejoindre le groupe|dołączyć do ekipy|entrar no grupo|juntares ao grupo|gå med i gruppen|liittyäksesi ryhmään|pridruživanje grupi|gabung ke kelompok|připojíte ke straně|csatlakozáshoz|katılmak için|加入派对|グループに加入|참가하려면|เข้าร่วมปาร์ตี้|\u0644\u0644\u0627\u0646\u0636\u0645\u0627\u0645/i;
  let enabled = false, partyEnabled = false, delaySec = 1, observer = null, scanTimer = null;
  let away = false;                 // match: only while you're not looking at the FACEIT tab
  let partyDelay = 1, partyFrom = []; // party: its own delay; only from these nicknames (empty — anyone)
  let pending = null;               // { btn, timer, tick, el }
  const cancelled = new WeakSet();  // buttons you said "no" to
  const hinted = new WeakSet();     // dialogs we already said something about (not auto-accepted)
  const present = () => document.visibilityState === 'visible' && document.hasFocus();

  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  function notify(title, message) {
    try { chrome.runtime.sendMessage({ type: 'notify', title: L(title), message: L(message) }, () => void chrome.runtime.lastError); } catch { /* reloaded */ }
  }

  // ---------- countdown toast (Nothing style) ----------
  function showToast(sec, onCancel, party) {
    const host = document.createElement('div');
    host.dataset.fxToast = 'accept';
    host.style.cssText = 'all:initial;position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483647;';
    host.attachShadow({ mode: 'open' }).innerHTML = L(`<style>
      .t{display:flex;align-items:center;gap:14px;padding:12px 14px 12px 16px;border-radius:16px;background:rgba(16,16,19,.72);-webkit-backdrop-filter:blur(20px) saturate(1.5);backdrop-filter:blur(20px) saturate(1.5);color:#fff;
         border:1px solid rgba(163,255,60,.6);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 12px 36px rgba(0,0,0,.55);font:500 12.5px/1.4 "JetBrains Mono",ui-monospace,Consolas,monospace;
         animation:in .28s cubic-bezier(.2,.9,.25,1);transition:opacity .2s ease,transform .2s ease}
      .t.out{opacity:0;transform:translateY(-8px) scale(.98)}
      @keyframes in{from{opacity:0;transform:translateY(-14px) scale(.98)}}
      @media (prefers-reduced-motion:reduce){.t{animation:none;transition:none}}
      .x{font:700 10px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}.x i{font-style:normal;color:#FF3B30}
      b{font-size:15px;color:#A3FF3C}
      small{display:block;color:#777;font-size:11px}
      button{border:1px solid #FF3B30;border-radius:99px;padding:8px 14px;background:rgba(255,255,255,.06);color:#fff;cursor:pointer;
        font:400 9px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}
      button:hover{background:#FF3B30}
    </style><div class="t"><span class="x">FX<i>●</i></span>
      <div>${party ? 'Приглашение в пати' : 'Матч найден'} — приму через <b>${sec}</b> с<small>Автопринятие FACEIT X</small></div>
      <button>ОТМЕНА</button></div>`);
    host.shadowRoot.querySelector('button').onclick = onCancel;
    document.documentElement.appendChild(host);
    return host;
  }

  // a short note in the same style, no countdown (gone by itself)
  function flash(html, ms = 3500) {
    const host = document.createElement('div');
    host.dataset.fxToast = 'accept-note';
    host.style.cssText = 'all:initial;position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483647;';
    host.attachShadow({ mode: 'open' }).innerHTML = L(`<style>
      .t{display:flex;align-items:center;gap:14px;padding:12px 16px;border-radius:16px;background:rgba(16,16,19,.72);-webkit-backdrop-filter:blur(20px) saturate(1.5);backdrop-filter:blur(20px) saturate(1.5);color:#fff;
         border:1px solid rgba(255,255,255,.12);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 12px 36px rgba(0,0,0,.55);font:500 12.5px/1.4 "JetBrains Mono",ui-monospace,Consolas,monospace;
         animation:in .28s cubic-bezier(.2,.9,.25,1);transition:opacity .2s ease,transform .2s ease}
      .t.out{opacity:0;transform:translateY(-8px) scale(.98)}
      @keyframes in{from{opacity:0;transform:translateY(-14px) scale(.98)}}
      .x{font:700 10px/1 Silkscreen,"JetBrains Mono",monospace;letter-spacing:1px}.x i{font-style:normal;color:#FF3B30}
      b.on{color:#A3FF3C}b.off{color:#FF3B30}
      small{display:block;color:#777;font-size:11px}
    </style><div class="t"><span class="x">FX<i>●</i></span><div>${html}</div></div>`);
    document.querySelectorAll('[data-fx-toast="accept-note"]').forEach((n) => n.remove());
    document.documentElement.appendChild(host);
    setTimeout(() => { host.shadowRoot.querySelector('.t').classList.add('out'); setTimeout(() => host.remove(), 240); }, ms);
  }

  function stop() {
    if (!pending) return;
    clearTimeout(pending.timer); clearInterval(pending.tick);
    // fade out, then go (a timer too: in a background tab the transition may never run)
    const host = pending.el, t = host.shadowRoot.querySelector('.t');
    t.classList.add('out');
    setTimeout(() => host.remove(), 240);
    pending = null;
  }

  function start(btn, party) {
    stop();
    // your chosen delay plus a little jitter, so it doesn't click in the same millisecond every time
    const ms = Math.max(0, party ? partyDelay : delaySec) * 1000 + 200 + Math.random() * 400;
    const until = Date.now() + ms;
    const el = showToast(Math.ceil(ms / 1000), () => { cancelled.add(btn); stop(); }, party);
    const num = el.shadowRoot.querySelector('b');
    pending = {
      btn, el,
      tick: setInterval(() => { num.textContent = L(Math.max(0, Math.ceil((until - Date.now()) / 1000))); }, 250),
      timer: setTimeout(() => {
        const ok = (party ? partyEnabled : enabled) && btn.isConnected && !btn.disabled && !cancelled.has(btn);
        stop();
        if (!ok) return;
        // last check against the saved setting itself (never click on a stale "on"), then a note in the log
        // (fxAcceptLog), so it's always clear when FACEIT X accepted something and when it didn't
        const key = party ? 'autoAcceptParty' : 'autoAccept';
        try {
          chrome.storage.sync.get({ [key]: false }, (s) => {
            if (!s[key] || !btn.isConnected || btn.disabled || cancelled.has(btn)) return;
            btn.click();
            chrome.storage.local.get({ fxAcceptLog: [] }, (v) => chrome.storage.local.set({ fxAcceptLog: [...(v.fxAcceptLog || []), { t: Date.now(), party, delay: Math.round(ms) }].slice(-20) }));
            if (!document.hasFocus()) notify(party ? 'FACEIT X · вы в пати' : 'FACEIT X · матч принят', party ? 'Приглашение в группу принято' : 'Автопринятие сработало — возвращайтесь в FACEIT');
          });
        } catch { /* extension reloaded: don't click */ }
      }, ms)
    };
    if (!party && !document.hasFocus()) notify('FACEIT X · матч найден', `Приму автоматически через ${Math.ceil(ms / 1000)} с. Отменить можно во вкладке FACEIT.`);
  }

  function scan() {
    scanTimer = null;
    if (!alive()) { enabled = partyEnabled = false; stop(); apply(); return; } // extension reloaded: stale settings, stop
    if (!enabled && !partyEnabled) return;
    // the dialog went away (accepted by hand, declined, timed out)
    if (pending && (!pending.btn.isConnected || !pending.btn.offsetParent)) stop();
    if (pending) return;
    for (const btn of document.querySelectorAll('button')) {
      if (btn.disabled || !btn.offsetParent || cancelled.has(btn)) continue;
      if (!ACCEPT_RE.test(btn.textContent || '')) continue;
      const dialog = btn.closest(DIALOG_SEL);
      if (!dialog) continue;
      // a party invite only with its own switch on; the match switch never takes one
      const text = dialog.textContent || '';
      const party = PARTY_RE.test(text);
      if (party ? !partyEnabled : !enabled) continue;
      if (party && partyFrom.length) {
        // only from the listed players: their nickname must be in the invite
        const low = text.toLowerCase();
        if (!partyFrom.some((n) => low.includes(n))) {
          if (!hinted.has(dialog)) { hinted.add(dialog); flash('Приглашение в пати — не из вашего списка<small>Не принимаю сам: «Только от игроков» в FACEIT X</small>'); }
          continue;
        }
      }
      // "only when I'm away": you're looking at the tab — your call; leave it and the countdown starts
      if (!party && away && present()) {
        if (!hinted.has(dialog)) { hinted.add(dialog); flash('Матч найден — примите сами<small>Уйдёте с вкладки — приму автоматически</small>', 5000); }
        continue;
      }
      start(btn, party);
      return;
    }
  }
  // leaving the tab (alt-tab into CS2) while the dialog is up: look again
  addEventListener('blur', () => schedule());
  document.addEventListener('visibilitychange', () => schedule());

  // ALT + A on faceit.com: match auto-accept on / off without opening the extension
  addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyA' || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (!alive()) return;
    e.preventDefault();
    const next = !enabled;
    try { chrome.storage.sync.set({ autoAccept: next }); } catch { return; }
    flash(`Автопринятие матча: <b class="${next ? 'on' : 'off'}">${next ? 'ВКЛ' : 'ВЫКЛ'}</b><small>ALT + A — переключить · настройки в FACEIT X</small>`, 2500);
  }, true);

  // setTimeout, not requestAnimationFrame: rAF never fires while the tab is in the background (you're in CS2)
  function schedule() { if (!scanTimer) scanTimer = setTimeout(scan, 120); }

  function apply() {
    const on = enabled || partyEnabled;
    if (on && !observer) {
      observer = new MutationObserver(schedule);
      observer.observe(document.body, { childList: true, subtree: true });
      schedule();
    } else if (!on && observer) {
      observer.disconnect();
      observer = null;
      stop();
    }
  }

  const sec = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Math.max(0, Number(v)) : d);
  const nicks = (v) => String(v || '').toLowerCase().split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  chrome.storage.sync.get({ autoAccept: false, autoAcceptParty: false, autoAcceptDelay: 1, autoAcceptAway: false, autoAcceptPartyDelay: 1, partyFrom: '' }, (s) => {
    enabled = !!s.autoAccept; partyEnabled = !!s.autoAcceptParty; delaySec = sec(s.autoAcceptDelay, 1);
    away = !!s.autoAcceptAway; partyDelay = sec(s.autoAcceptPartyDelay, 1); partyFrom = nicks(s.partyFrom);
    apply();
  });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'sync') return;
    if (c.autoAcceptDelay) delaySec = sec(c.autoAcceptDelay.newValue, 1);
    if (c.autoAcceptAway) away = !!c.autoAcceptAway.newValue;
    if (c.autoAcceptPartyDelay) partyDelay = sec(c.autoAcceptPartyDelay.newValue, 1);
    if (c.partyFrom) partyFrom = nicks(c.partyFrom.newValue);
    if (c.autoAccept) enabled = !!c.autoAccept.newValue;
    if (c.autoAcceptParty) partyEnabled = !!c.autoAcceptParty.newValue;
    if (c.autoAccept || c.autoAcceptParty) apply();
  });
})();
