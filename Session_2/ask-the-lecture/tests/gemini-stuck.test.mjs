// Run with: node --test tests/gemini-stuck.test.mjs   (Node 20.6+)
// "The panel must never stay on 'retrying'": every attempt ends in a final state within its limit, whatever the provider does.
// Also: with Gemini selected, Claude is NEVER called. Short test timeouts, fake streams, no network.
import test from 'node:test';
import assert from 'node:assert';
import { askVerified } from '../shared/pipeline.js';
import { ask, resetModes } from '../shared/api.js';
import { modelById, MODELS } from '../shared/config.js';

let epoch = 0; // bumped after every test so that leftover fake streams stop
test.afterEach(() => { epoch++; });
const enc = new TextEncoder();
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref(); });
const lines = [
  { start: 0, text: 'Welcome to this lecture on neural networks.' },
  { start: 754, text: 'The softmax turns scores into probabilities.' },
  { start: 3000, text: 'Thanks for watching, see you next time!' },
];
const good = () => JSON.stringify({ answer: 'Softmax turns scores into probabilities.', found_in_video: true, confidence: 'high', citations: [{ start_seconds: 754, quote: 'The softmax turns scores into probabilities.' }] });
const lie = () => JSON.stringify({ answer: 'Wrong.', found_in_video: true, confidence: 'high', citations: [{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }] });
const GEM = { modelId: 'gemini-flash', key: 'AIza-SECRET-GEMINI', lines, question: 'q' };
const chunk = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
const gemText = (t) => chunk({ candidates: [{ content: { parts: [{ text: t }] } }] });
const gemDone = (t) => [gemText(t), chunk({ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 } })];

// plan: { steps, hang, preDelay, ignoreAbort, errorStatus, errorBody, headersDelay }
// ignoreAbort: simulates a browser whose fetch/body does NOT reject when the signal aborts (the worst case).
function fakeFetch(plans) {
  const calls = [];
  globalThis.fetch = async (url, opt) => {
    const plan = plans[Math.min(calls.length, plans.length - 1)];
    calls.push({ url, body: JSON.parse(opt.body), headers: opt.headers });
    const aborted = () => new DOMException('aborted', 'AbortError');
    const myEpoch = epoch;
    const wait = (ms) => new Promise((res, rej) => { const t = setTimeout(res, ms); t.unref(); if (!plan.ignoreAbort) opt.signal.addEventListener('abort', () => { clearTimeout(t); rej(aborted()); }, { once: true }); });
    if (!plan.ignoreAbort && opt.signal.aborted) throw aborted();
    if (plan.headersDelay) await wait(plan.headersDelay);
    if (plan.errorStatus) return { ok: false, status: plan.errorStatus, json: async () => plan.errorBody };
    if (plan.preDelay) await wait(plan.preDelay);
    const body = new ReadableStream({
      start(c) {
        let dead = false;
        if (!plan.ignoreAbort) opt.signal.addEventListener('abort', () => { dead = true; try { c.error(aborted()); } catch (e) { /* closed */ } }, { once: true });
        (async () => {
          for (const step of plan.steps || []) { if (dead || epoch !== myEpoch) return; if (typeof step === 'number') await sleep(step); else { try { c.enqueue(enc.encode(step)); } catch (e) { return; } await sleep(0); } }
          if (plan.hang) { while (!dead && epoch === myEpoch) await sleep(10); return; }
          if (!dead) { try { c.close(); } catch (e) { /* cancelled */ } }
        })();
      },
    });
    return { ok: true, status: 200, body };
  };
  return calls;
}
const geminiGood = () => ({ steps: gemDone(good()) });
const geminiLie = () => ({ steps: gemDone(lie()) });
const LIM = { idleMs: 80, timeoutMs: 250 };

// Run a whole question and assert it reaches a final state before `maxMs` (never hangs).
async function finishes(promise, maxMs) {
  let timer; const t0 = Date.now();
  const guard = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('STUCK: no final state after ' + maxMs + ' ms')), maxMs); });
  try { return await Promise.race([promise.then((v) => ({ value: v, ms: Date.now() - t0 }), (e) => ({ error: e, ms: Date.now() - t0 })), guard]); } finally { clearTimeout(timer); }
}

