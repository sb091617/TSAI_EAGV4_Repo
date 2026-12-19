// Lecture Lens side panel: follows the active tab, loads the transcript, searches it,
// keeps notes, and gives a few gentle learning nudges. All data stays in chrome.storage.local.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const L = window.LLLogic, D = window.LLData, S = window.LLSearch;
  const el = {};
  for (const id of ['lang', 'gear', 'greet', 'cards', 'tabs', 'tabSearch', 'tabNotes', 'tabAsk', 'paneAsk', 'openOptions', 'noteCount', 'addNote', 'paneSearch', 'paneNotes',
    'paneSettings', 'state', 'stateText', 'retry', 'tool', 'langInfo', 'scopeThis', 'scopeAll', 'q', 'heat', 'legend', 'meta', 'more', 'moreText',
    'showAll', 'results', 'composer', 'composerLabel', 'noteText', 'noteSave', 'noteCancel', 'noteMsg', 'noteEmpty', 'noteList',
    'exportOne', 'exportAll', 'setName', 'swatches', 'storageInfo', 'clearData', 'clearMsg', 'previewRevisit', 'resetName', 'settingsBack', 'hints', 'hintText', 'changeKeys']) el[id] = $(id);

  const UI_LANG = (navigator.language || 'en').toLowerCase().split('-')[0];
  const MAX_SHOWN = 400;   // rows shown before "Show all"
  const GROUP_ROWS = 5;    // rows per lecture before "Show more" (All lectures)
  const cache = new Map(); // "tabId:videoId" -> loaded transcript
  const st = {
    tabId: null, videoId: null, key: null, status: 'idle', data: null, index: null, token: 0, matches: [],
    watch: false, title: '', rewind: {}, handled: [],
  };
  let scope = 'this';      // 'this' | 'all'
  let settings = { name: '', accent: 'blue', nameAsked: false };
  let settingsOpen = false;
  let curTab = 'search';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmtTime = L.fmtTime;
  const cleanTitle = (t) => String(t || '').replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '').trim();

  // ---------- views ----------
  function applyView() {
    el.tabs.hidden = settingsOpen || !st.watch;
    el.paneSearch.hidden = settingsOpen || (st.watch && curTab !== 'search');
    el.paneNotes.hidden = settingsOpen || !st.watch || curTab !== 'notes';
    el.paneAsk.hidden = settingsOpen || !st.watch || curTab !== 'ask';
    el.paneSettings.hidden = !settingsOpen;
    el.hints.hidden = settingsOpen || !st.watch;
    el.tool.hidden = !st.watch;
    // the status message belongs to "this video"; on a watch page it hides once loaded or in All lectures
    el.state.hidden = st.watch && (scope === 'all' || st.status === 'ready');
    el.langInfo.hidden = !(st.status === 'ready' && scope === 'this' && el.langInfo.textContent);
    el.tabSearch.setAttribute('aria-selected', String(curTab === 'search'));
    el.tabNotes.setAttribute('aria-selected', String(curTab === 'notes'));
    el.tabAsk.setAttribute('aria-selected', String(curTab === 'ask'));
    el.scopeThis.setAttribute('aria-pressed', String(scope === 'this'));
    el.scopeAll.setAttribute('aria-pressed', String(scope === 'all'));
  }
  // A status message about the transcript. On a watch page the search box stays usable (All lectures).
  function showMessage(text, { retry = false } = {}) {
    el.stateText.textContent = text;
    el.retry.hidden = !retry;
    el.lang.hidden = true;
    el.heat.hidden = true; el.legend.hidden = true; el.more.hidden = true;
    applyView();
  }
  function setTab(name) { curTab = name; applyView(); }

  // ---------- talking to the YouTube tab ----------
  async function trySend(tabId, msg) {
    try { return await chrome.tabs.sendMessage(tabId, msg); } catch (e) { return null; }
  }
  // If the tab was opened before the extension was installed/reloaded, inject our scripts.
  async function inject(tabId) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/main.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'] });
  }
  async function sendToTab(tabId, msg) {
    let r = await trySend(tabId, msg);
    if (!r || (r.ok === false && r.error && r.error.code === 'NO_MAIN')) {
      try { await inject(tabId); } catch (e) {
        return { ok: false, error: { code: 'FAILED', message: "I couldn't reach this tab. Reload the YouTube tab and try again." } };
      }
      await sleep(250);
      r = await trySend(tabId, msg);
    }
    return r || { ok: false, error: { code: 'FAILED', message: "The YouTube page isn't answering. Reload the tab and press Try again." } };
  }
  async function seekTo(t) {
    if (st.tabId == null) return;
    const res = await sendToTab(st.tabId, { type: 'LL_SEEK', payload: { t } });
    if (!res.ok) el.meta.textContent = (res.error && res.error.message) || "I couldn't move the video just now.";
  }
  // Open a video at a time: seek if it is the current one, otherwise use the current YouTube tab (or a new one).
  async function openVideoAt(id, t) {
    if (st.watch && st.videoId === id && st.tabId != null) return seekTo(t);
    const url = L.ytLink(id, t);
    try {
      const [a] = await chrome.tabs.query({ active: true, currentWindow: true });
      let onYouTube = false;
      try { onYouTube = !!a && new URL(a.url).hostname === 'www.youtube.com'; } catch (e) { /* no url */ }
      if (onYouTube) await chrome.tabs.update(a.id, { url });
      else await chrome.tabs.create({ url });
    } catch (e) {
      el.meta.textContent = "I couldn't open that video. Try opening it from YouTube.";
    }
  }

  // ---------- loading a video ----------
  async function loadVideo(tabId, videoId, { trackId = null, force = false } = {}) {
    const key = `${tabId}:${videoId}`;
    const token = ++st.token;
    if (st.videoId !== videoId) window.dispatchEvent(new Event('ll-video-changed')); // Ask tab clears its old answer
    Object.assign(st, { tabId, videoId, key, matches: [], watch: true });
    if (!force && !trackId && cache.has(key)) return ready(cache.get(key));

    st.status = 'loading';
    st.data = null; st.index = null;
    showMessage('Loading the transcript…');
    runSearch();
    const slow = setTimeout(() => { if (st.token === token) showMessage('Still loading… long videos can take a few seconds.'); }, 6000);
    const res = await sendToTab(tabId, { type: 'LL_LOAD', payload: { videoId, uiLang: UI_LANG, trackId } });
    clearTimeout(slow);
    if (st.token !== token) return; // moved on to another video

    if (res.ok && res.data && res.data.videoId !== videoId) { // never show another video's transcript
      res.ok = false; res.error = { code: 'FAILED', message: 'YouTube gave me another video\'s transcript.' };
    }
    if (res.ok) {
      if (!trackId) cache.set(key, res.data);
      return ready(res.data);
    }
    st.status = 'error';
    const err = res.error || {};
    if (err.code === 'NO_CAPTIONS') showMessage("This video doesn't have captions, so there's nothing to search here. Your notes still work, though.");
    else if (err.code === 'LIVE') showMessage("This is a live stream or premiere, so there's no transcript yet. Come back once it's over.");
    else if (err.code === 'SHORTS') showMessage("Shorts aren't supported. Open it as a normal video.");
    else showMessage("Hmm, the transcript didn't load this time. " + (err.message || ''), { retry: true });
    runSearch();
  }

  function ready(data) {
    st.status = 'ready';
    st.data = data;
    st.index = S.build(data.segments);
    if (data.title) st.title = data.title;
    el.lang.replaceChildren(...data.languages.map((l) => new Option(l.name, l.id, false, l.id === data.selected)));
    el.lang.hidden = data.languages.length < 2;
    el.langInfo.textContent = languageNote(data);
    applyView();
    el.q.value = '';
    runSearch();
    if (curTab === 'search' && !composing && !editingId && scope === 'this' && !settingsOpen) el.q.focus();
    // Lecture Memory: remember this transcript (last 30 videos). Failure here is never fatal.
    D.saveLecture(data).catch((e) => console.info('[Lecture Lens] could not cache transcript:', e && e.message));
    D.touchMeta(data.videoId, data.title).catch(() => {});
  }

  // "Transcript: Hindi (auto-generated)": say plainly which language really loaded.
  function languageNote(data) {
    const norm = (x) => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const same = (a, b) => { const x = norm(a), y = norm(b); const base = (v) => v.replace(/\(.*?\)/g, '').trim(); return x === y || (/auto/.test(x) === /auto/.test(y) && base(x) === base(y)); };
    if (!data.language) return 'Transcript language: not reported by YouTube';
    const wanted = (data.languages.find((l) => l.id === data.selected) || {}).name;
    const miss = wanted && !same(wanted, data.language) ? ` (I couldn't switch to ${wanted}; pick it on YouTube if you need it)` : '';
    return `Transcript: ${data.language}${miss}`;
  }

  // ---------- search: shared row builder ----------
  function snippetRow(m, text, label, onClick, badge) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hit';
    b.tabIndex = -1; // arrow keys drive the list; Tab stays in the search box
    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = label;
    const snip = document.createElement('span');
    snip.className = 'snip';
    const from = Math.max(0, m.pos - 40), to = Math.min(text.length, m.pos + m.len + 60);
    const mark = document.createElement('mark');
    if (m.fuzzy) mark.className = 'fuzzy';
    mark.textContent = text.slice(m.pos, m.pos + m.len);
    snip.append((from > 0 ? '…' : '') + text.slice(from, m.pos), mark, text.slice(m.pos + m.len, to) + (to < text.length ? '…' : ''));
    b.append(time, snip);
    if (badge) { const bd = document.createElement('span'); bd.className = 'badge'; bd.textContent = badge; b.append(bd); }
    b.addEventListener('click', onClick);
    li.append(b);
    return li;
  }

  // ---------- search: this video ----------
  const BATCH = MAX_SHOWN;
  let rendered = 0; // result rows in the list
  let active = -1;  // keyboard-selected row
  let searchId = 0; // bumped on every search / video change; cancels a running "Show all"

  function renderMore(limit) {
    const frag = document.createDocumentFragment();
    const end = Math.min(st.matches.length, limit);
    for (; rendered < end; rendered++) {
      const m = st.matches[rendered], i = rendered;
      frag.append(snippetRow(m, st.index.text, fmtTime(m.t), () => { setActive(i); seekTo(m.t); }));
    }
    el.results.append(frag);
    updateMore();
  }
  function updateMore() {
    const n = st.matches.length;
    el.more.hidden = rendered >= n;
    el.moreText.textContent = `Showing first ${rendered.toLocaleString()} of ${n.toLocaleString()} matches. Type more words to narrow down.`;
  }
  // "Show all": add the remaining rows in batches so the panel never freezes.
  function showAll() {
    el.showAll.disabled = true;
    const id = searchId;
    (function step() {
      if (id !== searchId) return; // a new search or video started
      renderMore(rendered + BATCH);
      if (rendered < st.matches.length) requestAnimationFrame(step); else el.showAll.disabled = false;
    })();
  }
  function setActive(i) {
    const rows = el.results.children;
    if (rows[active] && rows[active].firstChild) rows[active].firstChild.classList.remove('active');
    active = i;
    if (rows[i] && rows[i].firstChild) { rows[i].firstChild.classList.add('active'); rows[i].scrollIntoView({ block: 'nearest' }); }
  }

  function runSearch() {
    searchId++;
    el.results.replaceChildren();
    rendered = 0; active = -1;
    el.showAll.disabled = false; // fresh search: back to the first 400 only
    el.more.hidden = true;
    const query = el.q.value.trim();
    if (scope === 'all') return runAllSearch(query);
    el.legend.hidden = true;
    if (!st.index) {
      st.matches = [];
      el.meta.textContent = st.status === 'loading' ? '' : 'No transcript to search in this video. Try “All lectures”.';
      drawHeat();
      return;
    }
    if (!query) {
      st.matches = [];
      drawHeat();
      el.meta.textContent = `${st.data.segments.length.toLocaleString()} lines loaded (${st.data.method}). Type to search.`;
      return;
    }
    const t0 = performance.now();
    st.matches = S.find(st.index, query);
    const ms = performance.now() - t0;
    const n = st.matches.length;
    const took = ms < 10 ? ms.toFixed(1) : Math.round(ms);
    el.meta.textContent = n
      ? `${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'} in ${took} ms`
      : `No matches in ${took} ms. Try fewer words. I forgive small typos too.`;
    renderMore(BATCH);
    drawHeat();
  }

  // ---------- search: all lectures (cached transcripts + your notes) ----------
  async function runAllSearch(query) {
    st.matches = [];
    drawHeat();
    if (!query) {
      el.meta.textContent = 'Search every lecture you have opened (the last 30) and all your notes.';
      return;
    }
    const mySearch = searchId;
    el.meta.textContent = 'Searching your lectures…';
    try {
      const [lectures, notesBy, titles] = await Promise.all([D.getLectures(), D.getAllNotes(), D.titles()]);
      const t0 = performance.now();
      const groups = new Map();
      const group = (id, title, duration) => {
        if (!groups.has(id)) groups.set(id, { id, title: title || (titles[id] && titles[id].title) || `Video ${id}`, duration, rows: [], notes: 0 });
        return groups.get(id);
      };
      for (const rec of lectures) {
        if (!rec.index) { rec.index = S.build(rec.segments); await sleep(0); } // build once, let the UI breathe
        if (mySearch !== searchId) return;
        const ms = S.find(rec.index, query);
        if (!ms.length) continue;
        const g = group(rec.videoId, rec.title, rec.duration);
        for (const m of ms) g.rows.push({ m, text: rec.index.text, note: false });
      }
      for (const id of Object.keys(notesBy)) {
        const ns = [...notesBy[id]].sort((a, b) => a.t - b.t);
        const idx = S.build(ns.map((n) => [n.t, n.text]));
        const ms = S.find(idx, query);
        if (!ms.length) continue;
        const g = group(id, null, 0);
        g.notes = ms.length;
        g.rows.unshift(...ms.map((m) => ({ m, text: idx.text, note: true }))); // your notes first
      }
      const out = [...groups.values()].sort((a, b) => (b.id === st.videoId) - (a.id === st.videoId) || (b.rows.length - a.rows.length));
      if (mySearch !== searchId) return;
      renderGroups(out, performance.now() - t0);
    } catch (e) {
      el.meta.textContent = "I couldn't search your saved lectures: " + (e.message || e);
    }
  }
  function renderGroups(groups, ms) {
    const total = groups.reduce((a, g) => a + g.rows.length, 0);
    const took = ms < 10 ? ms.toFixed(1) : Math.round(ms);
    el.meta.textContent = total
      ? `${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'} in ${groups.length} ${groups.length === 1 ? 'lecture' : 'lectures'} in ${took} ms`
      : `Nothing found in ${took} ms. Lectures are saved as you open them, so open a few more and I'll search them too.`;
    const frag = document.createDocumentFragment();
    for (const g of groups) {
      const li = document.createElement('li');
      li.className = 'group';
      const head = document.createElement('div');
      head.className = 'ghead';
      const t = document.createElement('span'); t.className = 'gt'; t.textContent = g.title; t.title = g.title;
      const c = document.createElement('span'); c.className = 'gc';
      c.textContent = `${g.rows.length} ${g.rows.length === 1 ? 'match' : 'matches'}` + (g.notes ? ` · ${g.notes} in notes` : '');
      head.append(t, c);
      const ol = document.createElement('ol');
      ol.className = 'grows';
      let shown = 0;
      const more = document.createElement('button');
      more.type = 'button'; more.className = 'more-btn';
      const addRows = (n) => {
        const f = document.createDocumentFragment();
        for (const r of g.rows.slice(shown, shown + n)) {
          f.append(snippetRow(r.m, r.text, fmtTime(r.m.t), () => openVideoAt(g.id, r.m.t), r.note ? 'note' : ''));
        }
        shown = Math.min(g.rows.length, shown + n);
        ol.append(f);
        more.hidden = shown >= g.rows.length;
        more.textContent = `Show ${Math.min(50, g.rows.length - shown)} more`;
      };
      more.addEventListener('click', () => addRows(50));
      addRows(GROUP_ROWS);
      li.append(head, ol, more);
      frag.append(li);
    }
    el.results.replaceChildren(frag);
  }

  // ---------- heatmap: matches (accent) + rewatched "tricky" spots (warm) ----------
  const spots = () => L.struggleRanges(st.rewind);
  function drawHeat() {
    const c = el.heat;
    const dur = st.data && st.data.duration;
    const sp = scope === 'this' && dur ? spots() : [];
    c.hidden = !(scope === 'this' && dur && (st.matches.length || sp.length));
    el.legend.hidden = c.hidden || !sp.length;
    if (c.hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w) return;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--card').trim() || '#eee';
    g.fillRect(0, 0, w, h);
    if (st.matches.length) { // ALL matches, not just the ones listed
      const cell = 4, buckets = Math.max(1, Math.floor(w / cell));
      const counts = new Array(buckets).fill(0);
      for (const m of st.matches) counts[Math.min(buckets - 1, Math.floor((m.t / dur) * buckets))]++;
      const max = Math.max(...counts);
      g.fillStyle = css.getPropertyValue('--accent').trim() || '#36f';
      for (let i = 0; i < buckets; i++) {
        if (!counts[i]) continue;
        g.globalAlpha = 0.3 + 0.7 * (counts[i] / max); // darker = more matches
        g.fillRect(i * (w / buckets), 0, Math.max(2, w / buckets - 1), h - (sp.length ? 6 : 0));
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = css.getPropertyValue('--warm').trim() || '#d90';
    for (const r of sp) g.fillRect((r.start / dur) * w, h - 6, Math.max(3, ((Math.min(r.end, dur) - r.start) / dur) * w), 6);
  }
  const heatTime = (ev) => {
    const r = el.heat.getBoundingClientRect();
    return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * st.data.duration;
  };
  el.heat.addEventListener('click', (ev) => seekTo(heatTime(ev)));
  el.heat.addEventListener('mousemove', (ev) => { el.heat.title = 'Jump to ' + fmtTime(heatTime(ev)); });
  new ResizeObserver(drawHeat).observe(document.body);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawHeat);

  // Up/Down move through results, Enter jumps (focus stays in the search box).
  el.q.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Enter') return;
    if (scope === 'all') { // grouped list: walk over the visible rows
      const rows = [...el.results.querySelectorAll('button.hit')];
      if (!rows.length) return;
      ev.preventDefault();
      const cur = rows.findIndex((r) => r.classList.contains('active'));
      if (ev.key === 'Enter') { (rows[cur] || rows[0]).click(); return; }
      const next = Math.max(0, Math.min(rows.length - 1, cur + (ev.key === 'ArrowDown' ? 1 : -1)));
      rows.forEach((r) => r.classList.remove('active'));
      rows[next].classList.add('active');
      rows[next].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (!st.matches.length) return;
    ev.preventDefault();
    if (ev.key === 'Enter') {
      if (active < 0) setActive(0);
      seekTo(st.matches[active].t);
      return;
    }
    const i = active + (ev.key === 'ArrowDown' ? 1 : -1);
    if (i >= rendered && rendered < st.matches.length) renderMore(rendered + BATCH);
    setActive(Math.max(0, Math.min(rendered - 1, i)));
  });

  let debounce;
  el.q.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 150); });
  el.retry.addEventListener('click', () => st.tabId != null && loadVideo(st.tabId, st.videoId, { force: true }));
  el.showAll.addEventListener('click', showAll);
  el.lang.addEventListener('change', () => loadVideo(st.tabId, st.videoId, { trackId: el.lang.value }));
  function setScope(next) {
    scope = next;
    el.q.placeholder = next === 'all' ? 'Search all your lectures and notes…' : 'Search the transcript…';
    applyView();
    runSearch();
    el.q.focus();
  }
  el.scopeThis.addEventListener('click', () => setScope('this'));
  el.scopeAll.addEventListener('click', () => setScope('all'));

  // ---------- notes (saved per video) ----------
  const noteKey = (id) => `notes:${id}`;
  let notes = [];          // [{id, t, text, created}] for the current video
  let composing = null;    // {t} while the "new note" box is open
  let editingId = null;    // note being edited
  let confirmingId = null; // note waiting for a second click on Delete

  function noteMsg(text) { el.noteMsg.textContent = text || ''; el.noteMsg.hidden = !text; }
  async function loadNotes(videoId) {
    composing = null; editingId = null; confirmingId = null;
    try {
      const n = await D.getNotes(videoId);
      if (videoId !== st.videoId) return; // moved to another video meanwhile
      notes = n;
      noteMsg('');
    } catch (e) {
      notes = [];
      noteMsg("I couldn't load your notes: " + (e.message || e));
    }
    renderNotes();
  }
  async function saveNotes() {
    try {
      await D.saveNotes(st.videoId, notes);
      D.touchMeta(st.videoId, st.title).catch(() => {});
      noteMsg('');
      return true;
    } catch (e) {
      noteMsg("I couldn't save that note: " + (e.message || e) + ' Your browser storage may be full. Try “Clear my data” in Settings.');
      return false;
    }
  }

  function renderNotes() {
    el.noteCount.textContent = notes.length ? `(${notes.length})` : '';
    el.noteEmpty.hidden = notes.length > 0 || !!composing;
    el.composer.hidden = !composing;
    if (composing) el.composerLabel.textContent = `Note at ${fmtTime(composing.t)}`;
    const sorted = [...notes].sort((a, b) => a.t - b.t || a.created - b.created);
    const frag = document.createDocumentFragment();
    for (const n of sorted) frag.append(noteRow(n));
    el.noteList.replaceChildren(frag);
  }
  function button(label, onClick, cls) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; if (cls) b.className = cls;
    b.addEventListener('click', onClick);
    return b;
  }
  function noteRow(n) {
    const li = document.createElement('li');
    li.className = 'note';
    const head = document.createElement('div');
    head.className = 'head';
    const time = button(fmtTime(n.t), () => seekTo(n.t), 'time ghost small');
    time.title = 'Jump to this moment';
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    head.append(time, spacer);
    li.append(head);

    if (editingId === n.id) {
      const ta = document.createElement('textarea');
      ta.rows = 3; ta.value = n.text; ta.setAttribute('aria-label', 'Edit note');
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); finishEdit(n, ta.value); }
        else if (ev.key === 'Escape') { ev.preventDefault(); editingId = null; renderNotes(); }
      });
      li.append(ta);
      requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
      head.append(button('Cancel', () => { editingId = null; renderNotes(); }, 'ghost small'), button('Save', () => finishEdit(n, ta.value), 'small'));
    } else {
      const body = document.createElement('div');
      body.className = 'body'; body.textContent = n.text;
      li.append(body);
      const sure = confirmingId === n.id;
      head.append(
        button('Edit', () => { editingId = n.id; confirmingId = null; renderNotes(); }, 'ghost small'),
        button(sure ? 'Really delete?' : 'Delete', () => deleteNote(n, sure), 'ghost small'));
    }
    return li;
  }
  async function finishEdit(n, value) {
    const text = value.trim();
    if (!text) { noteMsg('A note can’t be empty. Press Esc to cancel, or use Delete to remove it.'); return; }
    n.text = text; editingId = null;
    renderNotes();
    await saveNotes();
  }
  async function deleteNote(n, confirmed) {
    if (!confirmed) {
      confirmingId = n.id; renderNotes();
      setTimeout(() => { if (confirmingId === n.id) { confirmingId = null; renderNotes(); } }, 4000);
      return;
    }
    notes = notes.filter((x) => x.id !== n.id); confirmingId = null;
    renderNotes();
    await saveNotes();
  }
  async function addNoteAt(t, text) {
    notes.push({ id: crypto.randomUUID(), t, text, created: Date.now() });
    renderNotes();
    try { const tab = await chrome.tabs.get(st.tabId); if (tab && tab.title) st.title = cleanTitle(tab.title); } catch (e) { /* keep title */ }
    return saveNotes();
  }

  // "+ Note" / Alt+Shift+N: grab the current video time, then show the box.
  async function beginNote() {
    if (!st.videoId || !st.watch) return;
    settingsOpen = false;
    setTab('notes');
    const res = await sendToTab(st.tabId, { type: 'LL_TIME' });
    if (!res.ok) { noteMsg("I couldn't read the video's time. Reload the YouTube tab and try again."); return; }
    noteMsg('');
    editingId = null;
    composing = { t: res.data.t };
    renderNotes();
    el.noteText.value = '';
    el.noteText.focus();
  }
  async function commitNote() {
    if (!composing) return;
    const text = el.noteText.value.trim();
    if (!text) { noteMsg('Type something first, or press Esc to cancel.'); return; }
    const t = composing.t;
    composing = null;
    await addNoteAt(t, text);
  }
  function cancelNote() { composing = null; noteMsg(''); renderNotes(); }

  el.addNote.addEventListener('click', beginNote);
  el.noteSave.addEventListener('click', commitNote);
  el.noteCancel.addEventListener('click', cancelNote);
  el.noteText.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); commitNote(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); cancelNote(); }
  });

  // ---------- export notes as Markdown ----------
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function exportOne() {
    if (!notes.length) { noteMsg('There are no notes on this video to export yet.'); return; }
    noteMsg('');
    download(`lecture-lens-${L.fileSafe(st.title || st.videoId)}.md`, L.notesMarkdown(st.videoId, st.title, notes, 1));
  }
  async function exportEverything() {
    try {
      const [by, titles, lectures] = await Promise.all([D.getAllNotes(), D.titles(), D.getLectures()]);
      const ids = Object.keys(by);
      if (!ids.length) { noteMsg('There are no notes to export yet.'); return; }
      noteMsg('');
      const titleOf = (id) => (id === st.videoId && st.title) || (titles[id] && titles[id].title) || (lectures.find((l) => l.videoId === id) || {}).title || id;
      download('lecture-lens-all-notes.md', L.allNotesMarkdown(ids.map((id) => ({ id, title: titleOf(id), notes: by[id] }))));
    } catch (e) { noteMsg("I couldn't export your notes: " + (e.message || e)); }
  }
  el.exportOne.addEventListener('click', exportOne);
  el.exportAll.addEventListener('click', exportEverything);

  // ---------- gentle cards: tricky spot, revisit, welcome back (one at a time) ----------
  let revisitCand = null, welcomeList = [], welcomeOpen = false;
  const dismissed = new Set(); // this panel session only
  const rangeIdx = (r) => Array.from({ length: r.endIdx - r.startIdx + 1 }, (_, i) => r.startIdx + i);

  let preview = null; // demo card from Settings; its buttons never write any data
  // First run: suggest the signed-in first name, or ask for one. Stored locally, never logged.
  let nameCard = null; // {mode: 'suggest' | 'ask', name}
  async function startNameFlow() {
    if (settings.name || settings.nameAsked) return;
    let suggested = null, signedIn = false;
    try { // ask the YouTube page for the signed-in first name (no network request is made)
      const [a] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (a && a.url && new URL(a.url).hostname === 'www.youtube.com') {
        const res = await Promise.race([sendToTab(a.id, { type: 'LL_ACCOUNT' }), sleep(2500).then(() => null)]);
        if (res && res.ok && res.data) { suggested = res.data.name || null; signedIn = !!res.data.signedIn; }
      }
    } catch (e) { /* fall back to asking */ }
    if (settings.name || settings.nameAsked) return;
    // signed in but no name found: YouTube only draws the profile menu once it has been opened
    nameCard = suggested ? { mode: 'suggest', name: suggested } : { mode: 'ask', name: '', tip: signedIn };
    renderCards();
  }
  async function chooseName(name) {
    nameCard = null;
    await saveSettings({ name: name.trim().slice(0, 40), nameAsked: true });
    renderCards();
  }
  function currentCard() {
    if (nameCard && !settings.nameAsked) {
      if (nameCard.mode === 'suggest') {
        return { text: `Shall I call you ${nameCard.name}?`, actions: [
          ['Yes', () => chooseName(nameCard.name), false],
          ['Change', async () => { nameCard = { mode: 'ask', name: nameCard.name }; renderCards(); }, true]] };
      }
      return { text: 'What should I call you?', input: nameCard.name, tip: nameCard.tip, actions: [
        ['Save', (input) => chooseName(input.value), false],
        ['Skip', () => chooseName(''), true]] };
    }
    if (preview) {
      const { videoId, note } = preview;
      const end = () => { preview = null; renderCards(); };
      const age = Math.floor((Date.now() - note.created) / L.DAY);
      const when = age < 1 ? 'Earlier today' : age === 1 ? '1 day ago' : `${age} days ago`;
      return { text: `Preview: ${when} you noted “${L.clip(note.text.replace(/\s+/g, ' '), 90)}”. Revisit?`, actions: [
        ['Revisit', async () => { end(); openVideoAt(videoId, note.t); }, false],
        ['Done', end, true],
        ['Later', end, true]] };
    }
    if (st.watch) { // Struggle Spotter
      const r = spots().find((x) => !L.rangeHandled(x, st.handled));
      if (r) {
        const done = async () => { await D.addHandled(st.videoId, rangeIdx(r)); st.handled = await D.handled(st.videoId); };
        return { warm: true, text: `${fmtTime(r.start)}–${fmtTime(r.end)} seems tricky. Add a note?`, actions: [
          ['Add note', async () => { await done(); await addNoteAt(r.start, 'Tricky spot: I rewatched this part a few times. Come back to it.'); flashCard('Added to your notes.'); }, false],
          ['Not now', async () => { await done(); renderCards(); }, true]] };
      }
    }
    if (revisitCand && !dismissed.has('r')) { // Smart Revisit
      const { videoId, note, days, milestone } = revisitCand;
      const when = days === 1 ? '1 day ago' : `${days} days ago`;
      const mark = (snoozeUntil) => D.patchRevisit(note.id, (s) => (snoozeUntil
        ? { handled: s.handled, until: snoozeUntil } : { handled: [...new Set([...s.handled, milestone])], until: s.until }));
      return { text: `${when} you noted “${L.clip(note.text.replace(/\s+/g, ' '), 90)}”. Revisit?`, actions: [
        ['Revisit', async () => { await mark(); dismissed.add('r'); renderCards(); openVideoAt(videoId, note.t); }, false],
        ['Done', async () => { await mark(); dismissed.add('r'); renderCards(); }, true],
        ['Later', async () => { await mark(Date.now() + L.DAY); dismissed.add('r'); renderCards(); }, true]] };
    }
    if (welcomeList.length && !dismissed.has('w')) return { custom: buildWelcome }; // Welcome back
    return null;
  }
  // Welcome back: the most recent unfinished video, plus "+N more" that opens a small list (max 5).
  async function dropVideo(id) {
    welcomeList = welcomeList.filter((r) => r.id !== id);
    if (welcomeList.length < 2) welcomeOpen = false;
    renderCards();
    try { await D.dropWatching(id); } catch (e) { /* the card is already gone */ }
  }
  function buildWelcome() {
    const d = document.createElement('div');
    d.className = 'card';
    const go = (r) => { dismissed.add('w'); renderCards(); openVideoAt(r.id, r.t); };
    if (!welcomeOpen) {
      const w = welcomeList[0];
      const p = document.createElement('div');
      p.textContent = `Welcome back! Continue “${L.clip(w.title || 'your last video', 60)}” at ${fmtTime(w.t)}?`;
      const a = document.createElement('div'); a.className = 'actions';
      a.append(button('Continue', () => go(w)), button('No thanks', () => dropVideo(w.id), 'ghost'));
      if (welcomeList.length > 1) a.append(button(`+${welcomeList.length - 1} more unfinished`, () => { welcomeOpen = true; renderCards(); }, 'ghost'));
      d.append(p, a);
      return d;
    }
    const h = document.createElement('div');
    h.className = 'wl-head';
    h.append(Object.assign(document.createElement('strong'), { textContent: 'Continue learning' }), button('Hide', () => { welcomeOpen = false; renderCards(); }, 'ghost'));
    const ul = document.createElement('ul');
    ul.className = 'wl';
    for (const r of welcomeList.slice(0, 5)) {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 'wl-title'; t.textContent = L.clip(r.title || r.id, 60); t.title = r.title || r.id;
      const pos = document.createElement('span');
      pos.className = 'wl-pos'; pos.textContent = fmtTime(r.t);
      const x = button('✕', () => dropVideo(r.id), 'ghost');
      x.setAttribute('aria-label', 'Remove from this list'); x.title = 'Remove from this list';
      li.append(t, pos, button('Continue', () => go(r)), x);
      ul.append(li);
    }
    d.append(h, ul);
    return d;
  }
  function renderCards(flash) {
    // don't wipe a name the user is typing
    if (!flash && nameCard && nameCard.mode === 'ask' && document.activeElement && el.cards.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    const c = flash ? null : currentCard();
    el.cards.replaceChildren();
    el.cards.hidden = !c && !flash;
    if (flash) {
      const d = document.createElement('div'); d.className = 'card'; d.textContent = flash; el.cards.append(d);
      return;
    }
    if (!c) return;
    if (c.custom) { el.cards.append(c.custom()); return; }
    const d = document.createElement('div');
    d.className = 'card' + (c.warm ? ' warm' : '');
    const p = document.createElement('div'); p.textContent = c.text;
    const a = document.createElement('div'); a.className = 'actions';
    let input = null;
    if (c.input !== undefined) {
      input = document.createElement('input');
      input.type = 'text'; input.maxLength = 40; input.value = c.input; input.placeholder = 'Your first name (optional)';
      input.setAttribute('aria-label', 'Your name');
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); c.actions[0][1](input); } });
    }
    for (const [label, fn, ghost] of c.actions) {
      a.append(button(label, async () => { try { await fn(input); } catch (e) { console.info('[Lecture Lens] card action failed', e && e.message); renderCards(); } }, ghost ? 'ghost' : ''));
    }
    d.append(p);
    if (input) d.append(input);
    if (c.tip) {
      const tip = document.createElement('div');
      tip.className = 'hint';
      tip.textContent = 'Tip: open your YouTube profile menu once and I can suggest your name.';
      d.append(tip);
    }
    d.append(a);
    if (input && !el.cards.contains(input)) requestAnimationFrame(() => input.focus());
    el.cards.append(d);
  }
  function flashCard(text) { renderCards(text); setTimeout(() => renderCards(), 1800); }

  async function loadStruggle(videoId) {
    try {
      const [w, h] = await Promise.all([D.rewind(videoId), D.handled(videoId)]);
      if (videoId !== st.videoId) return;
      st.rewind = w; st.handled = h;
    } catch (e) { st.rewind = {}; st.handled = []; }
    drawHeat(); renderCards();
  }
  // "Welcome back": the last video you were watching, if you haven't dismissed it.
  async function loadWelcome() {
    try {
      let list = await D.watching();
      const cur = st.watch && list.find((r) => r.id === st.videoId);
      if (cur) { // already back on that video?
        const res = await sendToTab(st.tabId, { type: 'LL_TIME' });
        if (!res.ok || res.data.t > cur.t - 60) list = list.filter((r) => r !== cur);
      }
      welcomeList = list;
      if (welcomeList.length < 2) welcomeOpen = false;
    } catch (e) { welcomeList = []; }
    renderCards();
  }
  // Computed once each time the panel opens, so we never nag.
  async function loadOpeningCards() {
    try {
      const [by, rs] = await Promise.all([D.getAllNotes(), D.revisitState()]);
      revisitCand = L.pickRevisit(by, rs, Date.now());
    } catch (e) { revisitCand = null; }
    await loadWelcome();
  }

  // ---------- settings, greeting ----------
  function applySettings() {
    document.documentElement.dataset.accent = settings.accent;
    if (document.activeElement !== el.setName) el.setName.value = settings.name;
    for (const b of el.swatches.querySelectorAll('.sw')) b.setAttribute('aria-checked', String(b.dataset.c === settings.accent));
    el.greet.textContent = L.greeting(new Date().getHours(), settings.name);
    drawHeat();
  }
  async function saveSettings(patch) {
    settings = { ...settings, ...patch };
    applySettings();
    try { await D.setSettings(settings); } catch (e) { el.clearMsg.textContent = "I couldn't save that setting: " + (e.message || e); }
  }
  let nameTimer;
  el.setName.addEventListener('input', () => { clearTimeout(nameTimer); nameTimer = setTimeout(() => saveSettings({ name: el.setName.value.trim(), nameAsked: true }), 300); });
  el.swatches.addEventListener('click', (ev) => { const b = ev.target.closest('.sw'); if (b) saveSettings({ accent: b.dataset.c }); });
  el.gear.addEventListener('click', async () => {
    settingsOpen = !settingsOpen;
    applyView();
    if (settingsOpen) {
      const u = await D.usage().catch(() => null);
      el.storageInfo.textContent = u ? `Saved here: ${u.lectures} lectures, ${u.notes} notes, about ${(u.bytes / 1e6).toFixed(1)} MB.` : '';
    }
  });
  // Testing/demo: show the revisit card for the newest note, without touching any saved data.
  el.previewRevisit.addEventListener('click', async () => {
    try {
      const by = await D.getAllNotes();
      let best = null;
      for (const videoId of Object.keys(by)) for (const note of by[videoId]) if (!best || note.created > best.note.created) best = { videoId, note };
      if (!best) { el.clearMsg.textContent = 'Add a note first, then I can preview the card.'; return; }
      el.clearMsg.textContent = '';
      preview = best;
      settingsOpen = false; applyView();
      renderCards();
    } catch (e) { el.clearMsg.textContent = "I couldn't build the preview: " + (e.message || e); }
  });
  // Testing/demo: forget only the name and the first-run flag, so the name card shows again.
  el.resetName.addEventListener('click', async () => {
    try {
      nameCard = null;
      await saveSettings({ name: '', nameAsked: false });
      settingsOpen = false; applyView();
      el.clearMsg.textContent = '';
      await startNameFlow();
    } catch (e) { el.clearMsg.textContent = "I couldn't reset the name prompt: " + (e.message || e); }
  });
  el.settingsBack.addEventListener('click', () => { settingsOpen = false; applyView(); });
  let clearArmed = false;
  el.clearData.addEventListener('click', async () => {
    if (!clearArmed) {
      clearArmed = true; el.clearData.textContent = 'Really clear everything?'; el.clearMsg.textContent = 'This removes notes, saved lectures and settings.';
      setTimeout(() => { clearArmed = false; el.clearData.textContent = 'Clear my data'; el.clearMsg.textContent = ''; }, 5000);
      return;
    }
    clearArmed = false; el.clearData.textContent = 'Clear my data';
    try {
      await D.clearAll();
      cache.clear(); notes = []; composing = null; editingId = null; st.rewind = {}; st.handled = []; revisitCand = null; welcomeList = []; welcomeOpen = false;
      settings = { name: '', accent: 'blue', nameAsked: false };
      applySettings(); renderNotes(); renderCards(); runSearch();
      el.clearMsg.textContent = 'All clear. A fresh start!';
      el.storageInfo.textContent = '';
    } catch (e) { el.clearMsg.textContent = "I couldn't clear everything: " + (e.message || e); }
  });

  // ---------- shortcut labels (correct for the user's OS and any custom binding) ----------
  const IS_MAC = /mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
  const MAC_KEYS = { Alt: '⌥', Option: '⌥', Shift: '⇧', Ctrl: '⌃', MacCtrl: '⌃', Command: '⌘' };
  const prettyKeys = (sc) => (!sc ? 'not set' : IS_MAC ? sc.split('+').map((k) => MAC_KEYS[k] || k).join('') : sc);
  async function showShortcuts() {
    let open = IS_MAC ? '⌥⇧L' : 'Alt+Shift+L', add = IS_MAC ? '⌥⇧N' : 'Alt+Shift+N';
    try {
      for (const c of await chrome.commands.getAll()) {
        if (c.name === '_execute_action') open = prettyKeys(c.shortcut);
        if (c.name === 'add-note') add = prettyKeys(c.shortcut);
      }
    } catch (e) { /* keep defaults */ }
    el.hintText.textContent = `Open ${open} · Add note ${add}`;
    el.addNote.title = `Add a note at the current time (${add})`;
  }
  el.changeKeys.addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {}));
  window.addEventListener('focus', showShortcuts); // pick up changes made on the shortcuts page

  // A shortcut press can arrive as a message (panel already open) or as a flag (panel just opened).
  async function takePendingNote() {
    try {
      const r = await chrome.storage.session.get('pendingNote');
      if (!r.pendingNote) return;
      await chrome.storage.session.remove('pendingNote');
      if (Date.now() - r.pendingNote < 10000) beginNote();
    } catch (e) { /* ignore */ }
  }

  el.tabSearch.addEventListener('click', () => { setTab('search'); if (!el.tool.hidden) el.q.focus(); });
  el.tabNotes.addEventListener('click', () => setTab('notes'));
  el.tabAsk.addEventListener('click', () => { setTab('ask'); document.getElementById('askQ').focus(); });
  el.openOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());
  // the Ask tab (ask.js) reads the loaded transcript through this
  window.LLCurrent = () => (st.status === 'ready' && st.data && st.data.videoId === st.videoId ? { videoId: st.videoId, title: st.title || st.data.title || '', lines: st.data.segments.map(([start, text]) => ({ start, text })) } : null);
  window.LLSeek = (t) => seekTo(t); // citation chips in the Ask tab reuse the same seek code

  // ---------- follow the active tab ----------
  async function refresh() {
    let tab;
    try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (e) { return; }
    let url = null;
    try { url = tab && tab.url ? new URL(tab.url) : null; } catch (e) { /* not a URL */ }
    if (!tab || !url || url.hostname !== 'www.youtube.com') return idle('Open a YouTube video to start');
    if (url.pathname.startsWith('/shorts/')) return idle("Shorts aren't supported. Open it as a normal video.");
    const v = url.pathname === '/watch' ? url.searchParams.get('v') : null;
    if (!v) return idle('Open a YouTube video to start');
    const key = `${tab.id}:${v}`;
    if (key === st.key && st.status !== 'idle') return; // already loading/loaded/failed for this video
    if (st.videoId !== v) window.dispatchEvent(new Event('ll-video-changed')); // the Ask tab clears its old answer and stops a run in flight
    st.watch = true;
    st.tabId = tab.id; st.videoId = v; st.title = cleanTitle(tab.title);
    st.rewind = {}; st.handled = [];
    loadNotes(v);
    loadStruggle(v);
    loadVideo(tab.id, v);
  }
  let idleTimer;
  function idle(text) {
    const cameFromVideo = st.watch;
    st.token++;
    Object.assign(st, { key: null, status: 'idle', tabId: null, videoId: null, watch: false, data: null, index: null, rewind: {}, handled: [], matches: [] });
    composing = null; editingId = null; notes = [];
    showMessage(text);
    if (cameFromVideo) dismissed.delete('w'); // left a video: the Welcome back card gets a fresh chance
    renderCards();
    loadWelcome(); // on a non-video page, offer to continue the last video
    // the position of the video you just left is saved a moment later: look once more
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!st.watch) loadWelcome(); }, 1200);
  }

  chrome.tabs.onActivated.addListener(refresh);
  chrome.tabs.onUpdated.addListener((id, info, tab) => { if (tab.active && (info.url || info.status === 'complete')) refresh(); });
  chrome.windows.onFocusChanged.addListener(refresh);
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'LL_NAV') refresh();
    if (msg.type === 'LL_ADD_NOTE') { chrome.storage.session.remove('pendingNote').catch(() => {}); beginNote(); }
  });
  // Keep in sync with changes made elsewhere (another window, the content script, Clear my data).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings && changes.settings.newValue) { settings = { ...settings, ...changes.settings.newValue }; applySettings(); }
    if (!st.videoId) return;
    const id = st.videoId;
    if (changes[noteKey(id)] && !composing && !editingId) {
      notes = Array.isArray(changes[noteKey(id)].newValue) ? changes[noteKey(id)].newValue : [];
      renderNotes();
    }
    if (changes['rewind:' + id]) { st.rewind = (changes['rewind:' + id].newValue || {}).w || {}; drawHeat(); renderCards(); }
    if (changes['handled:' + id]) { st.handled = changes['handled:' + id].newValue || []; renderCards(); }
  });

  // ---------- start ----------
  (async () => {
    try { await D.migrate(); } catch (e) { console.info('[Lecture Lens] cache clean-up skipped:', e && e.message); }
    try { settings = await D.getSettings(); } catch (e) { /* defaults */ }
    applySettings();
    applyView();
    showShortcuts();
    await refresh();
    await takePendingNote();
    await startNameFlow();
    loadOpeningCards();
  })();
})();
