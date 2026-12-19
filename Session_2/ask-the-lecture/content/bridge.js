// Lecture Lens - isolated-world content script (can use chrome.*).
// Relays messages between the side panel and main.js, and reports YouTube navigation.
(() => {
  'use strict';
  const TO_MAIN = 'lecture-lens-bridge';
  const FROM_MAIN = 'lecture-lens-main';

  if (window.__lectureLensBridge) {
    try { window.__lectureLensBridge.dispose(); } catch (e) { /* ignore */ }
  }

  const pending = new Map();
  let seq = 0;

  function onWindowMessage(e) {
    const m = e.data;
    if (e.source !== window || !m || m.source !== FROM_MAIN) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    p.resolve({ ok: m.ok, data: m.data, error: m.error });
  }
  window.addEventListener('message', onWindowMessage);

  // Ask the MAIN-world script to do something; resolves with {ok,data,error}.
  function callMain(type, payload, timeoutMs) {
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: { code: 'NO_MAIN', message: 'The page script did not answer.' } });
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      window.postMessage({ source: TO_MAIN, id, type, payload }, window.location.origin);
    });
  }

  const ROUTES = { LL_PING: ['ping', 1500], LL_LOAD: ['load', 60000], LL_SEEK: ['seek', 4000], LL_TIME: ['time', 4000], LL_ACCOUNT: ['account', 4000] };

  function onRuntimeMessage(msg, sender, sendResponse) {
    const route = msg && ROUTES[msg.type];
    if (!route) return false;
    if (msg.type === 'LL_SEEK') ignoreSeekUntil = Date.now() + 2000; // jumps made by Lecture Lens are not "rewinds"
    (async () => {
      const alive = await callMain('ping', null, 1000); // is main.js there?
      if (!alive.ok) return sendResponse(alive);
      sendResponse(await callMain(route[0], msg.payload, route[1]));
    })();
    return true; // async response
  }
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // Tell the panel when the YouTube SPA moves to another page.
  let lastHref = location.href;
  function notifyNav() {
    if (!chrome.runtime?.id) return dispose(); // extension was reloaded: this copy is orphaned
    if (location.href === lastHref) return;
    lastHref = location.href;
    try { chrome.runtime.sendMessage({ type: 'LL_NAV', href: location.href }).catch(() => {}); } catch (e) { /* panel closed */ }
  }
  const onNavFinish = () => { lastT = null; notifyNav(); };
  document.addEventListener('yt-navigate-finish', onNavFinish);
  const timer = setInterval(notifyNav, 1000); // backup URL-change detection

  // ---------- Struggle Spotter ----------
  // Counts how often each 30-second window of a video is rewatched after a backwards seek
  // of more than 5 seconds. Counts are kept only in chrome.storage.local ("rewind:<videoId>").
  const WIN = 30, MIN_BACK = 5, MAX_BACK = 600;
  let ignoreSeekUntil = 0, lastT = null, lastSaved = 0;
  const counts = new Map();   // videoId -> {windowIndex: count}
  const loading = new Map();  // videoId -> Promise (initial read from storage)
  let saveTimer = null;
  const videoId = () => { const u = new URL(location.href); return u.pathname === '/watch' ? u.searchParams.get('v') : null; };
  const adShowing = () => !!document.querySelector('#movie_player.ad-showing');
  const alive = () => !!(chrome.runtime && chrome.runtime.id);

  function loadCounts(id) {
    if (!loading.has(id)) {
      loading.set(id, chrome.storage.local.get('rewind:' + id).then((r) => {
        if (!counts.has(id)) counts.set(id, { ...((r['rewind:' + id] || {}).w || {}) });
      }).catch(() => { if (!counts.has(id)) counts.set(id, {}); }));
    }
    return loading.get(id);
  }
  async function onRewind(id, from, to) {
    await loadCounts(id);
    const w = counts.get(id);
    const first = Math.floor(to / WIN), last = Math.floor((from - 0.5) / WIN);
    for (let i = first; i <= last; i++) w[i] = Math.min(99, (w[i] || 0) + 1);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (alive()) chrome.storage.local.set({ ['rewind:' + id]: { w } }).catch(() => {});
    }, 1500);
  }
  function onSeeking(e) {
    try {
      if (!(e.target instanceof HTMLVideoElement)) return;
      const to = e.target.currentTime, from = lastT;
      lastT = to;
      const id = videoId();
      if (!id || from == null || adShowing() || Date.now() < ignoreSeekUntil) return;
      const back = from - to;
      if (back > MIN_BACK && back <= MAX_BACK) onRewind(id, from, to);
    } catch (err) { /* never break the page */ }
  }
  // "Welcome back": remember where you stopped. Saved while playing (every 10 s) and also the
  // moment you pause, switch tab, close the tab or leave the video, so the last seconds count.
  // Only videos of 5+ minutes are tracked, at most 20, and entries older than 7 days are dropped.
  // A video watched to 90% or more is removed (finished). Stored in "watching".
  let lastDuration = 0;
  let watching = {}; // in-memory copy, kept in step with storage (so saving on page close is one quick write)
  chrome.storage.local.get('watching').then((r) => { watching = r.watching || {}; }).catch(() => {});
  function savePosition() {
    try {
      const id = videoId();
      const dur = lastDuration;
      if (!id || lastT == null || !alive() || adShowing() || !isFinite(dur) || dur < 300) return;
      const now = Date.now();
      lastSaved = now;
      const m = { ...watching };
      if (lastT >= dur * 0.9) delete m[id];            // finished
      else if (lastT >= 20) {
        const title = (document.title || '').replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '');
        m[id] = { id, title, t: Math.floor(lastT), dur: Math.round(dur), ts: now };
      } else return;
      for (const k of Object.keys(m)) if (now - m[k].ts > 7 * 86400000) delete m[k];
      const keys = Object.keys(m).sort((a, b) => m[b].ts - m[a].ts);
      for (const k of keys.slice(20)) delete m[k];
      watching = m;
      chrome.storage.local.set({ watching: m }).catch(() => {});
    } catch (err) { /* ignore */ }
  }
  function onTimeUpdate(e) {
    try {
      if (!(e.target instanceof HTMLVideoElement) || adShowing()) return;
      lastT = e.target.currentTime;
      lastDuration = e.target.duration || 0;
      if (Date.now() - lastSaved > 10000) savePosition();
    } catch (err) { /* ignore */ }
  }
  const onPause = (e) => { if (e.target instanceof HTMLVideoElement && !adShowing()) { lastT = e.target.currentTime; savePosition(); } };
  const onHide = () => { if (document.visibilityState !== 'hidden') return; savePosition(); };
  const resetLast = () => { lastT = null; };
  const onStorage = (changes, area) => { // keep our counts in step with "Clear my data"
    if (area !== 'local') return;
    if (changes.watching) watching = changes.watching.newValue || {};
    for (const k of Object.keys(changes)) if (k.startsWith('rewind:')) {
      const id = k.slice(7);
      counts.set(id, { ...((changes[k].newValue || {}).w || {}) });
      loading.set(id, Promise.resolve());
    }
  };
  document.addEventListener('seeking', onSeeking, true);   // media events don't bubble: listen while capturing
  document.addEventListener('timeupdate', onTimeUpdate, true);
  document.addEventListener('pause', onPause, true);
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('yt-navigate-start', savePosition); // leaving the video: save before it resets
  document.addEventListener('emptied', resetLast, true);
  document.addEventListener('loadstart', resetLast, true);
  chrome.storage.onChanged.addListener(onStorage);

  function dispose() {
    document.removeEventListener('seeking', onSeeking, true);
    document.removeEventListener('timeupdate', onTimeUpdate, true);
    document.removeEventListener('pause', onPause, true);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', savePosition);
    document.removeEventListener('yt-navigate-start', savePosition);
    document.removeEventListener('emptied', resetLast, true);
    document.removeEventListener('loadstart', resetLast, true);
    try { chrome.storage.onChanged.removeListener(onStorage); } catch (e) { /* ignore */ }
    clearTimeout(saveTimer);
    clearInterval(timer);
    document.removeEventListener('yt-navigate-finish', onNavFinish);
    window.removeEventListener('message', onWindowMessage);
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (e) { /* ignore */ }
  }
  window.__lectureLensBridge = { dispose };
})();
