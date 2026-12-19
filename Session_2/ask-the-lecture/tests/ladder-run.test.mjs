// The panel's escalation ladder (sidepanel/ladder.js), driven by FAKE callers only: no network, no storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runLadder, describeTrail, ladderCost, hookForRung } from '../sidepanel/ladder.js';
import { AskError } from '../shared/api.js';
import { LADDER, LADDER_TOTAL_MS, MODELS, MODEL_CHOICES, DEFAULT_MODEL, modelById } from '../shared/config.js';

const [FL, H, S] = LADDER.rungs;
const U0 = { input: 1000, output: 100, thinking: 0, cached: 0, cacheWritten: 0 };
const good = (rung) => ({ ok: true, attempts: 1, reply: { answer: 'by ' + rung.short, found_in_video: true, confidence: 'high', citations: [] }, history: [{ attempt: 1, ok: true, modelLabel: rung.short, shapeOk: true, truthOk: true }], attemptUsages: [U0], errors: [] });
const failed = (rung, shapeOk = true) => ({ ok: false, attempts: 2, reply: null, rejected: { answer: 'wrong from ' + rung.short, found_in_video: true, confidence: 'low', citations: [] },
  history: [{ attempt: 1, ok: false, modelLabel: rung.short, shapeOk, truthOk: false }, { attempt: 2, ok: false, modelLabel: rung.short, shapeOk, truthOk: false }], attemptUsages: [U0, U0], errors: ['x'] });
const fake = (script) => { const calls = []; const fn = async (rung, o) => { calls.push(rung.short); return script[rung.short](rung, o); }; fn.calls = calls; return fn; };
const run = (callRung, extra = {}) => runLadder({ rungs: LADDER.rungs, callRung, totalMs: 5000, ...extra });
const ask = (code, msg = 'x') => () => { throw new AskError(code, msg); };

test('the Settings choice: a ladder entry is added, the real models and the default are unchanged', () => {
  assert.deepEqual(MODEL_CHOICES.map((m) => m.id), [...MODELS.map((m) => m.id), 'ladder']);
  assert.equal(MODEL_CHOICES.at(-1).label, 'Ladder: Flash-Lite -> Haiku -> Sonnet (cheapest first)');
  assert.deepEqual(MODELS.map((m) => m.id), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'gemini-flash', 'gemini-flash-lite']);
  assert.equal(DEFAULT_MODEL, 'claude-haiku-5-5');
  assert.throws(() => modelById('ladder'), /unknown model/, 'the ladder is not a model: modelById stays strict');
  assert.equal(LADDER_TOTAL_MS, 240000);
  assert.deepEqual(LADDER.rungs.map((r) => r.id), ['gemini-flash-lite', 'claude-haiku-5-5', 'claude-sonnet-5-5']);
});

test('a pass on rung 1 is final: rungs 2 and 3 are never called', async () => {
  const c = fake({ 'Flash-Lite': good, Haiku: good, Sonnet: good });
  const out = await run(c);
  assert.equal(out.status, 'verified'); assert.equal(out.answeredBy.short, 'Flash-Lite'); assert.deepEqual(c.calls, ['Flash-Lite']);
  assert.equal(describeTrail(out), 'Answered by Flash-Lite');
});

test('an honest "not covered" that passes the checks is final too (no escalation)', async () => {
  const c = fake({ 'Flash-Lite': (r) => ({ ...good(r), reply: { answer: 'Not covered.', found_in_video: false, confidence: 'high', citations: [] } }), Haiku: good, Sonnet: good });
  assert.deepEqual([(await run(c)).status, c.calls], ['verified', ['Flash-Lite']]);
});

test('failing the checks after the retry escalates one rung at a time; the trail says which check failed', async () => {
  const c = fake({ 'Flash-Lite': (r) => failed(r, true), Haiku: good, Sonnet: good });
  const out = await run(c);
  assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku']);
  assert.equal(out.answeredBy.short, 'Haiku');
  assert.equal(describeTrail(out), 'Answered by Haiku (Flash-Lite failed the truth check after retry)');
  const c2 = fake({ 'Flash-Lite': (r) => failed(r, false), Haiku: (r) => failed(r, true), Sonnet: good });
  const o2 = await run(c2);
  assert.equal(describeTrail(o2), 'Answered by Sonnet (Flash-Lite failed the shape check after retry; Haiku failed the truth check after retry)');
  assert.deepEqual(c2.calls, ['Flash-Lite', 'Haiku', 'Sonnet']);
});

