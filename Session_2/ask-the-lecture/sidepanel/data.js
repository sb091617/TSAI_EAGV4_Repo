// Lecture Lens: everything stored on this computer in chrome.storage.local. Nothing is sent anywhere.
//   settings            {name, accent}
//   notes:<videoId>     [{id, t, text, created}]
//   noteVideos          [videoId]  (which videos have notes)
//   lecture:<videoId>   cached transcript {videoId,title,duration,saved,segments}
//   lectureIndex        [{id,size,saved}]  newest first (Lecture Memory)
//   cacheVersion        number; when it is older than CACHE_VERSION the cached transcripts are dropped once
//   videoMeta           {videoId: {title, seen}}
//   rewind:<videoId>    {w: {windowIndex: count}}   written by the content script
//   handled:<videoId>   [windowIndex]  prompts already answered
//   revisit             {noteId: {handled:[days], until}}
//   watching            {videoId: {id,title,t,dur,ts}}  unfinished videos (max 20), written by the content script
(() => {
  'use strict';
  const L = window.LLLogic;
  const store = chrome.storage.local;
  const MAX_LECTURES = 30;
  const MAX_BYTES = 4000000;   // all cached transcripts together (the quota is 10 MB)
  const mem = new Map(); // videoId -> cached lecture (kept in memory while the panel is open)
  const MAX_ONE = 1500000;     // a single transcript bigger than this is not cached
  const CACHE_VERSION = 2; // 2: transcripts cached before the stale-panel fix may be wrong and are cleared once
  const DEFAULTS = { name: '', accent: 'blue', nameAsked: false };
  const ACCENTS = ['blue', 'violet', 'teal', 'rose', 'green'];

  const get = async (k) => store.get(k);
  async function getSettings() {
    const r = await store.get('settings');
    const s = { ...DEFAULTS, ...(r.settings || {}) };
    if (!ACCENTS.includes(s.accent)) s.accent = DEFAULTS.accent;
    return s;
  }
  const setSettings = (s) => store.set({ settings: s });

  // ----- notes -----
  async function noteVideos() {
    const r = await store.get('noteVideos');
    if (Array.isArray(r.noteVideos)) return r.noteVideos;
    const all = await store.get(null); // first run: find notes saved by earlier versions
    const ids = Object.keys(all).filter((k) => k.startsWith('notes:') && all[k] && all[k].length).map((k) => k.slice(6));
    await store.set({ noteVideos: ids });
    return ids;
  }
  async function saveNotes(videoId, notes) {
    const ids = new Set(await noteVideos());
    if (notes.length) { await store.set({ ['notes:' + videoId]: notes }); ids.add(videoId); }
    else { await store.remove('notes:' + videoId); ids.delete(videoId); }
    await store.set({ noteVideos: [...ids] });
  }
  async function getNotes(videoId) {
    const r = await store.get('notes:' + videoId);
    return Array.isArray(r['notes:' + videoId]) ? r['notes:' + videoId] : [];
  }
  async function getAllNotes() { // {videoId: notes[]}
    const ids = await noteVideos();
    const keys = ids.map((i) => 'notes:' + i);
    const r = keys.length ? await store.get(keys) : {};
    const out = {};
    for (const id of ids) if (r['notes:' + id] && r['notes:' + id].length) out[id] = r['notes:' + id];
    return out;
  }

  // ----- titles -----
  async function touchMeta(id, title) {
    if (!title) return;
    const r = await store.get('videoMeta');
    const m = r.videoMeta || {};
    m[id] = { title, seen: Date.now() };
    const keys = Object.keys(m);
    if (keys.length > 300) for (const k of keys.sort((a, b) => m[a].seen - m[b].seen).slice(0, keys.length - 300)) delete m[k];
    await store.set({ videoMeta: m });
  }
  async function titles() { return (await store.get('videoMeta')).videoMeta || {}; }

  // ----- Lecture Memory -----
  // One-time migration: drop ONLY the cached transcripts (notes, settings, name, watching list,
  // struggle data, titles all stay), then remember the version so it never runs again.
  let migrating = null;
  function migrate() {
    if (!migrating) {
      migrating = (async () => {
        const have = (await store.get('cacheVersion')).cacheVersion || 0;
        if (have >= CACHE_VERSION) return false;
        const all = await store.get(null);
        const stale = Object.keys(all).filter((k) => k.startsWith('lecture:'));
        if (stale.length) await store.remove(stale);
        await store.remove('lectureIndex');
        mem.clear();
        await store.set({ cacheVersion: CACHE_VERSION });
        return true;
      })().catch((e) => { migrating = null; throw e; });
    }
    return migrating;
  }
  async function saveLecture(data) {
    await migrate();
    const payload = {
      videoId: data.videoId, title: data.title || '', duration: Math.round(data.duration || 0), saved: Date.now(),
      segments: data.segments.map(([t, x]) => [Math.floor(t), x]), // whole seconds keep it small
    };
    const size = new Blob([JSON.stringify(payload)]).size;
    if (size > MAX_ONE) return false;
    const r = await store.get('lectureIndex');
    const plan = L.planCache(r.lectureIndex, { id: payload.videoId, size, saved: payload.saved }, MAX_LECTURES, MAX_BYTES);
    await store.set({ ['lecture:' + payload.videoId]: payload, lectureIndex: plan.index });
    if (plan.evict.length) await store.remove(plan.evict.map((i) => 'lecture:' + i));
    return true;
  }
  async function getLectures() {
    await migrate();
    const idx = (await store.get('lectureIndex')).lectureIndex || [];
    const want = new Map(idx.map((x) => [x.id, x]));
    for (const id of [...mem.keys()]) if (!want.has(id) || mem.get(id).saved !== want.get(id).saved) mem.delete(id);
    const need = idx.filter((x) => !mem.has(x.id)).map((x) => 'lecture:' + x.id);
    if (need.length) {
      const d = await store.get(need);
      for (const k of need) if (d[k]) mem.set(d[k].videoId, d[k]);
    }
    return idx.map((x) => mem.get(x.id)).filter(Boolean);
  }

  // ----- small keyed values -----
  const rewind = async (id) => ((await store.get('rewind:' + id))['rewind:' + id] || {}).w || {};
  const handled = async (id) => (await store.get('handled:' + id))['handled:' + id] || [];
  const addHandled = async (id, idxs) => store.set({ ['handled:' + id]: [...new Set([...(await handled(id)), ...idxs])] });
  const revisitState = async () => (await store.get('revisit')).revisit || {};
  async function patchRevisit(noteId, fn) {
    const s = await revisitState();
    s[noteId] = fn(s[noteId] || { handled: [], until: 0 });
    await store.set({ revisit: s });
  }
  const watching = async () => L.unfinishedList((await store.get('watching')).watching, Date.now());
  async function dropWatching(id) { // "No thanks" / ✕: gone until you watch it again
    const m = (await store.get('watching')).watching || {};
    delete m[id];
    await store.set({ watching: m });
  }

  async function clearAll() {
    mem.clear();
    const keep = await store.get(['anthropicKey', 'geminiKey', 'model']); // API keys and the chosen model are not "my data" to wipe
    await store.clear();
    if (Object.keys(keep).length) await store.set(keep);
    try { await chrome.storage.session.clear(); } catch (e) { /* ignore */ }
  }
  async function usage() {
    const idx = (await store.get('lectureIndex')).lectureIndex || [];
    let bytes = 0;
    try { bytes = await store.getBytesInUse(null); } catch (e) { /* ignore */ }
    const notes = await getAllNotes();
    return { lectures: idx.length, notes: Object.values(notes).reduce((a, n) => a + n.length, 0), bytes };
  }

  window.LLData = { ACCENTS, get, getSettings, setSettings, noteVideos, saveNotes, getNotes, getAllNotes, touchMeta, titles,
    migrate, saveLecture, getLectures, rewind, handled, addHandled, revisitState, patchRevisit, watching, dropWatching, clearAll, usage };
})();
