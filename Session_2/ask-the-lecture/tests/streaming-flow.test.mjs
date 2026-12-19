// Run with: node --test tests/streaming-flow.test.mjs   (Node 20.6+)
// The whole path - api.js -> stream.js -> pipeline.js -> validate.js - with fake streaming responses. No network.
import test from 'node:test';
import assert from 'node:assert';
import { askVerified } from '../shared/pipeline.js';
import { resetModes, GEMINI_MODES } from '../shared/api.js';
import { QUOTE_RULES } from '../shared/prompts.js';

const enc = new TextEncoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = [
  { start: 0, text: 'Welcome to this lecture on neural networks.' },
  { start: 10, text: 'Today we will look at how attention works,' },
  { start: 14, text: 'and why it changed everything in language models.' },
  { start: 754, text: 'The softmax turns scores into probabilities.' },
  { start: 760, text: 'Then we multiply by the values.' },
  { start: 3000, text: 'Thanks for watching, see you next time!' },
];
const good = () => JSON.stringify({ answer: 'Softmax turns "scores" into probabilities. नमस्ते 😀', found_in_video: true, confidence: 'high', citations: [{ start_seconds: 754, quote: 'The softmax turns scores into probabilities.' }] });
const lie = () => JSON.stringify({ answer: 'A wrong answer.', found_in_video: true, confidence: 'high', citations: [{ start_seconds: 100, quote: 'The softmax turns scores into probabilities.' }] });
const base = { modelId: 'claude-haiku-5-5', key: 'sk-ant-SECRET-KEY-123', lines, question: 'What is softmax?' };

// ---- fake SSE helpers ----
const sse = (event, obj) => `event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`;
const pieces = (text, n) => { const out = []; const size = Math.ceil(text.length / n); for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size)); return out; };
// Claude: message_start (with usage), thinking, then the text in n pieces, message_delta, message_stop. Numbers in `gaps` are waits (ms) before each text piece.
function claude(text, { n = 4, think = true, usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, out = 30, stop = 'end_turn', wait = 0 } = {}) {
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { ...usage, output_tokens: 1 } } })];
  if (think) steps.push(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } }), sse('ping', { type: 'ping' }));
  if (wait) steps.push(wait);
  steps.push(sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }));
  for (const p of pieces(text, n)) steps.push(sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: p } }));
  steps.push(sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: out } }), sse('message_stop', { type: 'message_stop' }));
  return { steps };
}
const gem = (text, { n = 3, usage = { promptTokenCount: 500, candidatesTokenCount: 40, thoughtsTokenCount: 60 }, finish = 'STOP' } = {}) => {
  const chunk = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
  const steps = [chunk({ candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }] } }] })];
  for (const p of pieces(text, n)) steps.push(chunk({ candidates: [{ content: { parts: [{ text: p }] } }] }));
  steps.push(chunk({ candidates: [{ content: { parts: [{ text: '' }] }, finishReason: finish }], usageMetadata: usage }));
  return { steps };
};
const httpError = (status, error) => ({ errorStatus: status, errorBody: { error } });

// A fake fetch that honours the abort signal. plans[i] is used for call i (the last one repeats).
function fakeFetch(plans) {
  const calls = [];
  globalThis.fetch = async (url, opt) => {
    const plan = plans[Math.min(calls.length, plans.length - 1)];
    calls.push({ url, headers: opt.headers, body: JSON.parse(opt.body) });
    const aborted = () => new DOMException('aborted', 'AbortError');
    if (opt.signal.aborted) throw aborted();
    if (plan.errorStatus) return { ok: false, status: plan.errorStatus, json: async () => plan.errorBody };
    if (plan.preDelay) { // silence before the first byte
      await new Promise((res, rej) => { const t = setTimeout(res, plan.preDelay); opt.signal.addEventListener('abort', () => { clearTimeout(t); rej(aborted()); }, { once: true }); });
    }
    const body = new ReadableStream({
      start(c) {
        let dead = false;
        opt.signal.addEventListener('abort', () => { dead = true; try { c.error(aborted()); } catch (e) { /* closed */ } }, { once: true });
        (async () => {
          for (const step of plan.steps) {
            if (dead) return;
            if (typeof step === 'number') await sleep(step); else { try { c.enqueue(enc.encode(step)); } catch (e) { return; } await sleep(0); }
          }
          if (plan.hang) { while (!dead) await sleep(10); return; }
          if (!dead) { try { c.close(); } catch (e) { /* cancelled by the client */ } }
        })();
      },
    });
    return { ok: true, status: 200, body };
  };
  return calls;
}
const beforeEach = () => resetModes();