test('an unavailable provider escalates (rate limit, busy, timeout, offline, key problems); text said so; "Why" gets an entry for that rung', async () => {
  for (const [code, text] of [['RATE_LIMIT', 'rate limit'], ['OVERLOADED', 'provider busy'], ['TIMEOUT', 'timed out'], ['OFFLINE', 'no internet'], ['BAD_KEY', 'key rejected'], ['NO_CREDITS', 'out of credits'], ['OTHER', 'provider error']]) {
    const c = fake({ 'Flash-Lite': ask(code), Haiku: good, Sonnet: good });
    const out = await run(c);
    assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku'], code); assert.equal(describeTrail(out), `Answered by Haiku (Flash-Lite unavailable: ${text})`);
    assert.ok(out.history.some((h) => h.modelLabel === 'Flash-Lite' && h.callError === code && !h.ok), 'the rung appears in the failures list');
  }
});

test('a missing key is "skipped": counts as unavailable, the next rung runs, and the text says so', async () => {
  const c = fake({ 'Flash-Lite': ask('NO_KEY'), Haiku: ask('NO_KEY'), Sonnet: good });
  const out = await run(c);
  assert.equal(describeTrail(out), 'Answered by Sonnet (Flash-Lite skipped (no key); Haiku skipped (no key))');
});

test('every rung fails the checks: "unverified", the LAST rung\'s answer is kept to show greyed as NOT verified, and nothing is called twice', async () => {
  const c = fake({ 'Flash-Lite': failed, Haiku: failed, Sonnet: failed });
  const out = await run(c);
  assert.equal(out.status, 'unverified'); assert.equal(out.result, null); assert.equal(out.rejected.rung.short, 'Sonnet'); assert.equal(out.rejected.reply.answer, 'wrong from Sonnet');
  assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku', 'Sonnet']);
  assert.equal(out.history.filter((h) => !h.ok).length, 6, 'every rung\'s failures are kept, labelled by model');
  assert.match(describeTrail(out), /^No verified answer \(Flash-Lite failed the truth check after retry; Haiku .*; Sonnet .*\)$/);
});

test('every rung unavailable: status "none" and nothing to show', async () => {
  const out = await run(fake({ 'Flash-Lite': ask('RATE_LIMIT'), Haiku: ask('OVERLOADED'), Sonnet: ask('OFFLINE') }));
  assert.deepEqual([out.status, out.rejected, out.result], ['none', null, null]);
});

test('a refusal (or a bug) is not "unavailable": it is thrown, no escalation', async () => {
  const c = fake({ 'Flash-Lite': ask('REFUSED'), Haiku: good, Sonnet: good });
  await assert.rejects(run(c), (e) => e.code === 'REFUSED'); assert.deepEqual(c.calls, ['Flash-Lite']);
});

test('never moves down: a later rung is never followed by an earlier one', async () => {
  const c = fake({ 'Flash-Lite': (r) => failed(r), Haiku: (r) => failed(r), Sonnet: good });
  await run(c); assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku', 'Sonnet']);
});

test('Stop cancels the whole ladder: the running call is aborted, later rungs are never called, nothing is kept to show', async () => {
  const ctl = new AbortController(); let sawAbort = false;
  const c = fake({ 'Flash-Lite': (r) => failed(r), Haiku: (r, o) => new Promise((_, rej) => { setTimeout(() => ctl.abort(), 20); o.signal.addEventListener('abort', () => { sawAbort = true; rej(new AskError('STOPPED', 'Stopped.')); }); }), Sonnet: good });
  const out = await run(c, { signal: ctl.signal });
  assert.equal(out.status, 'stopped'); assert.equal(sawAbort, true); assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku']);
  assert.deepEqual([out.rejected, out.result], [null, null], 'No verified answer, nothing greyed');
  const pre = new AbortController(); pre.abort();
  const c2 = fake({ 'Flash-Lite': good, Haiku: good, Sonnet: good });
  assert.equal((await run(c2, { signal: pre.signal })).status, 'stopped'); assert.deepEqual(c2.calls, []);
});

