// Prompts and transcript formatting. Plain ES module: no chrome.*, no DOM.

// Which prompt text and transcript format produced a result. The benchmark stores it in every results file
// (a file without it counts as "v1": lines shown as "[mm:ss] text", the model had to do the arithmetic).
export const PROMPT_VERSION = 'v2-seconds';

// The quote rules, used in BOTH the system prompt and the retry message (so they cannot drift apart).
// Models count tokens, not characters, so the prompt asks for a safety margin: under 150, while validate.js still allows up to 200.
export const QUOTE_RULES = [
  'Each quote must be:',
  '- the shortest exact phrase from the transcript that proves the specific point. Pick a distinctive phrase, not filler like "so what we\'re going to do".',
  '- at least about 5 words, ideally 5 to 20 words, and under 150 characters (never over 200).',
  '- one single contiguous span copied word for word: no "...", no stitching separate parts together, no added or changed words. Quoting only part of a sentence is fine.',
  '- written WITHOUT the [274s | 4:34]-style tag at the start of the line, and with no tag in the middle either. Never paraphrase and never invent a quote.',
  'For start_seconds: copy the number before the "s" in the tag of the line where the quote begins (the tag [274s | 4:34] gives 274). No arithmetic.',
].join('\n');

export const SYSTEM_PROMPT = [
  'You answer questions about one YouTube lecture.',
  'The transcript is given as lines in the form "[274s | 4:34] text". The number before the "s" is the second the line starts, counted from the start of the video. The part after the "|" is the same time as minutes:seconds (or hours:minutes:seconds, e.g. [4724s | 1:18:44]) for reading only.',
  'Answer ONLY from the transcript. Do not use outside knowledge, and do not guess.',
  'If the transcript does not contain the answer, set found_in_video to false, give no citations, and say in the answer that the lecture does not cover it.',
  '',
  'Reply with ONE JSON object and nothing else, with these fields in this order:',
  '- "answer": string, 1 to 1200 characters, short and plain.',
  '- "found_in_video": true if the transcript answers the question, otherwise false.',
  '- "citations": array of 0 to 5 items, one per part of the lecture you relied on. Each item is {"start_seconds": number, "quote": string}.',
  '    start_seconds is a plain number: copy the number before the "s" from the tag of the line where the quote begins ([754s | 12:34] gives 754). No arithmetic. Never write 12.34 and never write the string "12:34".',
  '    quote: see the quote rules below.',
  '    Use the start time of the line where the quote begins as start_seconds.',
  '- "confidence": "high", "medium" or "low".',
  'If found_in_video is true there must be at least one citation.',
  '',
  QUOTE_RULES,
].join('\n');

// Second turn after a failed check: the exact error messages go back to the model.
export function retryMessage(errors) {
  return [
    'Your previous reply failed these checks:',
    ...errors.map((e) => '- ' + e),
    '',
    'Reply again with the corrected JSON object only, in the same format. start_seconds must be the number before the "s" in the tag of the line where the quote begins.',
    '',
    QUOTE_RULES,
  ].join('\n');
}

// Human time for display: 4:34, and past an hour 1:18:44 (the same style as the part after "|" in a transcript tag).
export function fmtStamp(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '?'; // a string or missing start_seconds must never show NaN:NaN
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}
// The tag in front of every transcript line: "274s | 4:34", "4724s | 1:18:44"
export const lineTag = (seconds) => `${Math.max(0, Math.floor(Number(seconds) || 0))}s | ${fmtStamp(seconds)}`;

// lines: [{ start: seconds, text }, ...]  ->  "[274s | 4:34] text" lines for the prompt
export function transcriptToLines(lines) {
  return lines
    .map((l) => ({ start: l.start, text: String(l.text).replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text)
    .map((l) => '[' + lineTag(l.start) + '] ' + l.text)
    .join('\n');
}

// The panel stores [[seconds, text], ...]; everything shared works on [{start, text}].
export const toLines = (segments) => segments.map(([start, text]) => ({ start: Number(start), text: String(text) }));

// The video length used by the truth check: last line start + 15 s. (Not video.duration: ads change it.)
export const videoLengthFromLines = (lines) => (lines.length ? lines[lines.length - 1].start + 15 : 0);
