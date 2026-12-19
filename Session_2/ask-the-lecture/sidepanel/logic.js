// Lecture Lens: small pure helpers (no browser APIs), so they can be unit-tested in Node.
(() => {
  'use strict';
  const DAY = 86400000;
  const MILESTONES = [1, 3, 7]; // Smart Revisit: days after a note was written

  function fmtTime(s) {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
  }
  function ytLink(id, t) {
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + (t > 0 ? '&t=' + Math.floor(t) + 's' : '');
  }
  function greeting(hour, name) {
    const g = hour < 5 ? 'Burning the midnight oil' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    return name ? `${g}, ${name}` : g;
  }
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

  // Struggle Spotter: w = {windowIndex: rewatchCount}. Merge neighbouring windows rewatched >= threshold times.
  function struggleRanges(w, threshold = 3, win = 30) {
    const idx = Object.keys(w || {}).map(Number).filter((i) => w[i] >= threshold).sort((a, b) => a - b);
    const out = [];
    for (const i of idx) {
      const last = out[out.length - 1];
      if (last && i === last.endIdx + 1) { last.endIdx = i; last.count = Math.max(last.count, w[i]); }
      else out.push({ startIdx: i, endIdx: i, count: w[i] });
    }
    return out.map((r) => ({ start: r.startIdx * win, end: (r.endIdx + 1) * win, count: r.count, startIdx: r.startIdx, endIdx: r.endIdx }));
  }
  const rangeHandled = (r, handled) => (handled || []).some((i) => i >= r.startIdx && i <= r.endIdx);

  // Smart Revisit: at most one note that just reached 1, 3 or 7 days old and was not handled/snoozed.
  // notesByVideo = {videoId: [{id,t,text,created}]}, state = {noteId: {handled:[1,3], until: ms}}
  function pickRevisit(notesByVideo, state, now) {
    let best = null;
    for (const videoId of Object.keys(notesByVideo || {})) {
      for (const note of notesByVideo[videoId] || []) {
        if (!note.created || !note.text) continue;
        const age = Math.floor((now - note.created) / DAY);
        const m = [...MILESTONES].reverse().find((x) => age >= x && age <= x + 1);
        const s = (state && state[note.id]) || {};
        if (!m || (s.handled || []).includes(m) || (s.until || 0) > now) continue;
        if (!best || age > best.days) best = { videoId, note, days: age, milestone: m };
      }
    }
    return best;
  }

  // Welcome back: unfinished videos = 5+ minutes long, watched at least 20 s, saved position under 90%
  // of the length, last paused within 7 days. Most recent first. map = {videoId: {id,title,t,dur,ts}}.
  const MIN_DURATION = 300, MIN_POSITION = 20, FINISHED = 0.9, WEEK = 7 * DAY, MAX_TRACKED = 20;
  function unfinishedList(map, now) {
    return Object.values(map || {})
      .filter((r) => r && r.dur >= MIN_DURATION && r.t >= MIN_POSITION && r.t < r.dur * FINISHED && now - r.ts <= WEEK)
      .sort((a, b) => b.ts - a.ts);
  }

  // Lecture Memory: newest first; drop the oldest until count and total bytes fit.
  function planCache(index, entry, maxCount, maxBytes) {
    const list = [entry, ...(index || []).filter((x) => x.id !== entry.id)];
    const evict = [];
    let total = list.reduce((a, x) => a + x.size, 0);
    while (list.length > 1 && (list.length > maxCount || total > maxBytes)) {
      const old = list.pop();
      evict.push(old.id);
      total -= old.size;
    }
    return { index: list, evict };
  }

  // Markdown export with clickable timestamps.
  const esc = (s) => String(s).replace(/([\[\]])/g, '\\$1');
  function notesMarkdown(id, title, notes, level = 1) {
    const h = '#'.repeat(level);
    const lines = [`${h} ${esc(title || id)}`, '', `[Open video](${ytLink(id, 0)})`, ''];
    for (const n of [...notes].sort((a, b) => a.t - b.t || a.created - b.created)) {
      const [first, ...rest] = String(n.text).split('\n');
      lines.push(`- [${fmtTime(n.t)}](${ytLink(id, n.t)}) — ${first}`);
      for (const r of rest) lines.push(`  ${r}`);
    }
    return lines.join('\n') + '\n';
  }
  function allNotesMarkdown(entries) { // entries: [{id, title, notes}]
    const parts = ['# Lecture Lens notes', ''];
    for (const e of entries) parts.push(notesMarkdown(e.id, e.title, e.notes, 2));
    return parts.join('\n');
  }
  const fileSafe = (s) => String(s || 'notes').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 50) || 'notes';

  const api = { MIN_DURATION, MIN_POSITION, FINISHED, WEEK, MAX_TRACKED, unfinishedList, DAY, MILESTONES, fmtTime, ytLink, greeting, clip, struggleRanges, rangeHandled, pickRevisit, planCache, notesMarkdown, allNotesMarkdown, fileSafe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.LLLogic = api;
})();
