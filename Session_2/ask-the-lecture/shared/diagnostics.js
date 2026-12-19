// Plain-text explanations of why an attempt failed. No chrome.*, no DOM, so the side panel,
// the console log and the tests all use the same text. Never contains keys or request headers.
import { fmtStamp } from './prompts.js';
import { LIMITS } from './validate.js';

const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
export const RAW_LIMIT = 2000;   // raw model output shown/logged
export const SNIPPET_LIMIT = 300; // each transcript snippet

export function describeIssue(i) {
  const L = [];
  L.push(`✗ ${i.check.toUpperCase()} · ${i.field}`);
  L.push(`  error: ${i.message}`);
  if (i.citation !== undefined) {
    const t = typeof i.start_seconds === 'number' ? `${i.start_seconds} (${fmtStamp(i.start_seconds)})` : JSON.stringify(i.start_seconds);
    L.push(`  start_seconds: ${t}`);
  }
  if (i.quote !== undefined) {
    L.push(`  quote (${i.quoteLength} characters${i.hitsQuoteLimit ? `, HIT THE ${LIMITS.quoteMax}-CHARACTER LIMIT` : ''}): “${clip(i.quote, SNIPPET_LIMIT)}”`);
  }
  if (i.quoteNormalized !== undefined) {
    L.push(`  quote, normalised: ${clip(i.quoteNormalized, SNIPPET_LIMIT)}`);
    const w = i.closestInWindow;
    if (w && w.score === null) L.push(`  closest within ±${i.windowSeconds} s: no transcript line starts in that window`);
    else if (w) L.push(`  closest within ±${i.windowSeconds} s (score ${w.score.toFixed(2)}, ${w.lineCount} line${w.lineCount === 1 ? '' : 's'}; the check passes at about ${LIMITS.minSimilarity.toFixed(2)}): ${clip(w.matchNormalized, SNIPPET_LIMIT)}`,
      `  …in context: ${clip(w.contextNormalized, SNIPPET_LIMIT)}`);
    const a = i.bestAnywhere;
    if (a) L.push(`  best match ANYWHERE (score ${a.score.toFixed(2)}, at ${a.timeLabel}): ${clip(a.matchNormalized, SNIPPET_LIMIT)}`,
      `  …in context: ${clip(a.contextNormalized, SNIPPET_LIMIT)}`);
    L.push(`  diagnosis: ${i.diagnosis}`);
  }
  return L.join('\n');
}

// One attempt (a history entry from pipeline.js) as text, without the raw output.
export function describeAttempt(h, total = 2) {
  // A call that was stopped, timed out or broke while streaming never reached the checks.
  const callHead = { STOPPED: 'stopped by you', TIMEOUT: 'timed out' }[h.callError] || 'the call failed';
  const head = h.callError
    ? `${h.modelLabel || 'model'} · try ${h.attempt} of ${total} · ${callHead} before the checks could run (the text below is only what had arrived)`
    : `${h.modelLabel || 'model'} · try ${h.attempt} of ${total} · shape ${h.shapeOk ? '✓' : '✗'} · truth ${h.shapeOk ? (h.truthOk ? '✓' : '✗') : 'not checked'}`;
  const L = [head, ''];
  for (const i of h.issues || []) L.push(describeIssue(i), '');
  if (h.sentBack) L.push('Sent back to the model on the retry (exact text):', ...h.sentBack.split('\n').map((x) => '  | ' + x), '');
  return L.join('\n').trimEnd();
}

export const rawOutput = (h) => (h.text ? clip(h.text, RAW_LIMIT) : '(empty reply)');
export const attemptsToExplain = (history) => history.filter((h) => !h.ok);