// ============================================================ the happy path
test('Claude: streams, shows only text_delta, verifies on the full text, usage and timing are right', async () => {
  beforeEach();
  const calls = fakeFetch([claude(good(), { n: 6, usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 }, out: 77, wait: 60 })]);
  const seen = [];
  const r = await askVerified({ ...base, onAnswer: (a) => seen.push(a) });
  assert.ok(r.ok && r.attempts === 1 && r.schemaMode === 'on');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].body.stream, true, 'Claude is asked to stream');
  assert.ok(calls[0].body.messages[0].content[0].cache_control, 'cache_control stays on the transcript block');
  assert.ok(!('temperature' in calls[0].body) && !('thinking' in calls[0].body));
  assert.ok(!JSON.stringify(calls[0].headers + '').includes('undefined'));
  assert.deepStrictEqual(r.usage, { input: 3020, output: 77, thinking: 0, cached: 3000, cacheWritten: 0 }, 'output = the last running total');
  // the answer text only ever grows, ends complete, and the thinking delta never showed
  assert.ok(seen.length >= 3, 'the answer arrived in several pieces');
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].text.startsWith(seen[i - 1].text));
  assert.strictEqual(seen[seen.length - 1].text, JSON.parse(good()).answer);
  assert.ok(!seen.some((a) => a.raw.includes('hmm')));
  // time to first VISIBLE answer character: after the 60 ms of thinking + ping, not at the first byte
  assert.ok(r.firstAnswerSeconds >= 0.05, 'first answer ' + r.firstAnswerSeconds);
  assert.ok(r.seconds >= r.firstAnswerSeconds);
});

test('the checks run only on the FULL text: JSON.parse never sees partial reply text', async () => {
  beforeEach();
  fakeFetch([claude(good(), { n: 25 })]);
  const realParse = JSON.parse; const replyParses = [];
  JSON.parse = function (s, ...rest) { if (typeof s === 'string' && s.trimStart().startsWith('{"answer"')) replyParses.push(s); return realParse.call(this, s, ...rest); };
  try { var r = await askVerified(base); } finally { JSON.parse = realParse; }
  assert.ok(r.ok);
  assert.deepStrictEqual(replyParses, [good()], 'parsed exactly once, with the complete text');
});

test('Gemini: streamGenerateContent?alt=sse, key only in the header, thought parts skipped, thoughts counted as output, answer first in the schema', async () => {
  beforeEach();
  const calls = fakeFetch([gem(good())]);
  const seen = [];
  const r = await askVerified({ ...base, modelId: 'gemini-flash', key: 'AIza-SECRET-GEMINI-KEY', onAnswer: (a) => seen.push(a) });
  assert.ok(r.ok && r.schemaMode === 'on');
  assert.ok(calls[0].url.endsWith(':streamGenerateContent?alt=sse'), calls[0].url);
  assert.ok(!calls[0].url.includes('AIza-SECRET'), 'key is never in the URL');
  assert.strictEqual(calls[0].headers['x-goog-api-key'], 'AIza-SECRET-GEMINI-KEY');
  const schema = calls[0].body.generationConfig.responseFormat.text.schema;
  assert.strictEqual(schema.propertyOrdering[0], 'answer');
  assert.deepStrictEqual(schema.properties.citations.items.propertyOrdering, ['start_seconds', 'quote']);
  assert.deepStrictEqual(r.usage, { input: 500, output: 100, thinking: 60, cached: 0, cacheWritten: 0 });
  assert.ok(!seen.some((a) => a.raw.includes('thinking…')));
});

test('Claude\'s schema has no propertyOrdering (only the Gemini copy does)', async () => {
  beforeEach();
  const calls = fakeFetch([claude(good())]);
  await askVerified(base);
  assert.ok(!JSON.stringify(calls[0].body.output_config).includes('propertyOrdering'));
  assert.strictEqual(Object.keys(calls[0].body.output_config.format.schema.properties)[0], 'answer');
});

