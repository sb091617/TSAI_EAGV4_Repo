// Hand-written checks for the model's reply. No library, no chrome.*, no DOM.
// Two layers, because valid JSON isn't true JSON:
//   1. SHAPE: right fields, types, lengths, enum, array sizes.
//   2. TRUTH: the quotes really are in the transcript, near the stated time.
// Every function returns a list of clear, human-readable error strings ([] means it passed).
import { fmtStamp } from './prompts.js';

export const LIMITS = {
  answerMin: 1, answerMax: 1200,
  citationsMax: 5,
  quoteMin: 15, quoteMax: 200,
  confidence: ['high', 'medium', 'low'],
  windowSeconds: 30,   // a quote must start within this many seconds of start_seconds
  minSimilarity: 0.9,  // "small fuzziness": at most ~10% of characters may differ
};

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

// ---------- 0. text -> object ----------
export function parseReply(text) {
  let s = String(text == null ? '' : text).trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i); // tolerate a markdown code fence
  if (fence) s = fence[1].trim();
  if (!s) return { value: null, errors: ['the reply was empty'] };
  try { return { value: JSON.parse(s), errors: [] }; }
  catch (e) { return { value: null, errors: ['the reply is not valid JSON (' + String(e.message).slice(0, 80) + ')'] }; }
}

// ---------- 1. SHAPE ----------
export function validateShape(v) {
  const errors = [];
  if (!isObj(v)) return ['the reply must be a JSON object with answer, found_in_video, citations and confidence'];
  const allowed = ['answer', 'found_in_video', 'citations', 'confidence'];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) errors.push(`unexpected field "${k}"`);

  // answer
  if (!('answer' in v)) errors.push('answer is missing');
  else if (typeof v.answer !== 'string') errors.push('answer must be a string');
  else if (v.answer.trim().length < LIMITS.answerMin) errors.push('answer is empty (it needs 1 to 1200 characters)');
  else if (v.answer.length > LIMITS.answerMax) errors.push(`answer is too long (${v.answer.length} characters, the maximum is ${LIMITS.answerMax})`);

  // found_in_video
  if (!('found_in_video' in v)) errors.push('found_in_video is missing');
  else if (typeof v.found_in_video !== 'boolean') errors.push('found_in_video must be true or false');

  // confidence
  if (!('confidence' in v)) errors.push('confidence is missing');
  else if (!LIMITS.confidence.includes(v.confidence)) errors.push('confidence must be "high", "medium" or "low"');

  // citations
  if (!('citations' in v)) errors.push('citations is missing');
  else if (!Array.isArray(v.citations)) errors.push('citations must be an array');
  else {
    if (v.citations.length > LIMITS.citationsMax) errors.push(`citations has ${v.citations.length} items, the maximum is ${LIMITS.citationsMax}`);
    v.citations.forEach((c, i) => {
      const at = `citations[${i}]`;
      if (!isObj(c)) { errors.push(`${at} must be an object with start_seconds and quote`); return; }
      for (const k of Object.keys(c)) if (k !== 'start_seconds' && k !== 'quote') errors.push(`${at} has an unexpected field "${k}"`);
      if (!('start_seconds' in c)) errors.push(`${at}.start_seconds is missing`);
      else if (typeof c.start_seconds !== 'number' || !Number.isFinite(c.start_seconds)) errors.push(`${at}.start_seconds must be a number`);
      else if (c.start_seconds < 0) errors.push(`${at}.start_seconds must be 0 or more`);
      if (!('quote' in c)) errors.push(`${at}.quote is missing`);
      else if (typeof c.quote !== 'string') errors.push(`${at}.quote must be a string`);
      else if (c.quote.trim().length < LIMITS.quoteMin) errors.push(`${at}.quote is too short (${c.quote.trim().length} characters, the minimum is ${LIMITS.quoteMin})`);
      else if (c.quote.length > LIMITS.quoteMax) errors.push(`${at}.quote is too long (${c.quote.length} characters, the maximum is ${LIMITS.quoteMax})`);
    });
  }
  return errors;
}

