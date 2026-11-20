// FACEIT X — the wallpaper itself, in a frame under faceit.com. The file (picture, GIF or video) comes
// from the extension's IndexedDB as a blob URL; a live wallpaper (kind "scene") is drawn right here with
// WebGL (lib/blackhole.js). Dim and blur come from the popup's sliders. A video or a scene stops while
// the tab is hidden (it costs nothing in the background).
(() => {
  'use strict';
  const DEF = { glass: 0.45, dim: 0.35, blur: 0, speed: 1, quality: 'auto', fps: 60, view: 'side' };
  const shade = document.getElementById('shade');
  let media = null, url = null, scene = null, cur = '', opts = { ...DEF };

  function look() {
    shade.style.background = `rgba(0,0,0,${Math.max(0, Math.min(0.9, Number(opts.dim) || 0))})`;
    if (!media) return;
    const blur = Math.max(0, Math.min(24, Number(opts.blur) || 0));
    // a blurred picture fades at its edges: scale it up a little so the edges stay off screen
    media.style.filter = blur ? `blur(${blur}px)` : '';
    media.style.transform = blur ? `scale(${(1.02 + blur / 160).toFixed(3)})` : '';
    const speed = Math.max(0.25, Math.min(1, Number(opts.speed) || 1));
    if (media.tagName === 'VIDEO') media.playbackRate = speed;
    scene?.setSpeed(speed);
    scene?.setQuality(opts.quality);
    scene?.setFps(opts.fps);
    scene?.setView(opts.view);
  }
  function play() {
    if (media?.tagName !== 'VIDEO') return;
    if (document.hidden) media.pause();
    else media.play().catch(() => {});
  }
  async function show(meta) {
    const key = meta?.on && meta.key ? `${meta.key}:${meta.ver}` : '';
    if (key === cur) return look();
    cur = key;
    const old = media, oldUrl = url, oldScene = scene;
    media = url = scene = null;
    if (key && meta.kind === 'scene') {
      media = document.createElement('canvas');
      media.id = 'm';
      document.body.prepend(media);
      scene = window.FXScene?.start(media, { scene: meta.scene, budget: opts.quality, fps: opts.fps, view: opts.view }) || null;
      if (scene) requestAnimationFrame(() => media?.classList.add('on'));
      look();
    } else if (key) {
      const blob = await FXWpDb.get(meta.key).catch(() => null);
      if (blob && key === cur) {
        url = URL.createObjectURL(blob);
        media = document.createElement(meta.kind === 'video' ? 'video' : 'img');
        media.id = 'm';
        if (meta.kind === 'video') Object.assign(media, { muted: true, loop: true, autoplay: true, playsInline: true });
        else media.decoding = 'async';
        const ready = () => media?.classList.add('on');
        media.addEventListener(meta.kind === 'video' ? 'loadeddata' : 'load', ready, { once: true });
        media.src = url;
        document.body.prepend(media);
        look();
        play();
      }
    }
    // the old one leaves after the new one has faded in
    if (old) setTimeout(() => { oldScene?.stop(); old.remove(); if (oldUrl) URL.revokeObjectURL(oldUrl); }, 500);
  }

  chrome.storage.local.get(['fxWallpaper', 'fxWpOpts'], (v) => {
    opts = { ...DEF, ...(v.fxWpOpts || {}) };
    show(v.fxWallpaper || null);
  });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local') return;
    if (c.fxWpOpts) { opts = { ...DEF, ...(c.fxWpOpts.newValue || {}) }; look(); }
    if (c.fxWallpaper) show(c.fxWallpaper.newValue || null);
  });
  document.addEventListener('visibilitychange', play);
})();