// ============================================================ the retry never gets stuck
test('Gemini retry that NEVER sends a byte -> "Timed out" at its own limit; diagnostics list attempt 1 (failed checks) and attempt 2 (timed out)', async () => {
  resetModes();
  const calls = fakeFetch([geminiLie(), { steps: [], preDelay: 5000 }]);
  const r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
  assert.ok(r.error && r.error.code === 'TIMEOUT', 'ended in a Timed out error: ' + (r.error && r.error.message));
  assert.ok(/^Timed out after/.test(r.error.message));
  assert.ok(r.ms >= 230 && r.ms < 700, 'ended at about the per-attempt limit (250 ms in this test): ' + r.ms);
  const h = r.error.history;
  assert.strictEqual(h.length, 2);
  assert.strictEqual(h[0].ok, false); assert.strictEqual(h[0].shapeOk, true); assert.strictEqual(h[0].truthOk, false);
  assert.strictEqual(h[1].callError, 'TIMEOUT'); assert.strictEqual(h[1].attempt, 2); assert.strictEqual(h[1].text, '');
  assert.strictEqual(calls.length, 2);
});

test('Gemini retry that sends a few bytes and then STALLS -> "Timed out" after the idle limit; partial text is in the diagnostics', async () => {
  resetModes();
  fakeFetch([geminiLie(), { steps: [gemText('{"answer":"Soft')], hang: true }]);
  const r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
  assert.ok(r.error && r.error.code === 'TIMEOUT' && /^Timed out: no data arrived/.test(r.error.message), r.error && r.error.message);
  assert.ok(r.ms < 600, 'idle limit (80 ms) fired, not the total limit: ' + r.ms);
  assert.strictEqual(r.error.history[1].callError, 'TIMEOUT');
  assert.strictEqual(r.error.history[1].text, '{"answer":"Soft');
});

test('same two cases when the browser does NOT reject fetch/read on abort: the attempt still ends at its limit (watchdog)', async () => {
  resetModes();
  fakeFetch([geminiLie(), { steps: [], preDelay: 4000, ignoreAbort: true }]);
  let r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
  assert.ok(r.error && r.error.code === 'TIMEOUT', 'no byte, abort ignored: ' + (r.error ? r.error.message : 'STUCK/none'));
  assert.ok(r.ms < 700, String(r.ms));
  resetModes();
  fakeFetch([geminiLie(), { steps: [gemText('{"answer":"So')], hang: true, ignoreAbort: true }]);
  r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
  assert.ok(r.error && r.error.code === 'TIMEOUT' && r.error.history[1].text === '{"answer":"So', 'stall, abort ignored: ' + (r.error ? r.error.message : 'none'));
  resetModes();
  fakeFetch([{ steps: [], headersDelay: 4000, ignoreAbort: true }]); // headers never arrive and fetch ignores abort
  r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
  assert.ok(r.error && r.error.code === 'TIMEOUT', 'no headers, abort ignored');
});

test('the 120 s limit is per attempt, ladder fallbacks included: a slow 400 + a hanging fallback still ends at ONE limit', async () => {
  resetModes();
  // call 1: Google thinks about it for 150 ms and then refuses the schema field; call 2 (the fallback) never answers
  const calls = fakeFetch([{ headersDelay: 150, errorStatus: 400, errorBody: { error: { status: 'INVALID_ARGUMENT', message: 'Unknown name "responseFormat"' } } }, { steps: [], preDelay: 5000 }]);
  const r = await finishes(askVerified({ ...GEM, idleMs: 1000, timeoutMs: 300 }), 2000);
  assert.ok(r.error && r.error.code === 'TIMEOUT');
  assert.ok(r.ms < 450, 'about 300 ms in total (one limit for the whole attempt), not 150 + 300: ' + r.ms);
  assert.strictEqual(calls.length, 2);
});

test('a ladder fallback request carries the abort signal: Stop during it ends the question', async () => {
  resetModes();
  const calls = fakeFetch([{ headersDelay: 20, errorStatus: 400, errorBody: { error: { message: 'Unknown name "responseFormat"' } } }, { steps: [], preDelay: 5000 }]);
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 120);
  const r = await finishes(askVerified({ ...GEM, signal: ctl.signal, idleMs: 5000, timeoutMs: 5000 }), 1500);
  assert.ok(r.error && r.error.code === 'STOPPED' && r.ms < 400, r.error ? r.error.code + ' ' + r.ms : 'none');
  assert.strictEqual(calls.length, 2);
});