// ============================================================ retry
test('retry after a bad first reply: the FULL streamed text goes back as the assistant turn, with the same retry text + QUOTE_RULES', async () => {
  beforeEach();
  const calls = fakeFetch([claude(lie(), { out: 50 }), claude(good(), { out: 60 })]);
  const events = [];
  const r = await askVerified({
    ...base,
    onAttempt: (n) => events.push('attempt ' + n),
    onAnswer: (a) => events.push('answer ' + a.attempt),
    onAttemptFailed: (f) => events.push('failed: ' + f.errors[0]),
  });
  assert.ok(r.ok && r.attempts === 2);
  assert.strictEqual(calls.length, 2);
  const m = calls[1].body.messages;
  assert.deepStrictEqual(m.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.strictEqual(m[1].content[0].text, lie(), 'the complete streamed text, not a piece of it');
  assert.ok(m[2].content[0].text.includes('citations[0].quote not found in the transcript near 1:40'));
  assert.ok(m[2].content[0].text.includes(QUOTE_RULES));
  assert.deepStrictEqual(m[0], calls[0].body.messages[0], 'same first message, so the cache still hits');
  assert.strictEqual(r.history[0].sentBack, m[2].content[0].text);
  assert.strictEqual(r.usage.input, 200); assert.strictEqual(r.usage.output, 110, 'both attempts are added');
  // order: attempt 1 streams, fails, THEN attempt 2 starts and streams
  const i1 = events.indexOf('attempt 1'), f = events.findIndex((e) => e.startsWith('failed:')), i2 = events.indexOf('attempt 2');
  assert.ok(i1 < events.indexOf('answer 1') && events.lastIndexOf('answer 1') < f && f < i2 && i2 < events.indexOf('answer 2'), events.join(' | '));
  assert.ok(r.seconds >= r.firstAnswerSeconds && r.firstAnswerSeconds !== null);
});

test('both attempts fail: diagnostics for both, the rejected text is kept, no "verified"', async () => {
  beforeEach();
  fakeFetch([claude(lie()), claude(lie())]);
  const r = await askVerified(base);
  assert.ok(!r.ok && r.attempts === 2 && r.history.length === 2);
  assert.strictEqual(r.rejected.answer, 'A wrong answer.');
  assert.ok(r.history.every((h) => h.text === lie() && h.issues.length === 1));
});

test('a stream cut off by max_tokens is a shape error and goes to the retry (Claude and Gemini)', async () => {
  beforeEach();
  fakeFetch([claude('{"answer":"unfinis', { stop: 'max_tokens', out: 4000 }), claude(good())]);
  let r = await askVerified(base);
  assert.ok(r.ok && r.attempts === 2 && r.history[0].shapeErrors[0].includes('cut off'));
  beforeEach();
  fakeFetch([gem('{"answer":"unfinis', { finish: 'MAX_TOKENS' }), gem(good())]);
  r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.attempts === 2 && r.history[0].shapeErrors[0].includes('cut off'));
});

test('refusal inside a stream: friendly error, no retry', async () => {
  beforeEach();
  const calls = fakeFetch([claude('', { stop: 'refusal', think: false })]);
  await assert.rejects(() => askVerified(base), (e) => e.code === 'REFUSED');
  assert.strictEqual(calls.length, 1);
});

// ============================================================ errors inside a stream
test('Claude "error" event mid-stream: friendly OVERLOADED error, partial text and tokens kept in the diagnostics', async () => {
  beforeEach();
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 321, output_tokens: 1 } } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"answer":"par' } }),
    sse('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })];
  const calls = fakeFetch([{ steps }]);
  await assert.rejects(() => askVerified(base), (e) => {
    assert.strictEqual(e.code, 'OVERLOADED'); assert.ok(/busy/.test(e.message));
    assert.strictEqual(e.history.length, 1); assert.strictEqual(e.history[0].text, '{"answer":"par');
    assert.strictEqual(e.usage.input, 321);
    return true;
  });
  assert.strictEqual(calls.length, 1, 'no retry for a failed call');
});

test('HTTP errors before the stream still give the friendly messages (bad key, 429, credits)', async () => {
  for (const [status, code] of [[401, 'BAD_KEY'], [429, 'RATE_LIMIT'], [402, 'NO_CREDITS']]) {
    beforeEach();
    const calls = fakeFetch([httpError(status, { type: status === 402 ? 'billing_error' : 'x', message: 'schema key' })]);
    await assert.rejects(() => askVerified(base), (e) => e.code === code);
    assert.strictEqual(calls.length, 1, 'no fallback for ' + status);
  }
});

