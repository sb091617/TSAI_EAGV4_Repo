// Transcript search (no libraries).
// The whole transcript is joined into one text so phrases that span two caption lines
// are found. Matching runs on a normalised copy (lower-case, no punctuation) and every
// match is mapped back to the original text and to the caption's start time.
(() => {
  'use strict';
  const LETTER = /[\p{L}\p{N}]/u;
  const FUZZY_MIN = 5; // words of 5-7 letters may contain 1 typo, 8+ letters 2 typos
  const maxTypos = (w) => (w.length >= 8 ? 2 : w.length >= FUZZY_MIN ? 1 : 0);

  // Lower-case, drop apostrophes, turn other punctuation into single spaces.
  // Returns the normalised string and, for every char of it, its offset in `src`.
  function normalize(src) {
    const out = [];
    const map = [];
    let lastSpace = true;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (LETTER.test(c)) {
        const lc = c.toLowerCase();
        for (let k = 0; k < lc.length; k++) { out.push(lc[k]); map.push(i); }
        lastSpace = false;
      } else if (c === "'" || c === '’') {
        continue; // "don't" -> "dont"
      } else if (!lastSpace) {
        out.push(' '); map.push(i); lastSpace = true;
      }
    }
    if (out[out.length - 1] === ' ') { out.pop(); map.pop(); }
    return { text: out.join(''), map };
  }

  // segments: [[seconds, text], ...] -> index (built once per transcript)
  function build(segments) {
    const starts = new Array(segments.length);
    const times = new Array(segments.length);
    const parts = new Array(segments.length);
    let pos = 0;
    for (let i = 0; i < segments.length; i++) {
      starts[i] = pos; times[i] = segments[i][0]; parts[i] = segments[i][1];
      pos += segments[i][1].length + 1;
    }
    const text = parts.join(' ');
    const n = normalize(text);
    // word table over the normalised text, for fuzzy matching
    const wStart = [], wEnd = [], words = [];
    const t = n.text;
    for (let i = 0; i < t.length;) {
      if (t[i] === ' ') { i++; continue; }
      let j = i;
      while (j < t.length && t[j] !== ' ') j++;
      wStart.push(i); wEnd.push(j); words.push(t.slice(i, j));
      i = j;
    }
    return { text, starts, times, norm: n.text, nmap: n.map, words, wStart, wEnd };
  }

  // Binary search: which caption line contains this character offset?
  function timeAt(index, offset) {
    let lo = 0, hi = index.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (index.starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return index.times[lo];
  }

  // Are the tails a[ai..] and b[bi..] identical?
  function tailEq(a, ai, b, bi) {
    if (a.length - ai !== b.length - bi) return false;
    for (; ai < a.length; ai++, bi++) if (a.charCodeAt(ai) !== b.charCodeAt(bi)) return false;
    return true;
  }
  // True if a and b are equal or differ by one typo
  // (one wrong, missing or extra letter, or two neighbouring letters swapped).
  function within1(a, b) {
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    let i = 0;
    while (i < la && i < lb && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    if (i === la && i === lb) return true;
    if (la === lb) {
      if (tailEq(a, i + 1, b, i + 1)) return true; // one wrong letter
      return i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && tailEq(a, i + 2, b, i + 2); // swap
    }
    return la > lb ? tailEq(a, i + 1, b, i) : tailEq(b, i + 1, a, i); // extra / missing letter
  }

  // Edit distance <= k? (typo = wrong/missing/extra letter or neighbouring letters swapped)
  function withinK(a, b, k) {
    if (k <= 1) return within1(a, b);
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > k) return false;
    let p2 = new Array(lb + 1), p1 = new Array(lb + 1), cur = new Array(lb + 1);
    for (let j = 0; j <= lb; j++) p1[j] = j;
    for (let i = 1; i <= la; i++) {
      cur[0] = i;
      let rowMin = i;
      for (let j = 1; j <= lb; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + cost);
        if (i > 1 && j > 1 && cost && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > k) return false; // can only grow from here
      [p2, p1, cur] = [p1, cur, p2];
    }
    return p1[lb] <= k;
  }

  // Returns [{pos, len, t, fuzzy}]: exact matches first, then typo matches, each in time order; pos/len are offsets in index.text.
  function find(index, query) {
    const q = normalize(query).text;
    if (!q) return [];
    const found = [];
    const typo = [];

    // 1) exact: normalised phrase anywhere in the text
    const exactRanges = [];
    for (let i = index.norm.indexOf(q); i !== -1; i = index.norm.indexOf(q, i + q.length)) {
      const pos = index.nmap[i];
      const end = index.nmap[i + q.length - 1] + 1;
      exactRanges.push([i, i + q.length]);
      found.push({ pos, len: end - pos, t: timeAt(index, pos), fuzzy: false });
    }

    // 2) fuzzy: word by word, only when some query word is long enough to allow a typo
    const qw = q.split(' ');
    if (qw.some((w) => w.length >= FUZZY_MIN)) {
      const { words, wStart, wEnd } = index;
      const last = qw.length - 1;
      const same = (qt, w, isLast) =>
        w === qt || (maxTypos(qt) > 0 && withinK(w, qt, maxTypos(qt))) || (isLast && w.length > qt.length && w.startsWith(qt));
      let e = 0; // pointer into exactRanges (both lists are in text order)
      for (let i = 0; i + last < words.length; i++) {
        if (!same(qw[0], words[i], last === 0)) continue;
        let ok = true;
        for (let k = 1; k <= last && ok; k++) ok = same(qw[k], words[i + k], k === last);
        if (!ok) continue;
        const ns = wStart[i], ne = wEnd[i + last];
        while (e < exactRanges.length && exactRanges[e][1] <= ns) e++;
        if (e < exactRanges.length && exactRanges[e][0] < ne) continue; // already found exactly
        const pos = index.nmap[ns];
        const end = index.nmap[ne - 1] + 1;
        typo.push({ pos, len: end - pos, t: timeAt(index, pos), fuzzy: true });
      }
    }
    return found.concat(typo);
  }

  window.LLSearch = { build, find, timeAt, normalize, within1, withinK };
})();