// ---------- 2. TRUTH ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) { // no DOM here, so a tiny decoder (captions often contain &amp; &#39; &quot;)
  return String(s).replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    try {
      if (dec) return String.fromCodePoint(Number(dec));
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
    } catch (e) { return m; }
    const v = NAMED[String(name).toLowerCase()];
    return v === undefined ? m : v;
  });
}
// Same steps, same order, for the quote and for the transcript window:
// decode HTML entities, lowercase, remove any [...] tag: [274s | 4:34], [4724s | 1:18:44], old [12:34] and [Music] (also in the MIDDLE of a quote),
// keep only letters, digits, spaces (and the combining marks that belong to letters in Hindi, Tamil etc.), collapse spaces.
export function normalizeText(s) {
  return decodeEntities(s == null ? '' : s)
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Smallest edit distance between q and ANY substring of w (approximate substring search).
function bestSubstringDistance(q, w) {
  const n = q.length, m = w.length;
  if (!n) return 0;
  let prev = new Array(m + 1).fill(0); // row 0: a match may start anywhere in w
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1);
    cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1));
    prev = cur;
  }
  let best = Infinity;
  for (let j = 0; j <= m; j++) if (prev[j] < best) best = prev[j];
  return best;
}

// Is `quote` in the transcript? Looks only at the lines that START within windowSec of `seconds`,
// joins them into one string and searches it (exact first, then ~10% fuzziness).
// lines: [{ start, text }]
export function findQuoteNear(quote, seconds, lines, windowSec = LIMITS.windowSeconds) {
  const q = normalizeText(quote);
  if (!q) return false;
  const w = normalizeText(lines.filter((l) => Math.abs(l.start - seconds) <= windowSec).map((l) => l.text).join(' '));
  if (!w) return false;
  if (w.includes(q)) return true;
  const maxEdits = Math.floor(q.length * (1 - LIMITS.minSimilarity));
  return maxEdits > 0 && bestSubstringDistance(q, w) <= maxEdits;
}