// ============================================================ timeouts and Stop
test('idle timeout starts only AFTER the first byte: a long silence before the first byte is fine', async () => {
  beforeEach();
  fakeFetch([{ ...claude(good()), preDelay: 200 }]);
  const r = await askVerified({ ...base, idleMs: 60, timeoutMs: 3000 });
  assert.ok(r.ok, 'silent for 200 ms before the first byte with idleMs=60 still succeeds');
});

test('idle timeout: no bytes for idleMs after the first byte -> "Timed out", partial text kept, no retry', async () => {
  beforeEach();
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"answer":"half' } })];
  const calls = fakeFetch([{ steps, hang: true }]);
  await assert.rejects(() => askVerified({ ...base, idleMs: 80, timeoutMs: 5000 }), (e) => {
    assert.strictEqual(e.code, 'TIMEOUT'); assert.ok(/^Timed out: no data arrived/.test(e.message), e.message);
    assert.strictEqual(e.history[0].callError, 'TIMEOUT'); assert.strictEqual(e.history[0].text, '{"answer":"half');
    assert.strictEqual(e.usage.input, 50, 'tokens used before the timeout still count');
    return true;
  });
  assert.strictEqual(calls.length, 1);
});

test('any bytes reset the idle timer: pings and thinking keep a slow reply alive', async () => {
  beforeEach();
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } })];
  for (let i = 0; i < 8; i++) steps.push(40, sse('ping', { type: 'ping' }), sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '.' } }));
  const ok = claude(good(), { think: false }).steps.slice(1);
  const seen = [];
  fakeFetch([{ steps: [...steps, ...ok] }]);
  const r = await askVerified({ ...base, idleMs: 100, timeoutMs: 5000, onAnswer: (a) => seen.push(a) });
  assert.ok(r.ok, '8 x 40 ms of pings and thinking = 320 ms > idleMs 100, but never silent');
  assert.ok(r.firstAnswerSeconds >= 0.3, 'and the first VISIBLE answer character came only after the thinking: ' + r.firstAnswerSeconds);
});

test('total timeout (120 s in the app): a reply that keeps trickling in still stops at the limit, with its own message', async () => {
  beforeEach();
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 9, output_tokens: 1 } } })];
  for (let i = 0; i < 40; i++) steps.push(20, sse('ping', { type: 'ping' }));
  fakeFetch([{ steps }]);
  await assert.rejects(() => askVerified({ ...base, idleMs: 100, timeoutMs: 150 }), (e) => e.code === 'TIMEOUT' && /^Timed out after/.test(e.message) && e.usage.input === 9);
});

test('the total limit applies to EACH call separately (a retry gets a fresh clock)', async () => {
  beforeEach();
  fakeFetch([claude(lie(), { wait: 120 }), claude(good(), { wait: 120 })]);
  const r = await askVerified({ ...base, timeoutMs: 200, idleMs: 1000 });
  assert.ok(r.ok && r.attempts === 2, 'two calls of about 120 ms each, 240 ms in total, limit 200 ms per call');
  assert.ok(r.seconds >= 0.24, 'the Total seconds cover both attempts: ' + r.seconds);
});

test('Stop: "Stopped.", no retry, no verified result; tokens used so far are kept; partial text goes to the diagnostics', async () => {
  beforeEach();
  const steps = [sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 700, output_tokens: 1 } } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"answer":"Soft' } })];
  const calls = fakeFetch([{ steps, hang: true }]);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 60);
  await assert.rejects(() => askVerified({ ...base, signal: ctl.signal, idleMs: 5000, timeoutMs: 5000 }), (e) => {
    assert.strictEqual(e.code, 'STOPPED'); assert.strictEqual(e.message, 'Stopped.');
    assert.strictEqual(e.history[0].callError, 'STOPPED'); assert.strictEqual(e.history[0].text, '{"answer":"Soft');
    assert.strictEqual(e.usage.input, 700);
    assert.ok(e.seconds >= 0.05);
    return true;
  });
  assert.strictEqual(calls.length, 1, 'Stop never triggers a retry');
});

