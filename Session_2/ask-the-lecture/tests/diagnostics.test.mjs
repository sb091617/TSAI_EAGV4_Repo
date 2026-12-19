// Run with: node tests/diagnostics.test.mjs
import assert from 'assert';
import { validateReply, diagnoseQuote, findQuoteNear } from '../shared/validate.js';
import { describeAttempt, describeIssue, rawOutput, attemptsToExplain, RAW_LIMIT } from '../shared/diagnostics.js';
import { askVerified } from '../shared/pipeline.js';
import { retryMessage, videoLengthFromLines } from '../shared/prompts.js';

const lines = [
  { start: 0, text: 'Welcome to this lecture on neural networks.' },
  { start: 10, text: 'Today we will look at how attention works,' },
  { start: 14, text: 'and why it changed everything in language models.' },
  { start: 754, text: 'The softmax turns scores into probabilities.' },
  { start: 760, text: 'Then we multiply by the values.' },
  { start: 2462, text: 'Gradient descent just nudges every weight downhill.' },
  { start: 3000, text: 'Thanks for watching, see you next time!' },
];
const LEN = videoLengthFromLines(lines);
const reply = (cit, extra = {}) => JSON.stringify({ answer: 'An answer.', found_in_video: true, confidence: 'high', citations: cit, ...extra });
const run = (cit, extra) => validateReply(reply(cit, extra), lines, LEN);

// ---- the error STRINGS are unchanged (they are what the model is sent back) ----
{
  const r = run([{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }]);
  assert.deepStrictEqual(r.errors, ['citations[0].quote not found in the transcript near 1:40']);
  assert.deepStrictEqual(r.issues.map((i) => i.message), r.errors, 'every issue carries the exact message');
}

// ---- truth issue: wording is right, TIMESTAMP is wrong ----
{
  const r = run([{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }]);
  const i = r.issues[0];
  assert.strictEqual(i.check, 'truth');
  assert.strictEqual(i.field, 'citations[0].quote');
  assert.strictEqual(i.citation, 0);
  assert.strictEqual(i.start_seconds, 100);
  assert.strictEqual(i.quoteLength, 44);
  assert.strictEqual(i.hitsQuoteLimit, false);
  assert.strictEqual(i.quoteNormalized, 'the softmax turns scores into probabilities');
  assert.ok(i.closestInWindow.score < 0.9, 'window is the wrong part of the video');
  assert.strictEqual(i.bestAnywhere.score, 1);
  assert.strictEqual(i.bestAnywhere.time, 754);
  assert.strictEqual(i.bestAnywhere.timeLabel, '12:34');
  assert.strictEqual(i.bestAnywhere.matchNormalized, 'the softmax turns scores into probabilities');
  assert.ok(i.diagnosis.startsWith('timestamp_wrong') && i.diagnosis.includes('12:34'));
}

// ---- truth issue: WORDING is wrong (paraphrase) ----
{
  const q = 'Gradient descent is the algorithm that minimises the cost function';
  const r = run([{ start_seconds: 2462, quote: q }]);
  const i = r.issues[0];
  assert.ok(i.closestInWindow.score < 0.9 && i.closestInWindow.lineCount === 1);
  assert.ok(i.closestInWindow.contextNormalized.includes('gradient descent just nudges'), 'shows the real nearby text');
  assert.ok(i.bestAnywhere.score < 0.9 && i.bestAnywhere.time === 2462, 'best match is the same place, so the timestamp is fine');
  assert.ok(i.diagnosis.startsWith('wording_not_in_transcript') || i.diagnosis.startsWith('near_miss_wording'), i.diagnosis);
}

// ---- truth issue: nothing starts in the window ----
{
  const r = run([{ start_seconds: 1500, quote: 'something that was never said at all' }]);
  const i = r.issues[0];
  assert.strictEqual(i.closestInWindow.score, null);
  assert.strictEqual(i.closestInWindow.lineCount, 0);
  assert.strictEqual(i.diagnosis, 'no_transcript_lines_in_window');
  assert.ok(describeIssue(i).includes('no transcript line starts in that window'));
}

// ---- other truth issues ----
{
  const past = run([{ start_seconds: 99999, quote: 'The softmax turns scores into probabilities.' }]).issues[0];
  assert.strictEqual(past.check, 'truth'); assert.strictEqual(past.field, 'citations[0].start_seconds'); assert.strictEqual(past.start_seconds, 99999);
  assert.strictEqual(past.diagnosis, undefined, 'no quote diagnosis for a time past the end');
  const none = validateReply(reply([]), lines, LEN).issues[0];
  assert.strictEqual(none.check, 'truth'); assert.strictEqual(none.field, 'found_in_video');
}

