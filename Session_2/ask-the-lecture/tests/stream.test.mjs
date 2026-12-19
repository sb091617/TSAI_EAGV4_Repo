// Run with: node --test tests/stream.test.mjs   (Node 20.6+)
import test from 'node:test';
import assert from 'node:assert';
import { readSSE, partialAnswer, newAcc, readClaudeStream, readGeminiStream, handleClaudeEvent, applyClaudeMessage, StreamError } from '../shared/stream.js';

const enc = new TextEncoder();
// A ReadableStream of bytes, cut into chunks of `size` BYTES (so characters can be split in the middle).
export function bodyOf(text, size = 1e9) {
  const bytes = enc.encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.slice(i, i + size));
  return new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
}
async function collect(body, onBytes) { const out = []; for await (const ev of readSSE(body, onBytes)) out.push(ev); return out; }
const sse = (event, obj) => `event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`;

// ============================================================ SSE parsing
test('SSE: events split at EVERY byte boundary give the same result (mid-line, mid-UTF-8: emoji and Hindi)', async () => {
  const text = sse('message', { t: 'hello 😀 नमस्ते café' }) + sse('message', { t: 'second' });
  const whole = await collect(bodyOf(text));
  assert.strictEqual(whole.length, 2);
  assert.strictEqual(JSON.parse(whole[0].data).t, 'hello 😀 नमस्ते café');
  for (const size of [1, 2, 3, 4, 5, 7, 13]) assert.deepStrictEqual(await collect(bodyOf(text, size)), whole, 'chunk size ' + size);
});

test('SSE: CRLF, lone CR, and a CR/LF pair split across two chunks', async () => {
  const crlf = 'event: a\r\ndata: {"n":1}\r\n\r\nevent: b\r\ndata: {"n":2}\r\n\r\n';
  for (const size of [1, 2, 5, 1e9]) {
    const evs = await collect(bodyOf(crlf, size));
    assert.deepStrictEqual(evs.map((e) => [e.event, JSON.parse(e.data).n]), [['a', 1], ['b', 2]], 'size ' + size);
  }
  const cr = await collect(bodyOf('data: x\r\rdata: y\r\r'));
  assert.deepStrictEqual(cr.map((e) => e.data), ['x', 'y']);
});

test('SSE: several data: lines are joined with a newline; comments and blank lines are ignored; "data:" with or without a space', async () => {
  const evs = await collect(bodyOf(': keep-alive\n\nevent: m\ndata: line one\ndata:line two\n: a comment inside\ndata: line three\n\n'));
  assert.strictEqual(evs.length, 1);
  assert.strictEqual(evs[0].event, 'm');
  assert.strictEqual(evs[0].data, 'line one\nline two\nline three');
});

test('SSE: a last event with no blank line after it is still delivered', async () => {
  const evs = await collect(bodyOf('data: one\n\ndata: two'));
  assert.deepStrictEqual(evs.map((e) => e.data), ['one', 'two']);
});

test('SSE: onBytes is called for every chunk, including pings and comments', async () => {
  let n = 0, total = 0;
  await collect(bodyOf('event: ping\ndata: {"type":"ping"}\n\n: hi\n\n', 4), (c) => { n++; total += c.length; });
  assert.ok(n > 3);
  assert.strictEqual(total, enc.encode('event: ping\ndata: {"type":"ping"}\n\n: hi\n\n').length);
});

// ============================================================ partial "answer"
test('partialAnswer: escapes \\" \\\\ \\n \\uXXXX, and a surrogate pair, are decoded once complete', () => {
  const answer = 'He said "hi"\\ and left\nnew line é 😀 end';
  const json = '{"answer":"' + 'He said \\"hi\\"\\\\ and left\\nnew line \\u00e9 \\ud83d\\ude00 end' + '","found_in_video":true}';
  assert.strictEqual(partialAnswer(json).text, answer);
  assert.strictEqual(partialAnswer(json).complete, true);
});