// Drop duplicate citations (same time and same quote) silently, before the 0-5 count check.
export function dedupeCitations(v) {
  if (!isObj(v) || !Array.isArray(v.citations)) return v;
  const seen = new Set();
  const citations = v.citations.filter((c) => {
    if (!isObj(c)) return true; // leave odd items for the shape check to report
    const key = JSON.stringify([c.start_seconds, typeof c.quote === 'string' ? normalizeText(c.quote) : c.quote]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...v, citations };
}

// Only call this after the shape check passed.
//   lines: [{ start, text }]   videoLengthSeconds: last line start + 15 (see videoLengthFromLines)
// found_in_video:false WITH citations is allowed, but each citation is still checked.
export function validateTruth(v, lines, videoLengthSeconds) {
  const errors = [];
  if (v.found_in_video === true && v.citations.length === 0) errors.push('found_in_video is true, but there are no citations');
  v.citations.forEach((c, i) => {
    const at = `citations[${i}]`;
    if (c.start_seconds > videoLengthSeconds) {
      errors.push(`${at}.start_seconds (${fmtStamp(c.start_seconds)}) is after the end of the video (${fmtStamp(videoLengthSeconds)})`);
    } else if (!findQuoteNear(c.quote, c.start_seconds, lines, LIMITS.windowSeconds)) {
      errors.push(`${at}.quote not found in the transcript near ${fmtStamp(c.start_seconds)}`);
    }
  });
  return errors;
}


// ---------- diagnostics: WHY a check failed (no check is changed by anything below) ----------
const clip = (s, n = 300) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// Like bestSubstringDistance, but also says WHERE the best match is (start/end index in w).
function bestSubstringMatch(q, w) {
  const n = q.length, m = w.length;
  let prevD = new Int32Array(m + 1), prevS = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prevS[j] = j; // a match may start anywhere
  for (let i = 1; i <= n; i++) {
    const curD = new Int32Array(m + 1), curS = new Int32Array(m + 1);
    curD[0] = i; curS[0] = 0;
    for (let j = 1; j <= m; j++) {
      let d = prevD[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1), st = prevS[j - 1];
      if (prevD[j] + 1 < d) { d = prevD[j] + 1; st = prevS[j]; }
      if (curD[j - 1] + 1 < d) { d = curD[j - 1] + 1; st = curS[j - 1]; }
      curD[j] = d; curS[j] = st;
    }
    prevD = curD; prevS = curS;
  }
  let best = 0;
  for (let j = 1; j <= m; j++) if (prevD[j] < prevD[best]) best = j;
  return { dist: prevD[best], start: prevS[best], end: best };
}
const scoreOf = (dist, qLen) => (qLen ? Math.max(0, Math.round((1 - dist / qLen) * 100) / 100) : 0); // 1 = identical; the check passes at about 0.90 or more

// For one quote: the closest text within +-windowSec of `seconds`, and the best match ANYWHERE in the transcript.
// A good match elsewhere means the TIMESTAMP is wrong; a poor match everywhere means the WORDING is wrong.
export function diagnoseQuote(quote, seconds, lines, windowSec = LIMITS.windowSeconds) {
  const q = normalizeText(quote);
  const out = { quoteNormalized: q, windowSeconds: windowSec, closestInWindow: null, bestAnywhere: null, diagnosis: '' };
  if (!q) { out.diagnosis = 'quote_empty_after_normalising'; return out; }

  const inWin = lines.filter((l) => Math.abs(l.start - seconds) <= windowSec);
  const w = normalizeText(inWin.map((l) => l.text).join(' '));
  if (w) {
    const m = bestSubstringMatch(q, w);
    out.closestInWindow = {
      score: scoreOf(m.dist, q.length), lineCount: inWin.length,
      matchNormalized: clip(w.slice(m.start, m.end)),
      contextNormalized: clip(w.slice(Math.max(0, m.start - 60), m.end + 60)),
    };
  } else {
    out.closestInWindow = { score: null, lineCount: 0, matchNormalized: '', contextNormalized: '' }; // no line starts within the window
  }

  // everywhere: normalise line by line, remember which line each character belongs to
  let all = '';
  const offsets = []; // [startIndexInAll, lineStartSeconds]
  for (const l of lines) {
    const t = normalizeText(l.text);
    if (!t) continue;
    if (all) all += ' ';
    offsets.push([all.length, l.start]);
    all += t;
  }
  if (all) {
    const m = bestSubstringMatch(q, all);
    let time = offsets.length ? offsets[0][1] : 0;
    for (const [off, t] of offsets) { if (off <= m.start) time = t; else break; }
    out.bestAnywhere = {
      score: scoreOf(m.dist, q.length), time, timeLabel: fmtStamp(time),
      matchNormalized: clip(all.slice(m.start, m.end)),
      contextNormalized: clip(all.slice(Math.max(0, m.start - 60), m.end + 60)),
    };
  }

  const win = out.closestInWindow.score, any = out.bestAnywhere ? out.bestAnywhere.score : 0;
  if (win !== null && win >= LIMITS.minSimilarity) out.diagnosis = 'passes_the_check';
  else if (any >= LIMITS.minSimilarity) out.diagnosis = 'timestamp_wrong: the wording is in the transcript, but at ' + out.bestAnywhere.timeLabel;
  else if (win === null) out.diagnosis = 'no_transcript_lines_in_window';
  else if (any >= 0.75) out.diagnosis = 'near_miss_wording: close to the transcript, but over the 10% difference allowed';
  else out.diagnosis = 'wording_not_in_transcript: no good match anywhere (probably a paraphrase)';
  return out;
}

// Turn the error strings into structured objects (the strings themselves are what is sent back to the model).
//   { check:'shape'|'truth', field, message, citation?, start_seconds?, quote?, quoteLength?, hitsQuoteLimit?, ...diagnoseQuote() }
export function explainIssues(check, messages, value, lines) {
  return messages.map((message) => {
    const m = message.match(/^(citations\[(\d+)\](?:\.\w+)?|citations|answer|found_in_video|confidence)\b/);
    const issue = { check, field: m ? m[1] : 'reply', message };
    if (m && m[2] !== undefined && value && Array.isArray(value.citations) && isObj(value.citations[+m[2]])) {
      const c = value.citations[+m[2]];
      issue.citation = +m[2];
      issue.start_seconds = c.start_seconds;
      if (typeof c.quote === 'string') {
        issue.quote = c.quote;
        issue.quoteLength = c.quote.length;
        issue.hitsQuoteLimit = c.quote.length >= LIMITS.quoteMax; // 200 is the limit; more than 200 is a shape error
        if (check === 'truth' && /\.quote not found/.test(message) && typeof c.start_seconds === 'number') {
          Object.assign(issue, diagnoseQuote(c.quote, c.start_seconds, lines));
        }
      }
    }
    return issue;
  });
}

// ---------- both layers ----------
// -> { ok, value, shapeOk, truthOk, shapeErrors, truthErrors, errors }
export function validateReply(text, lines, videoLengthSeconds) {
  const parsed = parseReply(text);
  const value = parsed.errors.length ? null : dedupeCitations(parsed.value);
  const shapeErrors = parsed.errors.length ? parsed.errors : validateShape(value);
  const shapeOk = shapeErrors.length === 0;
  const truthErrors = shapeOk ? validateTruth(value, lines, videoLengthSeconds) : [];
  const truthOk = shapeOk && truthErrors.length === 0;
  const issues = [...explainIssues('shape', shapeErrors, value, lines), ...explainIssues('truth', truthErrors, value, lines)];
  return { ok: shapeOk && truthOk, value: shapeOk ? value : null, parsed: value, shapeOk, truthOk, shapeErrors, truthErrors, errors: [...shapeErrors, ...truthErrors], issues };
}