// ---- shape issues: field, citation info, and the 200-character limit ----
{
  const long = 'x'.repeat(201);
  const r = run([{ start_seconds: 10, quote: long }]);
  assert.ok(!r.shapeOk && r.truthErrors.length === 0, 'truth is still skipped when the shape fails');
  const i = r.issues[0];
  assert.deepStrictEqual([i.check, i.field, i.citation, i.start_seconds, i.quoteLength, i.hitsQuoteLimit], ['shape', 'citations[0].quote', 0, 10, 201, true]);
  assert.ok(describeIssue(i).includes('HIT THE 200-CHARACTER LIMIT'));
  const at = run([{ start_seconds: 10, quote: 'a'.repeat(200) }]);
  assert.ok(at.shapeOk, '200 characters is allowed'); // allowed, so it only fails the truth check
  assert.strictEqual(at.issues[0].hitsQuoteLimit, true, 'a 200-character quote is flagged as at the limit');
  const mixed = validateReply(JSON.stringify({ answer: '', found_in_video: 'yes', citations: 'x', confidence: 'sure', extra: 1 }), lines, LEN);
  assert.deepStrictEqual(mixed.issues.map((i) => i.field), ['reply', 'answer', 'found_in_video', 'confidence', 'citations'], 'one issue per problem, each with its field');
  assert.ok(mixed.issues.some((i) => i.field === 'answer') && mixed.issues.some((i) => i.field === 'citations') && mixed.issues.every((i) => i.check === 'shape'));
  const nonJson = validateReply('totally not json', lines, LEN).issues[0];
  assert.deepStrictEqual([nonJson.check, nonJson.field], ['shape', 'reply']);
}

// ---- the explanation never changes the verdict ----
{
  for (const [t, q] of [[754, 'The softmax turns scores into probabilities.'], [100, 'The softmax turns scores into probabilities.'], [754, 'The softmax turns scorez into probabilitez']]) {
    const d = diagnoseQuote(q, t, lines);
    assert.strictEqual(d.closestInWindow.score >= 0.9, findQuoteNear(q, t, lines), 'score >= 0.90 exactly when the real check passes: ' + q + ' @' + t);
  }
}

// ---- text output: required pieces, and the size limits ----
{
  const r = run([{ start_seconds: 12, quote: 'The softmax turns scores into probabilities.' }]); // lines at 0, 10 and 14 are near 12
  const h = { attempt: 1, modelLabel: 'Claude Haiku 5.5', ok: false, text: 'x'.repeat(5000), shapeOk: r.shapeOk, truthOk: r.truthOk, issues: r.issues, sentBack: retryMessage(r.errors) };
  const txt = describeAttempt(h, 2);
  for (const part of ['Claude Haiku 5.5 · try 1 of 2', 'shape ✓ · truth ✗', '✗ TRUTH · citations[0].quote', 'start_seconds: 12 (0:12)', 'quote (44 characters)',
    'quote, normalised:', 'closest within ±30 s (score', 'best match ANYWHERE (score 1.00, at 12:34)', 'diagnosis: timestamp_wrong', 'Sent back to the model on the retry (exact text):', '| - citations[0].quote not found in the transcript near 0:12', '…in context:'])
    assert.ok(txt.includes(part), 'missing: ' + part + '\n' + txt);
  assert.ok(rawOutput(h).length <= RAW_LIMIT, 'raw output cut at 2,000 characters');
  const bigLine = [{ start: 0, text: 'word '.repeat(400) }];
  const big = diagnoseQuote('word '.repeat(30) + 'different ending here', 0, bigLine);
  assert.ok(big.closestInWindow.matchNormalized.length <= 300 && big.closestInWindow.contextNormalized.length <= 300 && big.bestAnywhere.contextNormalized.length <= 300, 'snippets are cut to about 300 characters');
}

// ---- pipeline keeps all of it: sentBack, history, rejected ----
const claudeOk = (text) => ({ ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } }) });
const fake = (rs) => { let n = 0; const bodies = []; globalThis.fetch = async (u, o) => { bodies.push(JSON.parse(o.body)); return rs[Math.min(n++, rs.length - 1)]; }; return bodies; };
const base = { modelId: 'claude-haiku-5-5', key: 'k', lines, question: 'q' };
{
  const lie = reply([{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }]);
  const bodies = fake([claudeOk(lie), claudeOk(reply([{ start_seconds: 754, quote: 'The softmax turns scores into probabilities.' }]))]);
  const r = await askVerified(base);
  assert.ok(r.ok && r.attempts === 2);
  assert.strictEqual(attemptsToExplain(r.history).length, 1);
  const h = r.history[0];
  assert.deepStrictEqual([h.attempt, h.modelLabel, h.ok], [1, 'Claude Haiku 5.5', false]);
  assert.strictEqual(h.sentBack, bodies[1].messages[2].content[0].text, 'sentBack is EXACTLY what the model received');
  assert.strictEqual(h.issues[0].bestAnywhere.timeLabel, '12:34');
  assert.strictEqual(r.history[1].sentBack, null);
}
{
  const bad = reply([{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }], { answer: 'Softmax is great.' });
  fake([claudeOk(bad), claudeOk(bad)]);
  const r = await askVerified(base);
  assert.ok(!r.ok && r.rejected && r.rejected.answer === 'Softmax is great.', 'the rejected answer is available (to show greyed out)');
  assert.strictEqual(attemptsToExplain(r.history).length, 2);
  fake([claudeOk('not json'), claudeOk('still not json')]);
  const r2 = await askVerified(base);
  assert.ok(!r2.ok && r2.rejected === null && r2.history[1].issues[0].field === 'reply');
}
{ // speed: diagnosing against a 3,500-line transcript stays fast
  const big = Array.from({ length: 3500 }, (_, i) => ({ start: i * 3, text: 'line number ' + i + ' talks about weights and biases and the chain rule' }));
  const t0 = Date.now();
  const d = diagnoseQuote('the chain rule explains how every weight changes the final cost', 5000, big);
  assert.ok(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0) + ' ms');
  assert.ok(d.bestAnywhere && typeof d.bestAnywhere.time === 'number');
}
console.log('all diagnostics tests passed');
