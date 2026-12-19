// Chaos mode (for demos and testing): corrupt the FIRST reply on purpose, so the checks can be seen catching it.
// Lives in sidepanel/, never in shared/, and bench/run.mjs never imports it. Plain ES module: no chrome.*, no DOM.
import { parseReply, validateTruth } from '../shared/validate.js';

export const CHAOS_KINDS = [
  { id: 'random', label: 'random' },
  { id: 'remove-field', label: 'remove a field' },
  { id: 'wrong-type', label: 'wrong type' },
  { id: 'past-end', label: 'timestamp past the end of the video' },
  { id: 'fake-quote', label: 'made-up quote' },
];
const CONCRETE = ['remove-field', 'wrong-type', 'past-end', 'fake-quote'];
const REQUIRED = ['answer', 'found_in_video', 'citations', 'confidence']; // the four fields validate.js requires

const FAKE_SENTENCES = [
  'The speaker explains that bananas are the secret ingredient of every tokenizer.',
  'Remember that the moon landing was livestreamed through a Python notebook.',
  'He says the whole course can be summarised by one purple elephant.',
  'At this point the lecturer recites the entire alphabet backwards in Latin.',
];

const pick = (arr, rng) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

// The video length for "past the end". If it is unknown, the seconds number of the LAST transcript line
// (the 274 in [274s | 4:34], which is line.start). The display text (4:34, 1:18:44) is never parsed.
export function lengthOrLastLine(videoLengthSeconds, lines) {
  if (Number.isFinite(videoLengthSeconds) && videoLengthSeconds > 0) return videoLengthSeconds;
  return lines && lines.length ? Number(lines[lines.length - 1].start) || 0 : 0;
}

// text: the full first reply. -> { text, note, applied, kind }
//   applied false: nothing was changed (text is returned as it came); note says why.
// A deep copy is corrupted; the original text is never modified.
export function corrupt(text, kind, { lines, videoLengthSeconds, rng = Math.random } = {}) {
  const parsed = parseReply(text);
  const v0 = parsed.value;
  if (!v0 || typeof v0 !== 'object' || Array.isArray(v0)) return { text, note: 'the first reply was not valid JSON to begin with, so nothing was corrupted', applied: false, kind: null };
  const v = JSON.parse(JSON.stringify(v0));
  let k = kind === 'random' || !CONCRETE.includes(kind) ? pick(CONCRETE, rng) : kind;
  let prefix = '';
  const hasCitation = Array.isArray(v.citations) && v.citations.length > 0 && v.citations.every((c) => c && typeof c === 'object');
  if (k !== 'remove-field' && !hasCitation) { k = 'remove-field'; prefix = 'there are no citations to corrupt, so instead '; }
  const i = hasCitation ? Math.min(v.citations.length - 1, Math.floor(rng() * v.citations.length)) : -1;
  let note;
  if (k === 'remove-field') {
    const present = REQUIRED.filter((f) => f in v);
    const f = pick(present.length ? present : REQUIRED, rng);
    delete v[f];
    note = `${prefix}removed the field "${f}"`;
  } else if (k === 'wrong-type') {
    v.citations[i].start_seconds = 'four minutes';
    note = `made citations[${i}].start_seconds the text "four minutes" instead of a number`;
  } else if (k === 'past-end') {
    const len = lengthOrLastLine(videoLengthSeconds, lines);
    v.citations[i].start_seconds = len + 600;
    note = `moved citations[${i}].start_seconds to ${len + 600} seconds, past the end of the video (${len} s)`;
  } else {
    const c = v.citations[i];
    const len = lengthOrLastLine(videoLengthSeconds, lines);
    let sentence = null;
    // the real truth check must reject the sentence; if it would pass, pick another one
    for (const s of FAKE_SENTENCES) {
      const probe = { found_in_video: true, citations: [{ start_seconds: Number.isFinite(c.start_seconds) ? c.start_seconds : 0, quote: s }] };
      if (validateTruth(probe, lines || [], len + 1e6).length > 0) { sentence = s; break; }
    }
    if (!sentence) sentence = 'Zxqv wblat ' + Math.random().toString(36).slice(2) + ' not in this lecture at all.';
    c.quote = sentence;
    note = `replaced citations[${i}].quote with a sentence that is not in the transcript`;
  }
  return { text: JSON.stringify(v), note, applied: true, kind: k };
}

// The function askVerified calls as transformFirstReply (never for the retry).
export const makeChaosHook = (kind, onNote) => ({ text, lines, videoLengthSeconds }) => {
  const r = corrupt(text, kind, { lines, videoLengthSeconds });
  if (onNote) onNote(r.note);
  return r;
};
export const chaosLabel = (kind) => (CHAOS_KINDS.find((x) => x.id === kind) || CHAOS_KINDS[0]).label;
