// Chaos mode: each corruption is caught by the right check; the retry is never corrupted; off by default does nothing;
// the benchmark can never turn it on (static check of the source).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { corrupt, makeChaosHook, CHAOS_KINDS, lengthOrLastLine } from '../sidepanel/chaos.js';
import { validateReply, validateShape, parseReply } from '../shared/validate.js';
import { fmtStamp, videoLengthFromLines } from '../shared/prompts.js';
import { describeAttempt } from '../shared/diagnostics.js';
import { askVerified } from '../shared/pipeline.js';
import { makeFakeFetch, newFakeState, syntheticTranscripts } from '../bench/fake.mjs';

const lines = syntheticTranscripts().A.lines;
const LEN = videoLengthFromLines(lines);
const A1 = lines.find((l) => /50257/.test(l.text));
const good = { answer: 'GPT-2 has 50,257 tokens.', found_in_video: true, confidence: 'high', citations: [{ start_seconds: A1.start, quote: A1.text }] };
const goodText = JSON.stringify(good);
const seq = (...xs) => { let i = 0; return () => xs[Math.min(i++, xs.length - 1)]; }; // a fake Math.random
const ctx = { lines, videoLengthSeconds: LEN };

test('the untouched reply passes (so any failure below is the chaos)', () => { assert.equal(validateReply(goodText, lines, LEN).ok, true); });

test('remove a field: the SHAPE check catches it, the truth check does not run', () => {
  for (const [i, f] of [[0, 'answer'], [0.3, 'found_in_video'], [0.6, 'citations'], [0.9, 'confidence']]) {
    const r = corrupt(goodText, 'remove-field', { ...ctx, rng: seq(i) });
    assert.equal(r.applied, true); assert.match(r.note, new RegExp(`removed the field "${f}"`));
    const v = validateReply(r.text, lines, LEN);
    assert.equal(v.shapeOk, false); assert.match(v.shapeErrors.join(' '), new RegExp(f + '( is missing|\\b)'));
    assert.deepEqual(v.truthErrors, [], 'truth is not run when the shape failed');
  }
});

test('wrong type: start_seconds becomes "four minutes"; the SHAPE check catches it; no truth check, no diagnostics crash, no NaN', () => {
  const r = corrupt(goodText, 'wrong-type', { ...ctx, rng: seq(0) });
  assert.equal(JSON.parse(r.text).citations[0].start_seconds, 'four minutes');
  const v = validateReply(r.text, lines, LEN);
  assert.equal(v.shapeOk, false); assert.match(v.shapeErrors.join(' '), /start_seconds must be a number/); assert.deepEqual(v.truthErrors, []);
  const h = { attempt: 1, modelLabel: 'X', ok: false, text: r.text, parsed: v.parsed, shapeOk: false, truthOk: false, shapeErrors: v.shapeErrors, truthErrors: [], issues: v.issues, sentBack: 'x' };
  const out = describeAttempt(h, 2);
  assert.ok(!/NaN/.test(out)); assert.ok(out.includes('"four minutes"'));
});

test('timestamp past the end: video length + 600; shape passes, the TRUTH check catches it', () => {
  const r = corrupt(goodText, 'past-end', { ...ctx, rng: seq(0) });
  assert.equal(JSON.parse(r.text).citations[0].start_seconds, LEN + 600);
  const v = validateReply(r.text, lines, LEN);
  assert.equal(v.shapeOk, true); assert.equal(v.truthOk, false); assert.match(v.truthErrors.join(' '), /is after the end of the video/);
});

test('past the end with an unknown video length: uses the seconds number of the last line (line.start), never the display text', () => {
  const last = lines[lines.length - 1].start;
  assert.equal(lengthOrLastLine(undefined, lines), last); assert.equal(lengthOrLastLine(0, lines), last); assert.equal(lengthOrLastLine(NaN, lines), last);
  const r = corrupt(goodText, 'past-end', { lines, videoLengthSeconds: undefined, rng: seq(0) });
  assert.equal(JSON.parse(r.text).citations[0].start_seconds, last + 600);
});

test('made-up quote: a sentence that is not in the transcript; shape passes, the TRUTH check catches it', () => {
  const r = corrupt(goodText, 'fake-quote', { ...ctx, rng: seq(0) });
  const q = JSON.parse(r.text).citations[0].quote;
  assert.notEqual(q, A1.text); assert.ok(q.length >= 15 && q.length <= 200);
  const v = validateReply(r.text, lines, LEN);
  assert.equal(v.shapeOk, true); assert.equal(v.truthOk, false); assert.match(v.truthErrors.join(' '), /quote not found in the transcript/);
});