test('partialAnswer: every prefix works; an unfinished escape is held back, never shown half-decoded; text only grows', () => {
  const json = '{"answer":"a\\"b\\\\c\\nd \\u00e9 \\ud83d\\ude00 \\u0928\\u092e z","confidence":"high"}';
  const final = JSON.parse(json).answer;
  let prev = '';
  for (let i = 0; i <= json.length; i++) {
    const { text } = partialAnswer(json.slice(0, i));
    assert.ok(text.startsWith(prev), `prefix ${i}: ${JSON.stringify(prev)} -> ${JSON.stringify(text)}`);
    assert.ok(final.startsWith(text), `prefix ${i} shows text that is not in the final answer: ${JSON.stringify(text)}`);
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(text), 'never a lone first-half surrogate (half an emoji): ' + JSON.stringify(text));
    prev = text;
  }
  assert.strictEqual(prev, final);
});

test('partialAnswer: specific cut points', () => {
  const p = (s) => partialAnswer(s).text;
  assert.strictEqual(p('{"answer":"a\\'), 'a');                       // cut right after a backslash
  assert.strictEqual(p('{"answer":"a\\u00'), 'a');                    // cut inside \uXXXX
  assert.strictEqual(p('{"answer":"a\\u00e9'), 'aé');
  assert.strictEqual(p('{"answer":"a\\ud83d'), 'a');                  // first half of a pair: wait
  assert.strictEqual(p('{"answer":"a\\ud83d\\ude'), 'a');
  assert.strictEqual(p('{"answer":"a\\ud83d\\ude00'), 'a😀');
  assert.strictEqual(p('{"answer":"a\\"'), 'a"');
  assert.strictEqual(p('{"answer":"a\\\\'), 'a\\');
  assert.strictEqual(p('{ "answer" : "spaced'), 'spaced');
  assert.strictEqual(p('```json\n{"answer":"fenced'), 'fenced');
  assert.deepStrictEqual(partialAnswer('{"answ'), { text: '', complete: false });
  assert.deepStrictEqual(partialAnswer(''), { text: '', complete: false });
  assert.doesNotThrow(() => partialAnswer('{"answer":"bad \\q \\uZZZZ \\'));
});

// ============================================================ Claude
const claudeEvents = () =>
  sse('message_start', { type: 'message_start', message: { id: 'm', usage: { input_tokens: 25, cache_creation_input_tokens: 400, cache_read_input_tokens: 3000, output_tokens: 1 } } }) +
  sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }) +
  sse('ping', { type: 'ping' }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me think about gradient descent...' } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIGNATURE' } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
  sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '{"answer":"Hello ' } }) +
  sse('message_delta', { type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: 10 } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'नमस्ते 😀","found_in_video":false}' } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 1 }) +
  sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }) +
  sse('message_stop', { type: 'message_stop' });

test('Claude stream: text only from text_delta; thinking, signature and ping ignored; usage, cache counts and stop_reason', async () => {
  for (const size of [1, 3, 11, 1e9]) {
    const acc = newAcc(); const seen = [];
    await readClaudeStream(bodyOf(claudeEvents(), size), acc, { onText: (d) => seen.push(d) });
    assert.strictEqual(acc.text, '{"answer":"Hello नमस्ते 😀","found_in_video":false}', 'size ' + size);
    assert.ok(!acc.text.includes('think') && !acc.text.includes('SIGNATURE'));
    assert.strictEqual(seen.join(''), acc.text, 'onText got every piece');
    assert.strictEqual(acc.stopReason, 'end_turn');
    assert.deepStrictEqual(acc.usage, { input: 25 + 400 + 3000, output: 42, thinking: 0, cached: 3000, cacheWritten: 400 }, 'output is the LAST running total (42), not 1 + 10 + 42');
    assert.ok(acc.ended);
  }
});

test('Claude stream: message_delta cache counts, when present, replace the ones from message_start', () => {
  const acc = newAcc();
  handleClaudeEvent(acc, { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 500, output_tokens: 1 } } });
  handleClaudeEvent(acc, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } });
  assert.deepStrictEqual(acc.usage, { input: 510, output: 7, thinking: 0, cached: 500, cacheWritten: 0 });
  handleClaudeEvent(acc, { type: 'message_delta', delta: {}, usage: { output_tokens: 9 } }); // a later delta without cache fields keeps them
  assert.deepStrictEqual([acc.usage.output, acc.usage.cached], [9, 500]);
});