test('the total limit (240 s in the app, shortened here) ends the whole ladder; the last completed answer is shown as NOT verified', async () => {
  const hang = (r, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new AskError('STOPPED', 'Stopped.'))));
  const c = fake({ 'Flash-Lite': (r) => failed(r), Haiku: hang, Sonnet: good });
  const t = Date.now();
  const out = await run(c, { totalMs: 120 });
  assert.ok(Date.now() - t < 2000);
  assert.equal(out.status, 'total-timeout'); assert.equal(out.rejected.reply.answer, 'wrong from Flash-Lite'); assert.deepEqual(c.calls, ['Flash-Lite', 'Haiku']);
  const c2 = fake({ 'Flash-Lite': hang, Haiku: good, Sonnet: good });
  const o2 = await run(c2, { totalMs: 60 });
  assert.deepEqual([o2.status, o2.rejected, o2.result, c2.calls], ['total-timeout', null, null, ['Flash-Lite']], 'no answer at the limit: "No verified answer", nothing greyed');
});

test('a rung that times out on its own (the existing 120 s per attempt) is just "unavailable": the ladder goes on', async () => {
  const out = await run(fake({ 'Flash-Lite': ask('TIMEOUT'), Haiku: good, Sonnet: good }), { totalMs: 5000 });
  assert.equal(out.status, 'verified'); assert.equal(out.answeredBy.short, 'Haiku');
});

test('chaos reaches rung 1 only', async () => {
  const hook = () => {}; const seen = [];
  await run(fake({ 'Flash-Lite': (r, o) => { seen.push(hookForRung(o.index, hook)); return failed(r); }, Haiku: (r, o) => { seen.push(hookForRung(o.index, hook)); return failed(r); }, Sonnet: (r, o) => { seen.push(hookForRung(o.index, hook)); return good(r); } }));
  assert.deepEqual(seen, [hook, undefined, undefined]);
  const src = fs.readFileSync(new URL('../sidepanel/ask.js', import.meta.url), 'utf8');
  assert.match(src, /transformFirstReply: hookForRung\(index, chaosHook\)/);
});

test('cost of every rung used: free tier $0, Haiku keeps its TODO note, Sonnet is priced; usage of failed rungs counts', async () => {
  const prices = JSON.parse(fs.readFileSync(new URL('../bench/prices.json', import.meta.url), 'utf8'));
  assert.equal(ladderCost([{ rung: FL, attemptUsages: [U0, U0] }], prices).text, '$0 (free tier)');
  const h = ladderCost([{ rung: FL, attemptUsages: [U0] }, { rung: H, attemptUsages: [{ ...U0, cached: 500 }] }], prices);
  assert.match(h.text, /TODO \(cache read price\)/);
  const s = ladderCost([{ rung: FL, attemptUsages: [U0] }, { rung: S, attemptUsages: [U0, U0] }], prices);
  assert.ok(Math.abs(s.usd - 2 * (1000 * 2 + 100 * 10) / 1e6) < 1e-12);
  assert.equal(ladderCost([], null).text, 'cost unknown');
  const out = await run(fake({ 'Flash-Lite': (r) => failed(r), Haiku: (r) => failed(r), Sonnet: good }));
  assert.equal(out.usages.length, 3); assert.deepEqual(out.usages.map((u) => u.attemptUsages.length), [2, 2, 1]);
});

test('STATIC: the ladder function has no chrome.* / storage / DOM; Settings and the panel know the ladder; the benchmark does not', () => {
  const src = fs.readFileSync(new URL('../sidepanel/ladder.js', import.meta.url), 'utf8');
  assert.ok(!/chrome\.|document\.|window\.|localStorage/.test(src));
  assert.match(fs.readFileSync(new URL('../options/options.js', import.meta.url), 'utf8'), /MODEL_CHOICES/);
  assert.match(fs.readFileSync(new URL('../options/options.html', import.meta.url), 'utf8'), /may therefore send the transcript to both Google and Anthropic/);
  for (const f of ['run.mjs', 'lib.mjs', 'compare.mjs', 'fake.mjs']) assert.ok(!/sidepanel\/ladder|runLadder|LADDER|MODEL_CHOICES/.test(fs.readFileSync(new URL('../bench/' + f, import.meta.url), 'utf8')), 'bench/' + f + ' does not use the ladder');
});