test('made-up quote: if the real truth check would PASS a sentence (it is in the transcript), a different sentence is picked', () => {
  const tricky = [{ start: 100, text: 'The speaker explains that bananas are the secret ingredient of every tokenizer.' }, ...lines];
  const base = JSON.stringify({ ...good, citations: [{ start_seconds: 100, quote: 'The speaker explains that bananas are the secret ingredient' }] });
  const r = corrupt(base, 'fake-quote', { lines: tricky, videoLengthSeconds: LEN, rng: seq(0) });
  const q = JSON.parse(r.text).citations[0].quote;
  assert.ok(!/bananas are the secret ingredient of every tokenizer/.test(q), 'the first sentence would have passed the check, so it was skipped');
  const v = validateReply(r.text, tricky, LEN);
  assert.equal(v.truthOk, false);
});

test('no citations: wrong type / past the end / made-up quote fall back to "remove a field" and say so', () => {
  const none = JSON.stringify({ answer: 'Not covered.', found_in_video: false, confidence: 'high', citations: [] });
  for (const kind of ['wrong-type', 'past-end', 'fake-quote']) {
    const r = corrupt(none, kind, { ...ctx, rng: seq(0) });
    assert.match(r.note, /no citations to corrupt, so instead removed the field/); assert.equal(validateReply(r.text, lines, LEN).shapeOk, false);
  }
});

test('a first reply that is not valid JSON is not corrupted, and the note says so', () => {
  for (const bad of ['not json at all', '', '{"answer": "cut off', '[1,2]']) {
    const r = corrupt(bad, 'random', ctx);
    assert.equal(r.applied, false); assert.equal(r.text, bad); assert.match(r.note, /not valid JSON/);
  }
});

test('a deep copy is corrupted: the original is untouched; "random" can pick every kind', () => {
  const parsed = parseReply(goodText).value; const before = JSON.stringify(parsed);
  corrupt(goodText, 'wrong-type', { ...ctx, rng: seq(0) });
  assert.equal(JSON.stringify(parseReply(goodText).value), before);
  const kinds = new Set([0, 0.3, 0.6, 0.9].map((x) => corrupt(goodText, 'random', { ...ctx, rng: seq(x, 0) }).kind));
  assert.deepEqual([...kinds].sort(), ['fake-quote', 'past-end', 'remove-field', 'wrong-type']);
  assert.deepEqual(CHAOS_KINDS.map((k) => k.id), ['random', 'remove-field', 'wrong-type', 'past-end', 'fake-quote']);
});

test('fmtStamp shows ? (never NaN:NaN) when start_seconds is not a finite number', () => {
  for (const x of ['four minutes', undefined, null, NaN, Infinity, {}]) assert.equal(fmtStamp(x), '?');
  assert.equal(fmtStamp(274), '4:34'); assert.equal(fmtStamp(4724), '1:18:44');
});

// ---------------------------------------------------------------- through the real pipeline, with the fake provider
const tasksCfg = JSON.parse(fs.readFileSync(new URL('../bench/tasks.json', import.meta.url)));
const a1 = tasksCfg.tasks.find((t) => t.id === 'a1');
async function ask(extra) {
  const state = newFakeState(); const bodies = [];
  const fake = makeFakeFetch({ tasks: tasksCfg.tasks, warmupQuestion: tasksCfg.warmup.question, state });
  const real = globalThis.fetch;
  globalThis.fetch = (u, o) => { bodies.push(JSON.parse(o.body)); return fake(u, o); };
  try { return { r: await askVerified({ modelId: 'claude-haiku-5-5', key: 'k', lines, question: a1.question, timeoutMs: 2000, idleMs: 1000, ...extra }), bodies }; }
  finally { globalThis.fetch = real; }
}

test('off by default: no hook, nothing changes (one attempt, no note)', async () => {
  const { r, bodies } = await ask({});
  assert.equal(r.ok, true); assert.equal(r.attempts, 1); assert.equal(r.history[0].note, null); assert.equal(bodies.length, 1);
});

test('chaos ON through the real pipeline: the first reply is corrupted, the checks catch it, the retry (sent the CORRUPTED reply, never corrupted itself) fixes it', async () => {
  for (const kind of ['remove-field', 'wrong-type', 'past-end', 'fake-quote']) {
    let hookCalls = 0; const notes = [];
    const { r, bodies } = await ask({ transformFirstReply: (c) => { hookCalls++; return makeChaosHook(kind, (n) => notes.push(n))(c); } });
    assert.equal(hookCalls, 1, kind + ': the hook runs for attempt 1 only');
    assert.equal(r.attempts, 2); assert.equal(r.ok, true, kind + ': the retry fixed it');
    assert.equal(r.history[0].ok, false); assert.ok(r.history[0].note && r.history[0].note === notes[0]);
    assert.equal(r.history[1].note, null, 'the retry is never corrupted');
    const assistant = bodies[1].messages[1];                                       // the retry sends the corrupted reply back as the assistant turn
    assert.equal(assistant.role, 'assistant');
    const sent = typeof assistant.content === 'string' ? assistant.content : assistant.content.map((b) => b.text).join('');
    assert.equal(sent, r.history[0].text, kind + ': the assistant turn is exactly the corrupted text');
    assert.equal(validateReply(r.history[1].text, lines, LEN).ok, true, 'the retry reply is the untouched, valid one');
    const shapeKind = kind === 'remove-field' || kind === 'wrong-type';
    assert.equal(r.history[0].shapeOk, !shapeKind, kind + ': caught by the ' + (shapeKind ? 'shape' : 'truth') + ' check');
  }
});

