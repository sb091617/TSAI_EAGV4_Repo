// Lecture Lens - MAIN-world script. Runs inside YouTube's own page context,
// so it can use ytcfg, the player and YouTube's internal endpoints.
// It cannot use chrome.* APIs: it talks to bridge.js with window.postMessage.
(() => {
  'use strict';
  const TAG = '[Lecture Lens]';
  const FROM_BRIDGE = 'lecture-lens-bridge';
  const FROM_MAIN = 'lecture-lens-main';

  // If an older copy of this script is still alive (extension reloaded), retire it.
  if (window.__lectureLensMain) {
    try { window.__lectureLensMain.dispose(); } catch (e) { /* ignore */ }
  }

  class LLError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  // ---------- small helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, timeout, step = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }
  // Depth-first walk over any JSON-like object, in document order.
  function* walk(root) {
    const stack = [root];
    let n = 0;
    while (stack.length && n++ < 3e6) {
      const o = stack.pop();
      if (o && typeof o === 'object') {
        yield o;
        if (Array.isArray(o)) {
          for (let i = o.length - 1; i >= 0; i--) stack.push(o[i]);
        } else {
          const ks = Object.keys(o);
          for (let i = ks.length - 1; i >= 0; i--) stack.push(o[ks[i]]);
        }
      }
    }
  }
  const txt = (x) => (x == null ? '' : x.simpleText ?? (x.runs ? x.runs.map((r) => r.text).join('') : typeof x === 'string' ? x : x.content ?? ''));
  const clean = (s) => String(s).replace(/\s+/g, ' ').trim();
  const norm = (s) => clean(s).toLowerCase();
  function parseTs(s) {
    const p = String(s).trim().split(':').map(Number);
    return p.some(Number.isNaN) ? NaN : p.reduce((a, b) => a * 60 + b, 0);
  }

  // ---------- page data ----------
  function currentVideoId() {
    const u = new URL(location.href);
    return u.pathname === '/watch' ? u.searchParams.get('v') : null;
  }
  // get_transcript params are base64 protobuf that contain the video id.
  function paramsBelongTo(params, videoId) {
    try {
      const b64 = decodeURIComponent(params).replace(/-/g, '+').replace(/_/g, '/');
      return atob(b64).includes(videoId);
    } catch (e) { return false; }
  }
  function findTranscriptParams(data, videoId) {
    if (!data) return null;
    for (const o of walk(data)) {
      const p = o.getTranscriptEndpoint && o.getTranscriptEndpoint.params;
      if (typeof p === 'string') {
        if (paramsBelongTo(p, videoId)) return p;
      }
    }
    return null; // never use params that belong to another video
  }
  // Pull a JSON object assigned to a JS variable out of HTML text.
  function extractJson(html, name) {
    const m = new RegExp(name + '["\']?\\]?\\s*=\\s*').exec(html);
    if (!m) return null;
    const start = html.indexOf('{', m.index + m[0].length - 1);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
      }
    }
    return null;
  }
  // YouTube is a single-page app: window.ytInitialData can be stale after navigation,
  // so use it only if it matches this video, otherwise re-read the watch page HTML.
  async function getPageData(videoId) {
    let data = window.ytInitialData || null;
    let player = null;
    try {
      const mp = document.getElementById('movie_player');
      player = mp && mp.getPlayerResponse ? mp.getPlayerResponse() : null;
    } catch (e) { /* ignore */ }
    if (!player || !player.videoDetails || player.videoDetails.videoId !== videoId) player = null;
    let params = findTranscriptParams(data, videoId);
    if (!player || !params) {
      try {
        const res = await fetch('/watch?v=' + encodeURIComponent(videoId), { credentials: 'same-origin' });
        const html = await res.text();
        const freshData = extractJson(html, 'ytInitialData');
        const freshPlayer = extractJson(html, 'ytInitialPlayerResponse');
        if (freshData) { data = freshData; params = findTranscriptParams(freshData, videoId) || params; }
        if (freshPlayer && freshPlayer.videoDetails && freshPlayer.videoDetails.videoId === videoId) player = freshPlayer;
      } catch (e) { console.warn(TAG, 'could not re-read watch page', e); }
    }
    return { data, player, params };
  }
  function getTracks(player) {
    const list = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    return list.map((t) => ({
      id: t.vssId || t.languageCode + (t.kind || ''),
      lang: t.languageCode || '',
      name: txt(t.name) || t.languageCode || 'Unknown',
      auto: t.kind === 'asr',
      url: t.baseUrl,
    }));
  }
  // The video's spoken language: auto-generated captions are always in it.
  function originalLang(player, tracks) {
    const asr = tracks.find((t) => t.auto);
    if (asr) return asr.lang;
    const r = player && player.captions && player.captions.playerCaptionsTracklistRenderer;
    const at = r && r.audioTracks && r.audioTracks[r.defaultAudioTrackIndex || 0];
    const idx = at && (at.defaultCaptionTrackIndex != null ? at.defaultCaptionTrackIndex : at.captionTrackIndices && at.captionTrackIndices[0]);
    const raw = r && r.captionTracks && r.captionTracks[idx];
    return raw ? raw.languageCode : null;
  }
  // Default: the original-language manual track, then the browser's language, then English,
  // then auto-generated (original language first).
  function pickTrack(tracks, wantedId, uiLang, orig) {
    if (!tracks.length) return null;
    if (wantedId) { const t = tracks.find((x) => x.id === wantedId); if (t) return t; }
    const manual = tracks.filter((t) => !t.auto);
    const auto = tracks.filter((t) => t.auto);
    const base = (l) => String(l || '').toLowerCase().split('-')[0];
    const o = base(orig);
    return (
      (o && manual.find((t) => base(t.lang) === o)) ||
      manual.find((t) => base(t.lang) === uiLang) ||
      manual.find((t) => base(t.lang) === 'en') ||
      (o && auto.find((t) => base(t.lang) === o)) ||
      auto.find((t) => base(t.lang) === uiLang) ||
      auto.find((t) => base(t.lang) === 'en') ||
      manual[0] || auto[0]
    );
  }
  // Do two language labels mean the same track? ("English" vs "English (auto-generated)" do not.)
  const sameLang = (a, b) => {
    const x = norm(a), y = norm(b);
    if (x === y) return true;
    const base = (v) => v.replace(/\(.*?\)/g, '').trim();
    return /auto/.test(x) === /auto/.test(y) && base(x) === base(y);
  };

  // ---------- method (a): YouTube's get_transcript endpoint ----------
  // Learn how YouTube's own page calls get_transcript (its panel does this when
  // opened) so we can copy the exact headers/context. Only records, never changes requests.
  const realFetch = window.__llRealFetch || (window.__llRealFetch = window.fetch);
  // Kept in this closure only (memory): never on `window`, storage, console or disk.
  // Identity headers are dropped here and rebuilt fresh when needed.
  let template = null;
  const epFailed = new Set(); // request styles YouTube already rejected on this page
  const SENSITIVE = /^(authorization|cookie|x-goog-visitor-id|x-goog-authuser|x-origin|x-youtube-bootstrap-logged-in)$/i;
  function saveTemplate(url, headers, body) {
    try {
      const b = JSON.parse(body);
      if (!b || !b.context || !b.params) return;
      const safe = {};
      for (const k of Object.keys(headers)) if (!SENSITIVE.test(k)) safe[k] = headers[k];
      template = { url, headers: safe, context: b.context };
    } catch (e) { /* ignore */ }
  }
  // Remove secrets from any text before it is logged or shown.
  function redact(text, secrets) {
    let t = String(text).replace(/SAPISID\w*HASH\s+[\w-]+/g, '[redacted]');
    for (const s of secrets) if (s && String(s).length > 6) t = t.split(String(s)).join('[redacted]');
    return t;
  }
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (url && url.includes('/youtubei/v1/get_transcript')) {
        const headers = {};
        new Headers((init && init.headers) || (input && input.headers) || {}).forEach((v, k) => { headers[k] = v; });
        if (init && typeof init.body === 'string') saveTemplate(url, headers, init.body);
        else if (typeof Request !== 'undefined' && input instanceof Request) input.clone().text().then((b) => saveTemplate(url, headers, b)).catch(() => {});
      }
    } catch (e) { /* never break the page */ }
    return realFetch.apply(this, arguments);
  };

  async function sha1hex(s) {
    const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  // Signed-in YouTube requests carry a SAPISIDHASH header; cookies alone get rejected.
  async function sapisidAuth() {
    const c = {};
    for (const p of document.cookie.split('; ')) { const i = p.indexOf('='); if (i > 0) c[p.slice(0, i)] = p.slice(i + 1); }
    const ts = Math.floor(Date.now() / 1000), origin = location.origin, parts = [];
    const base = c.SAPISID || c['__Secure-3PAPISID'];
    if (base) parts.push('SAPISIDHASH ' + ts + '_' + (await sha1hex(`${ts} ${base} ${origin}`)));
    if (c['__Secure-1PAPISID']) parts.push('SAPISID1PHASH ' + ts + '_' + (await sha1hex(`${ts} ${c['__Secure-1PAPISID']} ${origin}`)));
    if (c['__Secure-3PAPISID']) parts.push('SAPISID3PHASH ' + ts + '_' + (await sha1hex(`${ts} ${c['__Secure-3PAPISID']} ${origin}`)));
    return parts.join(' ') || null;
  }
  // Try several request styles; log which one works (or why each failed).
  async function callTranscript(params) {
    const cfg = window.ytcfg;
    const get = (k) => (cfg && cfg.get ? cfg.get(k) : cfg && cfg.data_ ? cfg.data_[k] : undefined);
    const tpl = template;
    const context = (tpl && tpl.context) || get('INNERTUBE_CONTEXT');
    if (!context) throw new Error('ytcfg context not available');
    const key = get('INNERTUBE_API_KEY');
    const auth = await sapisidAuth();
    const headers = {
      'Content-Type': 'application/json',
      'X-Youtube-Client-Name': String(get('INNERTUBE_CONTEXT_CLIENT_NAME') || 1),
      'X-Youtube-Client-Version': String(get('INNERTUBE_CONTEXT_CLIENT_VERSION') || context.client?.clientVersion || ''),
      'X-Origin': location.origin,
    };
    if (context.client?.visitorData) headers['X-Goog-Visitor-Id'] = context.client.visitorData;
    if (auth) Object.assign(headers, { Authorization: auth, 'X-Goog-AuthUser': get('SESSION_INDEX') || '0', 'X-Youtube-Bootstrap-Logged-In': 'true' });
    // YouTube may reject this endpoint for every request style; don't keep hammering it.
    const attempts = [
      ['page-style request', '/youtubei/v1/get_transcript?prettyPrint=false'],
      ['request with API key', '/youtubei/v1/get_transcript?prettyPrint=false' + (key ? '&key=' + key : '')],
    ];
    if (tpl) attempts.unshift(['copy of YouTube\'s own request', tpl.url]);
    const todo = attempts.filter(([label]) => !epFailed.has(label.startsWith('copy') ? 'copy' : 'plain'));
    if (!todo.length) throw new Error('get_transcript skipped (rejected earlier on this page)');
    const secrets = [auth, context.client?.visitorData, ...(auth ? auth.split(/\s+/) : [])];
    const failures = [];
    for (const [label, url] of todo) {
      try {
        const h = label.startsWith('copy') ? { ...tpl.headers, ...(headers['X-Goog-Visitor-Id'] ? { 'X-Goog-Visitor-Id': headers['X-Goog-Visitor-Id'] } : {}), ...(auth ? { Authorization: auth, 'X-Goog-AuthUser': headers['X-Goog-AuthUser'] } : {}) } : headers;
        const res = await realFetch.call(window, url, { method: 'POST', credentials: 'same-origin', headers: h, body: JSON.stringify({ context, params }) });
        if (res.ok) { console.log(TAG, 'get_transcript OK via', label); return await res.json(); }
        failures.push(`${label}: HTTP ${res.status} ${redact((await res.text()).replace(/\s+/g, ' ').slice(0, 160), secrets)}`);
      } catch (e) { failures.push(`${label}: ${redact(e.message, secrets)}`); }
    }
    for (const [label] of todo) epFailed.add(label.startsWith('copy') ? 'copy' : 'plain');
    console.info(TAG, 'get_transcript rejected, using fallback. ' + failures.join(' | ') + ' (signedIn=' + !!auth + ', Authorization: [redacted])');
    throw new Error('get_transcript rejected (' + failures[0] + ')');
  }
  function findKeyValue(obj, key) {
    for (const o of walk(obj)) if (typeof o[key] === 'string') return o[key];
    return null;
  }
  function parseTranscript(resp) {
    const segments = [];
    let menu = [];
    for (const o of walk(resp)) {
      const r = o.transcriptSegmentRenderer;
      if (r) {
        const text = clean(txt(r.snippet));
        if (text) segments.push([Number(r.startMs) / 1000, text]);
      }
      const vm = o.transcriptSegmentViewModel; // newer layout, best effort
      if (vm) {
        const text = clean(txt(vm.simpleText || vm.snippet));
        const t = vm.startMs != null ? Number(vm.startMs) / 1000 : parseTs(txt(vm.timestamp || vm.startTimeText));
        if (text && !Number.isNaN(t)) segments.push([t, text]);
      }
      if (!menu.length && o.languageMenu) {
        const items = o.languageMenu.sortFilterSubMenuRenderer?.subMenuItems || [];
        menu = items.map((i) => ({ title: i.title || '', selected: !!i.selected, params: findKeyValue(i.continuation, 'params') }));
      }
    }
    return { segments, menu };
  }
  async function viaEndpoint(ctx) {
    if (!ctx.params) throw new Error('no transcript params on this page');
    let parsed = parseTranscript(await callTranscript(ctx.params));
    if (ctx.track && parsed.menu.length) {
      const want = parsed.menu.find((m) => norm(m.title) === norm(ctx.track.name));
      if (want && !want.selected && want.params) parsed = parseTranscript(await callTranscript(want.params));
    }
    const sel = parsed.menu.find((m) => m.selected);
    return { segments: parsed.segments, label: sel ? sel.title : null, menu: parsed.menu.map((m) => m.title) };
  }

  // ---------- method (b): read YouTube's own transcript panel ----------
  const SEG_SEL = 'ytd-transcript-segment-renderer, transcript-segment-view-model';
  // Today's YouTube uses PAmodern_transcript_view; the older id is kept as a fallback.
  const PANEL_IDS = ['PAmodern_transcript_view', 'engagement-panel-searchable-transcript'];
  const PANEL_SELS = PANEL_IDS.map((id) => `ytd-engagement-panel-section-list-renderer[target-id="${id}"]`);
  const EXPANDED = 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED';
  const HIDDEN = 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN';
  const ALL_PANELS = 'ytd-engagement-panel-section-list-renderer';
  // A transcript panel is: a known id, OR it contains transcript segments, OR its title is "Transcript".
  // (The visible panel can have no target-id at all.) Other panels (comments, chapters...) never match.
  function isTranscriptPanel(p) {
    if (PANEL_IDS.includes(p.getAttribute('target-id'))) return true;
    if (p.querySelector(SEG_SEL)) return true;
    const h = p.querySelector('ytd-engagement-panel-title-header-renderer');
    return !!h && /^transcript\b/i.test((h.textContent || '').trim());
  }
  const panels = () => [...document.querySelectorAll(ALL_PANELS)].filter(isTranscriptPanel);
  const onScreen = (p) => p.offsetWidth > 0; // display:none panels have no width
  const openPanels = () => panels().filter((p) => p.getAttribute('visibility') === EXPANDED || onScreen(p));
  // Segments of the panel(s) that are actually showing (never stale ones from a hidden panel).
  const segEls = () => { const o = openPanels(); return (o.length ? o : [document]).flatMap((r) => [...r.querySelectorAll(SEG_SEL)]); };
  const isOpen = () => openPanels().length > 0;
  const expander = () => document.querySelector('ytd-watch-metadata ytd-text-inline-expander, ytd-text-inline-expander#description-inline-expander');
  const descExpanded = () => { const e = expander(); return !!e && (e.hasAttribute('is-expanded') || e.isExpanded === true); };
  function readDomSegments() {
    const out = [];
    for (const el of segEls()) {
      const lines = (el.innerText || el.textContent || '').split('\n').map((l) => l.trim()).filter(Boolean);
      const ts = lines.find((l) => /^\d+(:\d{2})+$/.test(l));
      if (!ts) continue;
      const text = clean(lines.filter((l) => l !== ts && !/^\d+\s+(hours?|minutes?|seconds?)/i.test(l)).join(' '));
      const t = parseTs(ts);
      if (text && !Number.isNaN(t)) out.push([t, text]);
    }
    return out;
  }
  // Close YouTube's transcript panel, trying several ways until it is really gone.
  async function closePanel() {
    const strategies = [
      () => { // the panel's own close button
        for (const p of openPanels()) {
          const b = [...p.querySelectorAll('button')].find((x) => /close|hide/i.test(x.getAttribute('aria-label') || '')) || p.querySelector('#visibility-button button');
          if (b) b.click();
        }
      },
      () => { // YouTube's command handler, if this build has it
        const app = document.querySelector('ytd-app');
        if (app && typeof app.resolveCommand === 'function') for (const p of openPanels()) if (p.getAttribute('target-id')) app.resolveCommand({ changeEngagementPanelVisibilityAction: { targetId: p.getAttribute('target-id'), visibility: HIDDEN } });
      },
      () => { for (const p of openPanels()) { try { p.visibility = HIDDEN; } catch (e) { /* ignore */ } p.setAttribute('visibility', HIDDEN); } },
    ];
    for (const run of strategies) {
      if (!isOpen()) break;
      try { run(); } catch (e) { /* try the next way */ }
      await waitFor(() => !isOpen(), 700, 50);
    }
    if (panels().some(onScreen)) console.warn(TAG, 'could not close the transcript panel (still on screen)'); else console.info(TAG, 'transcript panel closed');
  }
  // YouTube reuses the transcript panel when you move to another video, so it can still hold the
  // PREVIOUS video's lines. A cheap signature of every segment on the page lets us tell old from new.
  function allSig() {
    const els = document.querySelectorAll(SEG_SEL);
    let h = 5381;
    for (const e of els) { const t = e.textContent; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; }
    return els.length + ':' + h;
  }
  const getLastRead = () => window.__llLastRead || null; // {videoId, sig}: survives re-injection
  const setLastRead = (videoId) => { window.__llLastRead = { videoId, sig: allSig() }; };
  const cancelled = (ctx) => { if (ctx && ctx.cancelled && ctx.cancelled()) throw new LLError('CANCELLED', 'A newer request replaced this one.'); };

  // The transcript panel's own language menu (best effort: YouTube's markup changes).
  const MENU_ITEMS = 'tp-yt-paper-item, a.yt-simple-endpoint, [role="option"], [role="menuitem"], yt-list-item-view-model';
  const segSig = () => { const e = segEls(); return e.length + '|' + (e[0] ? clean(e[0].textContent) : '') + '|' + (e.length ? clean(e[e.length - 1].textContent) : ''); };
  async function readLangMenu(panel, knownNames) {
    const footer = panel && (panel.querySelector('ytd-transcript-footer-renderer') || panel.querySelector('#footer'));
    const trig = footer && footer.querySelector('tp-yt-paper-button, yt-dropdown-menu button, button[aria-haspopup], [aria-haspopup="true"], [role="button"], button');
    if (!trig) return null;
    const current = clean(trig.innerText || trig.textContent || trig.getAttribute('aria-label') || '');
    // only touch it if it really is the language picker (never click some other footer button)
    const looksRight = !!trig.closest('yt-dropdown-menu, tp-yt-paper-dropdown-menu, yt-sort-filter-sub-menu-renderer') || knownNames.some((n) => sameLang(n, current));
    if (!looksRight) return null;
    trig.click();
    await sleep(350);
    let nodes = [...footer.querySelectorAll(MENU_ITEMS)];
    if (!nodes.length) nodes = [...document.querySelectorAll('tp-yt-iron-dropdown:not([aria-hidden="true"]) ' + MENU_ITEMS)];
    const items = nodes.map((el) => ({ el, name: clean(el.innerText || el.textContent || '') })).filter((i) => i.name);
    return { current, items, trig };
  }
  async function viaDom(ctx) {
    // A panel that is already open when we start is the user's own: read it, leave it open.
    // (Panels we open are always closed again before we finish.)
    if (isOpen() && segEls().length) {
      const lr = getLastRead();
      if (lr && ctx && lr.videoId !== ctx.videoId && lr.sig === allSig()) throw new Error('the open transcript panel still shows the previous video');
      const m = await readLangMenu(openPanels()[0], (ctx && ctx.names) || []).catch(() => null);
      if (m) { try { m.trig.click(); } catch (e) { /* ignore */ } }
      const segs = readDomSegments();
      if (ctx && segs.length) setLastRead(ctx.videoId);
      return { segments: segs, label: m && m.current };
    }
    // Lines that are already on the page before we open anything belong to some earlier video
    // (unless this very video was read just before, e.g. on Retry).
    const lr0 = getLastRead();
    const staleSig = document.querySelector(SEG_SEL) ? allSig() : null;
    const sameVideoAgain = !!(lr0 && ctx && lr0.videoId === ctx.videoId && lr0.sig === staleSig);
    // Remember the page state so we can put it back exactly.
    const scroller = document.scrollingElement || document.documentElement;
    const scrollTop = scroller.scrollTop;
    const wasExpanded = descExpanded();
    const focused = document.activeElement;
    // Keep the panel off-screen and invisible while we read it, so nothing flashes.
    const style = document.createElement('style');
    style.textContent = PANEL_SELS.concat([ALL_PANELS + ':has(transcript-segment-view-model, ytd-transcript-segment-renderer)']).map((x) => x + '{position:fixed!important;left:-10000px!important;top:0!important;width:420px!important;height:800px!important;opacity:0!important;pointer-events:none!important;}').join('\n');
    document.documentElement.appendChild(style);
    try {
      const findBtn = () => document.querySelector('ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"]');
      if (!findBtn() && !wasExpanded) {
        const more = expander() && expander().querySelector('#expand');
        if (more) { more.click(); await waitFor(findBtn, 1500, 50); }
      }
      const btn = findBtn();
      const panel = document.querySelector(PANEL_SELS[0]) || document.querySelector(PANEL_SELS[1]);
      if (btn) btn.click();
      else if (panel) panel.setAttribute('visibility', EXPANDED);
      else throw new Error('transcript panel not found');
      // Wait (up to 15 s) until real lines have rendered and the count has stopped growing.
      // Old lines left over from the previous video do not count: wait for the panel to change.
      let segments = [], last = -1, stable = 0;
      for (const end = Date.now() + 15000; Date.now() < end;) {
        cancelled(ctx);
        const fresh = !staleSig || sameVideoAgain || allSig() !== staleSig;
        const s = fresh ? readDomSegments() : [];
        if (s.length && s.length === last) { if (++stable >= 3) { segments = s; break; } } else { stable = 0; segments = s; }
        last = s.length;
        await sleep(250);
      }
      if (!segments.length) {
        throw new Error(staleSig && allSig() === staleSig && !sameVideoAgain
          ? 'transcript panel kept showing the previous video'
          : 'transcript panel did not show segments');
      }
      // Which language is the panel showing? Switch it to the one we want, if it differs.
      let label = null, menu = [];
      try {
        const m = await readLangMenu(openPanels()[0], (ctx && ctx.names) || []);
        if (m) {
          label = m.current || null;
          menu = m.items.map((i) => i.name);
          const want = ctx && ctx.track && m.items.find((i) => sameLang(i.name, ctx.track.name));
          if (want && !sameLang(m.current, ctx.track.name)) {
            const before = segSig();
            want.el.click();
            if (await waitFor(() => segEls().length && segSig() !== before, 8000, 200)) {
              let l2 = -1, st2 = 0;
              for (const e2 = Date.now() + 6000; Date.now() < e2 && st2 < 3;) { const n = readDomSegments().length; st2 = n === l2 ? st2 + 1 : 0; l2 = n; await sleep(250); }
              const s2 = readDomSegments();
              if (s2.length) { segments = s2; label = want.name; }
            }
          } else { try { m.trig.click(); } catch (e3) { /* ignore */ } await sleep(150); }
        }
      } catch (e) { if (e && e.code === 'CANCELLED') throw e; console.info(TAG, 'language menu not readable:', e && e.message); }
      if (ctx) setLastRead(ctx.videoId);
      return { segments, label, menu };
    } finally {
      await closePanel();
      style.remove();
      // Put the description back the way it was, then the scroll position.
      const now = descExpanded();
      const e = expander();
      if (e && now !== wasExpanded) { const b = e.querySelector(wasExpanded ? '#expand' : '#collapse'); if (b) b.click(); }
      await sleep(100);
      scroller.scrollTop = scrollTop;
      try { if (focused && focused.focus) focused.focus({ preventScroll: true }); } catch (e2) { /* ignore */ }
    }
  }

  // ---------- method (c): caption track URL (often empty without a token) ----------
  async function viaTrack(ctx) {
    if (!ctx.track || !ctx.track.url) throw new Error('no caption track');
    const u = new URL(ctx.track.url, location.origin);
    u.searchParams.set('fmt', 'json3');
    const res = await fetch(u.toString(), { credentials: 'same-origin' });
    const body = await res.text();
    if (!res.ok || !body.trim()) throw new Error('caption track returned nothing (HTTP ' + res.status + ')');
    const segments = [];
    for (const ev of JSON.parse(body).events || []) {
      if (!ev.segs) continue;
      const text = clean(ev.segs.map((s) => s.utf8 || '').join(''));
      if (text) segments.push([(ev.tStartMs || 0) / 1000, text]);
    }
    return { segments, label: ctx.track.name };
  }

  // ---------- load: run the fallback chain ----------
  // One load at a time: a newer request waits for the older one to finish tidying up
  // (it would otherwise fight over YouTube's transcript panel) and makes it stop early.
  let loadGen = 0, loadQueue = Promise.resolve();
  let prevLoaded = null; // {videoId, key} of the last transcript we returned
  const segKey = (segs) => segs.length + '|' + segs.slice(0, 3).map((x) => x[1]).join('¶') + '|' + segs[segs.length - 1][1];
  function load(args) {
    const mine = ++loadGen;
    const run = loadQueue.catch(() => {}).then(() => doLoad(args, () => mine !== loadGen));
    loadQueue = run;
    return run;
  }
  async function doLoad({ videoId, uiLang, trackId }, isCancelled) {
    if (isCancelled()) throw new LLError('CANCELLED', 'A newer request replaced this one.');
    if (location.pathname.startsWith('/shorts/')) throw new LLError('SHORTS', "Shorts aren't supported. Open it as a normal video.");
    videoId = videoId || currentVideoId();
    if (!videoId) throw new LLError('FAILED', 'No video found on this page.');
    const { player, params } = await getPageData(videoId);
    const vd = player && player.videoDetails;
    if (vd && (vd.isLive || vd.isUpcoming)) throw new LLError('LIVE', "This is a live stream or premiere, so there's no transcript yet.");
    const tracks = getTracks(player);
    if (!tracks.length && !params) throw new LLError('NO_CAPTIONS', 'This video has no captions, so there is nothing to search.');
    let track = pickTrack(tracks, trackId, uiLang || 'en', originalLang(player, tracks));
    if (!track && trackId) track = { id: trackId, name: trackId }; // language chosen from the panel's own menu
    const ctx = { track, params, explicit: !!trackId, names: tracks.map((t) => t.name), videoId, cancelled: isCancelled };
    const chain = [
      ['transcript endpoint', viaEndpoint],
      ['transcript panel (DOM)', viaDom],
      ['caption track URL', viaTrack],
    ];
    const problems = [];
    let suspect = null; // a result whose language label does not fit this video's tracks
    const build = (name, res, segments) => {
      segments.sort((a, b) => a[0] - b[0]);
      const video = document.querySelector('video');
      const duration = Number(vd && vd.lengthSeconds) || (video && video.duration) || segments[segments.length - 1][0] + 5;
      const languages = tracks.length ? tracks.map((t) => ({ id: t.id, name: t.name })) : (res.menu || []).map((n) => ({ id: n, name: n }));
      return {
        videoId, method: name, segments, duration,
        title: (vd && vd.title) || document.title,
        languages,
        selected: track ? track.id : null,
        language: res.label || (track && track.name) || null, // what was really loaded
      };
    };
    for (let attempt = 0; attempt < 2; attempt++) { // the whole chain gets a second go after ~2 s
      if (attempt) { console.info(TAG, 'all methods failed, retrying once in 2 s'); await sleep(2000); }
      for (const [name, fn] of chain) {
        if (isCancelled()) throw new LLError('CANCELLED', 'A newer request replaced this one.');
        try {
          const res = await fn(ctx);
          const segments = res && res.segments;
          if (segments && segments.length) {
            // Never hand back the previous video's transcript.
            if (prevLoaded && prevLoaded.videoId !== videoId && prevLoaded.key === segKey(segments)) {
              problems.push(name + ': lines identical to the previous video (stale)');
            } else if (tracks.length && res.label && !tracks.some((t) => sameLang(t.name, res.label))) {
              // The panel says a language this video does not have: probably leftovers. Try the other methods first.
              suspect = suspect || build(name, res, segments);
              problems.push(name + ': language "' + res.label + '" is not one of this video\'s tracks');
            } else {
              console.log(TAG, 'transcript loaded via', name, '-', segments.length, 'lines');
              prevLoaded = { videoId, key: segKey(segments) };
              return build(name, res, segments);
            }
          } else problems.push(name + ': empty');
        } catch (e) {
          if (e && e.code === 'CANCELLED') throw e;
          problems.push(name + ': ' + (e && e.message));
        }
        console.info(TAG, 'method failed ->', problems[problems.length - 1]);
      }
      if (suspect) { // nothing better turned up: use it, the panel will show which language it really is
        console.info(TAG, 'using the transcript whose language label looked odd');
        prevLoaded = { videoId, key: segKey(suspect.segments) };
        return suspect;
      }
    }
    throw new LLError('FAILED', 'Could not load the transcript. ' + problems.join(' | '));
  }

  // ---------- player control ----------
  function seek(t) {
    const mp = document.getElementById('movie_player');
    if (mp && typeof mp.seekTo === 'function') { mp.seekTo(t, true); return; }
    const v = document.querySelector('video');
    if (!v) throw new LLError('FAILED', 'The video player was not found.');
    v.currentTime = t;
  }
  function currentTime() {
    const mp = document.getElementById('movie_player');
    if (mp && typeof mp.getCurrentTime === 'function') return mp.getCurrentTime();
    const v = document.querySelector('video');
    if (v) return v.currentTime;
    throw new LLError('FAILED', 'The video player was not found.');
  }

  // ---------- signed-in account name (first run greeting) ----------
  // Best effort, reads only what is already on the page: no network requests, nothing logged.
  const GENERIC_NAME = /^(avatar|account|profile|sign in|you|your channel|image)\b/i;
  function accountFirstName() {
    const cfg = window.ytcfg;
    const logged = cfg && cfg.get ? cfg.get('LOGGED_IN') : undefined;
    if (logged === false) return { signedIn: false, name: null };
    let raw = null;
    try {
      for (const o of walk(window.ytInitialData || {})) {
        const a = o.activeAccountHeaderRenderer;
        if (a && a.accountName) { raw = txt(a.accountName); break; }
      }
    } catch (e) { /* ignore */ }
    if (!raw) { // the account menu, if YouTube has already drawn it
      const n = document.querySelector('ytd-active-account-header-renderer #account-name');
      raw = n && n.textContent;
    }
    raw = clean(raw || '');
    if (!raw || raw.length > 60 || GENERIC_NAME.test(raw)) return { signedIn: !!logged, name: null };
    const first = raw.split(' ')[0];
    // only a plain first name: letters (any language), no handles like @name, no emoji or digits
    return { signedIn: !!logged, name: /^[\p{L}][\p{L}\p{M}'’.\-]{0,29}$/u.test(first) ? first : null };
  }

  // ---------- messaging with bridge.js ----------
  const handlers = {
    ping: async () => ({ videoId: currentVideoId() }),
    load: (p) => load(p || {}),
    seek: async (p) => { seek(Number(p.t)); return {}; },
    time: async () => ({ t: currentTime() }),
    account: async () => accountFirstName(),
  };
  function reply(id, ok, data, error) {
    window.postMessage({ source: FROM_MAIN, id, ok, data, error }, window.location.origin);
  }
  async function onMessage(e) {
    const m = e.data;
    if (e.source !== window || !m || m.source !== FROM_BRIDGE || !handlers[m.type]) return;
    try {
      reply(m.id, true, await handlers[m.type](m.payload));
    } catch (err) {
      console.info(TAG, m.type, 'failed:', err && err.message);
      reply(m.id, false, null, { code: err.code || 'FAILED', message: err.message || String(err) });
    }
  }
  window.addEventListener('message', onMessage);
  window.__lectureLensMain = { dispose: () => window.removeEventListener('message', onMessage) };
})();