test('Stop works during the Gemini RETRY (attempt 1 stays in the diagnostics), even if abort is ignored by the browser', async () => {
  for (const ignoreAbort of [false, true]) {
    resetModes();
    fakeFetch([geminiLie(), { steps: [gemText('{"answer":"par')], hang: true, ignoreAbort }]);
    const ctl = new AbortController();
    const p = askVerified({ ...GEM, signal: ctl.signal, idleMs: 5000, timeoutMs: 5000, onAttempt: (n) => { if (n === 2) setTimeout(() => ctl.abort(), 60); } });
    const r = await finishes(p, 1500);
    assert.ok(r.error && r.error.code === 'STOPPED' && r.error.message === 'Stopped.', 'ignoreAbort=' + ignoreAbort + ': ' + (r.error ? r.error.message : 'none'));
    assert.deepStrictEqual(r.error.history.map((h) => h.attempt), [1, 2]);
    assert.strictEqual(r.error.history[1].callError, 'STOPPED');
  }
});

test('a provider error on the retry (429, 503) is a final state too, with the diagnostics of both attempts', async () => {
  for (const [status, code] of [[429, 'RATE_LIMIT'], [503, 'OVERLOADED']]) {
    resetModes();
    fakeFetch([geminiLie(), { errorStatus: status, errorBody: { error: { status: 'X', message: 'slow down' } } }]);
    const r = await finishes(askVerified({ ...GEM, ...LIM }), 1500);
    assert.ok(r.error && r.error.code === code);
    assert.ok(r.error.history.length >= 1 && r.error.history[0].attempt === 1 && r.error.usage.input > 0);
  }
});

// ============================================================ Gemini selected -> Claude is never called
const claudeCalls = (calls) => calls.filter((c) => /anthropic/.test(c.url));
test('Gemini selected and Gemini failing (429, 503, 401, bad schema, timeout, stall): Claude is NEVER called', async () => {
  const failures = [
    { errorStatus: 429, errorBody: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } } },
    { errorStatus: 503, errorBody: { error: { status: 'UNAVAILABLE', message: 'later' } } },
    { errorStatus: 401, errorBody: { error: { message: 'bad key' } } },
    { errorStatus: 400, errorBody: { error: { message: 'Unknown name "responseFormat"' } } }, // then the ladder, then the last mode fails the same way
    { steps: [], preDelay: 5000 },
    { steps: [gemText('{"answer":"x')], hang: true },
    { steps: [chunk({ error: { code: 503, status: 'UNAVAILABLE', message: 'mid-stream' } })] },
  ];
  for (const f of failures) {
    resetModes();
    const calls = fakeFetch([f]);
    const r = await finishes(askVerified({ ...GEM, idleMs: 60, timeoutMs: 150 }), 2000);
    assert.ok(r.error, 'ended in an error for ' + JSON.stringify(f).slice(0, 60));
    assert.strictEqual(claudeCalls(calls).length, 0, 'Claude was called!');
    assert.ok(calls.length >= 1 && calls.every((c) => c.url.includes('generativelanguage.googleapis.com')), 'only Gemini URLs: ' + calls.map((c) => c.url).join(','));
    assert.ok(r.error.modelLabel === 'Gemini Flash', 'the error names the model that was called: ' + r.error.modelLabel);
  }
});

test('Gemini selected but the Gemini key is missing: an error, and NO request at all (not even to Claude)', async () => {
  resetModes();
  const calls = fakeFetch([geminiGood()]);
  for (const key of ['', '   ', undefined]) {
    await assert.rejects(() => askVerified({ ...GEM, key }), (e) => e.code === 'NO_KEY' && /Gemini/.test(e.message));
  }
  assert.strictEqual(calls.length, 0);
});

test('a retry after a failed first Gemini reply stays on Gemini (both attempts go to the Gemini URL); the result says Gemini', async () => {
  resetModes();
  const calls = fakeFetch([geminiLie(), geminiGood()]);
  const r = await askVerified({ ...GEM, ...LIM });
  assert.ok(r.ok && r.attempts === 2 && r.modelLabel === 'Gemini Flash' && r.modelId === 'gemini-flash');
  assert.deepStrictEqual(r.history.map((h) => h.modelLabel), ['Gemini Flash', 'Gemini Flash']);
  assert.strictEqual(claudeCalls(calls).length, 0);
});

test('model ids are strict: an unknown id is an error, never silently Claude Haiku', async () => {
  assert.throws(() => modelById('gemini-flsh'), /unknown model/i);
  assert.throws(() => modelById(undefined), /unknown model/i);
  assert.deepStrictEqual(MODELS.map((m) => modelById(m.id).id), MODELS.map((m) => m.id));
  const calls = fakeFetch([geminiGood()]);
  await assert.rejects(() => ask({ modelId: 'nope', key: 'k', transcriptLines: 'x', question: 'q' }), /unknown model/i);
  await assert.rejects(() => askVerified({ ...GEM, modelId: undefined }), /unknown model/i);
  assert.strictEqual(calls.length, 0, 'no request is sent for an unknown model');
});