test('a hook that throws or returns nothing never breaks a run', async () => {
  const { r } = await ask({ transformFirstReply: () => { throw new Error('boom'); } });
  assert.equal(r.ok, true); assert.equal(r.attempts, 1);
  const { r: r2 } = await ask({ transformFirstReply: () => undefined });
  assert.equal(r2.ok, true);
});

// ---------------------------------------------------------------- static checks
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
test('STATIC: the benchmark can never turn chaos on (no import, no hook, no setting in bench/ or in the run path)', () => {
  for (const f of ['../bench/run.mjs', '../bench/lib.mjs', '../bench/compare.mjs']) {
    const src = read(f);
    assert.ok(!/chaos|transformFirstReply|sidepanel\//i.test(src), f + ' must not mention chaos, the hook or sidepanel/');
  }
  const run = read('../bench/run.mjs');
  assert.ok(/askVerified\(\{ modelId, key, lines/.test(run) && !/transformFirstReply/.test(run), 'run.mjs calls askVerified without the hook');
});

test('STATIC: chaos code is outside shared/; chaos is off unless the saved setting is exactly true; only the panel sets the hook', () => {
  for (const f of fs.readdirSync(new URL('../shared/', import.meta.url))) assert.ok(!/chaos/i.test(f) && !/sidepanel\/chaos/.test(read('../shared/' + f)), 'shared/' + f);
  assert.ok(fs.existsSync(new URL('../sidepanel/chaos.js', import.meta.url)));
  assert.match(read('../sidepanel/ask.js'), /cs\.chaosOn !== true\) return undefined/);
  assert.match(read('../options/options.js'), /r\.chaosOn === true/);
  assert.match(read('../shared/pipeline.js'), /attempt === 1 && transformFirstReply/);
  assert.match(read('../sidepanel/ask.js'), /chaosTag = ' · chaos: '/);
});

// ---------------------------------------------------------------- raw-output boxes
import { rawBoxes } from '../sidepanel/rawboxes.js';

test('raw output boxes: normally one box; with chaos the model\'s REAL text first, then "After chaos (what the checks saw)"; the retry stays one box', async () => {
  const real = JSON.stringify(good);
  let seen;
  const { r } = await ask({ transformFirstReply: (c) => { const x = makeChaosHook('fake-quote')(c); seen = c.text; return x; } });
  const h0 = r.history[0], h1 = r.history[1];
  assert.equal(h0.original, seen, 'the pipeline kept exactly what the model wrote');
  assert.notEqual(h0.text, h0.original, 'and text is what the checks saw (corrupted)');
  const b0 = rawBoxes(h0);
  assert.deepEqual(b0.map((b) => b.summary), ['Raw model output before parsing (first 2,000 characters)', 'After chaos (what the checks saw)']);
  assert.equal(b0[0].text, h0.original); assert.equal(b0[1].text, h0.text);
  assert.ok(JSON.parse(b0[0].text).citations[0].quote === A1.text, 'box 1 is the real quote, not the made-up one');
  assert.ok(JSON.parse(b0[1].text).citations[0].quote !== A1.text, 'box 2 is the corrupted one');
  assert.equal(h1.original, undefined); assert.equal(rawBoxes(h1).length, 1, 'retry boxes stay as they are');
  // no chaos at all: one box, no "original" field
  const { r: plain } = await ask({});
  assert.equal(plain.history[0].original, undefined); assert.equal(rawBoxes(plain.history[0]).length, 1);
  // a hook that returns the SAME text changes nothing
  const { r: same } = await ask({ transformFirstReply: (c) => ({ text: c.text, note: 'n' }) });
  assert.equal(same.history[0].original, undefined);
  assert.ok(real);
});

test('STATIC: the panel builds its raw-output boxes from rawBoxes()', () => {
  const src = fs.readFileSync(new URL('../sidepanel/ask.js', import.meta.url), 'utf8');
  assert.match(src, /for \(const box of rawBoxes\(h\)\)/);
});