test('Stop before anything arrives, and Stop during the retry (attempt 1 stays in the diagnostics)', async () => {
  beforeEach();
  fakeFetch([{ ...claude(good()), preDelay: 500 }]);
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 40);
  await assert.rejects(() => askVerified({ ...base, signal: ctl.signal, idleMs: 5000, timeoutMs: 5000 }), (e) => e.code === 'STOPPED' && e.history.length === 1 && e.history[0].text === '');
  beforeEach();
  const calls = fakeFetch([claude(lie()), { steps: claude(good()).steps.slice(0, 3), hang: true }]);
  const ctl2 = new AbortController();
  await assert.rejects(() => askVerified({ ...base, signal: ctl2.signal, idleMs: 5000, timeoutMs: 5000, onAttempt: (n) => { if (n === 2) setTimeout(() => ctl2.abort(), 40); } }),
    (e) => e.code === 'STOPPED' && e.history.length === 2 && e.history[0].shapeOk === true && e.history[0].truthOk === false && e.history[1].callError === 'STOPPED' && e.attempt === 2);
  assert.strictEqual(calls.length, 2);
});

// ============================================================ Gemini schema ladder on the streaming URL
test('Gemini ladder on the streaming URL: responseFormat -> responseJsonSchema -> off; remembered; label shows what actually streamed', async () => {
  beforeEach();
  const calls = fakeFetch([httpError(400, { status: 'INVALID_ARGUMENT', message: 'Unknown name "responseFormat"' }), gem(good())]);
  let r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.schemaMode === 'on (responseJsonSchema)');
  assert.strictEqual(calls.length, 2);
  assert.ok(calls.every((c) => c.url.includes(':streamGenerateContent?alt=sse')));
  assert.ok(calls[0].body.generationConfig.responseFormat && calls[1].body.generationConfig.responseJsonSchema);
  const later = fakeFetch([gem(good())]);
  r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.strictEqual(later.length, 1, 'later questions do not repeat the failed call'); assert.ok(later[0].body.generationConfig.responseJsonSchema);
  beforeEach();
  fakeFetch([httpError(400, { message: 'Unknown name "responseFormat"' }), httpError(400, { message: 'responseJsonSchema is not supported' }), gem(good())]);
  r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.schemaMode === 'off');
  assert.strictEqual(GEMINI_MODES[2], 'off');
});

test('Gemini: if only propertyOrdering is rejected, keep the schema and drop just the ordering', async () => {
  beforeEach();
  const calls = fakeFetch([httpError(400, { message: 'Unknown name "propertyOrdering" at generation_config.response_format.schema' }), gem(good())]);
  const r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.schemaMode === 'on', 'still schema mode on');
  assert.ok(calls[0].body.generationConfig.responseFormat.text.schema.propertyOrdering);
  assert.ok(!JSON.stringify(calls[1].body).includes('propertyOrdering') && calls[1].body.generationConfig.responseFormat, 'same mode, no ordering');
});

test('Gemini: a 400 for a bad key never triggers a fallback', async () => {
  beforeEach();
  const calls = fakeFetch([httpError(400, { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key (schema).' })]);
  await assert.rejects(() => askVerified({ ...base, modelId: 'gemini-flash' }), (e) => e.code === 'BAD_KEY' || e.code === 'OTHER');
  assert.strictEqual(calls.length, 1);
});

test('Gemini: an error object INSIDE the stream is a friendly failed call', async () => {
  beforeEach();
  fakeFetch([{ steps: [`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"answer":"x' }] } }] })}\n\n`, `data: ${JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'later' } })}\n\n`] }]);
  await assert.rejects(() => askVerified({ ...base, modelId: 'gemini-flash' }), (e) => e.code === 'OVERLOADED' && e.history[0].text === '{"answer":"x');
});

test('the key never appears in errors, history or the URL', async () => {
  beforeEach();
  const calls = fakeFetch([claude(lie()), claude(lie())]);
  const r = await askVerified(base);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  beforeEach();
  fakeFetch([{ steps: [sse('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })] }]);
  await assert.rejects(() => askVerified(base), (e) => !JSON.stringify({ m: e.message, h: e.history, u: e.usage }).includes('SECRET'));
  assert.ok(calls.every((c) => !c.url.includes('SECRET')));
});