test('Claude stream: an "error" event is a failed call; the text and usage so far are kept for the diagnostics', async () => {
  const text = sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 99, output_tokens: 1 } } }) +
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"answer":"par' } }) +
    sse('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
  const acc = newAcc();
  await assert.rejects(() => readClaudeStream(bodyOf(text, 6), acc), (e) => e instanceof StreamError && e.type === 'overloaded_error' && e.provider === 'anthropic');
  assert.strictEqual(acc.text, '{"answer":"par');
  assert.strictEqual(acc.usage.input, 99);
});

test('Claude: a full non-streamed message goes through the SAME handlers and gives the same result', async () => {
  const a = newAcc(); await readClaudeStream(bodyOf(claudeEvents()), a);
  const b = newAcc();
  applyClaudeMessage(b, { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: a.text }], usage: { input_tokens: 25, cache_creation_input_tokens: 400, cache_read_input_tokens: 3000, output_tokens: 42 } });
  assert.deepStrictEqual([b.text, b.stopReason, b.usage], [a.text, a.stopReason, a.usage]);
});

// ============================================================ Gemini
const gchunk = (obj) => `data: ${JSON.stringify(obj)}\r\n\r\n`;
test('Gemini stream: thought parts skipped; usage and finishReason from the last chunk that has them; thoughts count as output', async () => {
  const body =
    gchunk({ candidates: [{ content: { parts: [{ text: 'Thinking about it…', thought: true }] } }], usageMetadata: { promptTokenCount: 3416, thoughtsTokenCount: 5 } }) +
    gchunk({ candidates: [{ content: { parts: [{ text: '{"answer":"Hi नमस्ते ' }] } }] }) +
    gchunk({ candidates: [{ content: { parts: [{ text: 'secret thought', thought: true }, { text: '😀"}' }] } }] }) +
    gchunk({ candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3416, candidatesTokenCount: 132, thoughtsTokenCount: 870, cachedContentTokenCount: 100, totalTokenCount: 4518 } }) +
    gchunk({ candidates: [{ content: { parts: [] } }] }); // a trailing chunk with nothing new: must not wipe usage or finishReason
  for (const size of [1, 4, 1e9]) {
    const acc = newAcc(); const seen = [];
    await readGeminiStream(bodyOf(body, size), acc, { onText: (d) => seen.push(d) });
    assert.strictEqual(acc.text, '{"answer":"Hi नमस्ते 😀"}', 'size ' + size);
    assert.ok(!acc.text.includes('thought') && !acc.text.includes('Thinking'));
    assert.strictEqual(acc.finishReason, 'STOP');
    assert.deepStrictEqual(acc.usage, { input: 3416, output: 132 + 870, thinking: 870, cached: 100, cacheWritten: 0 });
    assert.strictEqual(seen.join(''), acc.text);
  }
});

test('Gemini stream: MAX_TOKENS is kept as the finishReason (the caller treats it as "cut off"); promptFeedback block is noted', async () => {
  const acc = newAcc();
  await readGeminiStream(bodyOf(gchunk({ candidates: [{ content: { parts: [{ text: '{"ans' }] }, finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4000 } })), acc);
  assert.strictEqual(acc.finishReason, 'MAX_TOKENS');
  const blocked = newAcc();
  await readGeminiStream(bodyOf(gchunk({ promptFeedback: { blockReason: 'SAFETY' } })), blocked);
  assert.ok(blocked.blocked && blocked.text === '');
});

test('Gemini stream: an error object inside the stream is a failed call, text so far kept', async () => {
  const acc = newAcc();
  await assert.rejects(
    () => readGeminiStream(bodyOf(gchunk({ candidates: [{ content: { parts: [{ text: 'part' }] } }] }) + gchunk({ error: { code: 503, status: 'UNAVAILABLE', message: 'try later' } })), acc),
    (e) => e instanceof StreamError && e.status === 503 && e.type === 'UNAVAILABLE');
  assert.strictEqual(acc.text, 'part');
});

test('Gemini stream: [DONE] and non-JSON data lines are ignored', async () => {
  const acc = newAcc();
  await readGeminiStream(bodyOf('data: not json\n\n' + gchunk({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) + 'data: [DONE]\n\n'), acc);
  assert.strictEqual(acc.text, 'ok');
});
