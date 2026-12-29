// FACEIT is a SPA. Keep the action on the current match, including recycled table rows.
(() => {
  if (window.__fxReplay) return;
  window.__fxReplay = true;
  const ru = /^\/ru\//i.test(location.pathname);
  const title = ru ? 'Смотреть демо в FACEIT X · 2D / 3D' : 'Watch demo in FACEIT X · 2D / 3D';
  const actions = new Map();
  const style = document.createElement('style');
  style.textContent = `
    .fx-replay-cell { position:relative !important; min-width:154px !important }
    .fx-replay-cell > .fx-match-poster { padding-right:42px !important }
    button.fx-replay, .fx-replay-cell > button.fx-replay {
      all:unset; box-sizing:border-box; display:flex; align-items:center; justify-content:center;
      visibility:visible !important; cursor:pointer; pointer-events:auto; position:relative;
      gap:10px; height:40px; width:100%; margin:6px 0; border:1px solid #414143;
      border-radius:99px; background:#1b1b1c; color:#f5f4f2; font:650 13px/1 ${FXUI.SANS};
      transition:background .15s,color .15s; white-space:nowrap; text-shadow:none;
    }
    button.fx-replay::before {
      content:""; width:26px; height:26px; border-radius:50%;
      background:linear-gradient(#ff534c,#ff534c); flex:none;
    }
    button.fx-replay::after {
      content:""; width:10px; height:12px; background:#151516;
      clip-path:polygon(0 0,100% 50%,0 100%); position:absolute;
      left:calc(50% - 4px);
    }
    button.fx-replay.fx-room::before { display:none }
    button.fx-replay.fx-room::after { display:none }
    button.fx-replay .fx-play {
      display:grid;place-items:center;width:25px;height:25px;border-radius:50%;background:#ff534c;
    }
    button.fx-replay .fx-play::after {content:"";width:9px;height:11px;background:#151516;clip-path:polygon(0 0,100% 50%,0 100%);margin-left:2px}
    button.fx-replay .fx-modes { font:700 11px/1 ${FXUI.MONO}; letter-spacing:.06em; border-left:1px solid #7778; padding-left:10px }
    button.fx-replay.fx-room {background:radial-gradient(circle,#ffffff14 1px,transparent 1.3px) 0 0 / 6px 6px,#1b1b1c}
    .fx-replay-cell > button.fx-replay { position:absolute; top:50%; transform:translateY(-50%); right:6px; z-index:8; width:32px; height:32px; margin:0 }
    .fx-replay-cell > button.fx-replay::before {width:22px;height:22px}
    button.fx-replay:hover,.fx-replay-cell > button.fx-replay:hover {background:#eeede8;color:#151516}
    button.fx-replay:focus-visible {outline:2px solid #ff534c; outline-offset:2px}
  `;
  document.documentElement.append(style);

  function attach(host, id, room) {
    let button = actions.get(host);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'fx-replay' + (room ? ' fx-room' : '');
      button.title = title;
      button.setAttribute('aria-label', title);
      if (room) {
        const icon = document.createElement('span'), modes = document.createElement('span');
        icon.className = 'fx-play';
        modes.className = 'fx-modes';
        modes.textContent = '2D / 3D';
        button.append(icon, ru ? 'Смотреть в FACEIT X' : 'Watch in FACEIT X', modes);
      }
      button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (event.isTrusted) chrome.runtime.sendMessage({type:'replay:open', id:button.dataset.match});
      });
      button.addEventListener('keydown', event => event.stopPropagation());
      actions.set(host,button);
    }
    if (button.dataset.match !== id) button.dataset.match = id;
    if (room) {
      if (host.nextElementSibling !== button) host.after(button);
    } else {
      host.classList.add('fx-replay-cell');
      if (button.parentElement !== host) host.append(button);
    }
  }

  function scan() {
    const keep = new Set();
    const room = location.pathname.match(/\/cs2\/room\/(1-[a-f0-9-]{36})(?:\/|$)/i);
    if (room) {
      const controls = [...document.querySelectorAll('button:not(.fx-replay),a[href],[role="button"]')];
      const native = controls.find(el => {
        const label = (el.getAttribute('aria-label') || el.textContent).trim().replace(/\s+/g,' ');
        return /^(?:(?:смотреть|скачать) (?:демо|демку|запись)|(?:watch|download) (?:match )?demo)$/i.test(label) && el.getClientRects().length;
      });
      if (native) {
        let host = native;
        // A narrow icon or text button may be wrapped in a full-width action row.
        const parent = native.parentElement;
        if (parent.childElementCount === 1 && getComputedStyle(parent).display === 'flex' &&
            getComputedStyle(parent).flexDirection === 'row') host = parent;
        keep.add(host);
        attach(host,room[1].toLowerCase(),true);
      }
    } else if (FXUI.PROFILE_MATCHES.test(location.pathname) && !/\/csgo(?:\/|$)/i.test(location.pathname)) {
      for (const {row,id} of FXUI.profileMatchRows()) {
        const host = row.firstElementChild;
        if (host) { keep.add(host); attach(host,id,false); }
      }
    }
    for (const [host,button] of actions) {
      if (keep.has(host)) continue;
      host.classList.remove('fx-replay-cell');
      button.remove();
      actions.delete(host);
    }
  }
  const schedule = FXSched(scan,250,900);
  new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['href']});
  window.addEventListener('popstate',schedule);
  setInterval(schedule,3000);
  schedule();
})();
