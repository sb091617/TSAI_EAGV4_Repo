// Run with: node tests/validate.test.mjs
import assert from 'assert';
import { parseReply, validateShape, validateTruth, validateReply, normalizeText, findQuoteNear, dedupeCitations, decodeEntities } from '../shared/validate.js';
import { askVerified } from '../shared/pipeline.js';
import { buildClaudeBody, buildGeminiBody, resetModes } from '../shared/api.js';
import { videoLengthFromLines, toLines, transcriptToLines } from '../shared/prompts.js';

const lines = [
  { start: 0, text: 'Welcome to this lecture on neural networks.' },
  { start: 10, text: "Today we'll look at how attention works," },
  { start: 14, text: 'and why it changed everything in language models.' },
  { start: 100, text: '[Music]' },
  { start: 104, text: 'Tom &amp; Jerry &quot;cheese&quot; &#39;rules&#39; apply here.' },
  { start: 754, text: 'The softmax turns scores into probabilities.' },
  { start: 760, text: 'Then we multiply by the values.' },
  { start: 3000, text: 'Thanks for watching, see you next time!' },
];
const LEN = videoLengthFromLines(lines);
assert.strictEqual(LEN, 3015, 'video length = last line start + 15 s');
const good = () => ({
  answer: 'Softmax turns scores into probabilities.', found_in_video: true, confidence: 'high',
  citations: [{ start_seconds: 754, quote: 'The softmax turns scores into probabilities.' }],
});
const shape = (mut) => { const v = good(); mut(v); return validateShape(v); };
const has = (errs, text) => assert.ok(errs.some((e) => e.includes(text)), `expected "${text}" in ${JSON.stringify(errs)}`);

// ---- parse ----
assert.deepStrictEqual(parseReply(JSON.stringify(good())).errors, []);
assert.deepStrictEqual(parseReply('```json\n' + JSON.stringify(good()) + '\n```').errors, [], 'code fence tolerated');
has(parseReply('not json').errors, 'not valid JSON');
has(parseReply('').errors, 'empty');

// ---- shape ----
assert.deepStrictEqual(validateShape(good()), []);
assert.deepStrictEqual(shape((v) => { v.citations = []; v.found_in_video = false; }), []);
has(validateShape([]), 'JSON object');
has(validateShape(null), 'JSON object');
has(shape((v) => { delete v.answer; }), 'answer is missing');
has(shape((v) => { v.answer = 5; }), 'answer must be a string');
has(shape((v) => { v.answer = '   '; }), 'answer is empty');
assert.deepStrictEqual(shape((v) => { v.answer = 'x'.repeat(1200); }), [], '1200 characters allowed');
has(shape((v) => { v.answer = 'x'.repeat(1201); }), 'answer is too long (1201 characters, the maximum is 1200)');
has(shape((v) => { v.found_in_video = 'yes'; }), 'found_in_video must be true or false');
has(shape((v) => { delete v.found_in_video; }), 'found_in_video is missing');
has(shape((v) => { v.confidence = 'certain'; }), 'confidence must be "high", "medium" or "low"');
has(shape((v) => { v.confidence = 'HIGH'; }), 'confidence must be');
has(shape((v) => { delete v.confidence; }), 'confidence is missing');
has(shape((v) => { v.extra = 1; }), 'unexpected field "extra"');
has(shape((v) => { v.citations = 'none'; }), 'citations must be an array');
has(shape((v) => { delete v.citations; }), 'citations is missing');
has(shape((v) => { v.citations = Array.from({ length: 6 }, (_, i) => ({ start_seconds: i, quote: 'a quote of enough length ' + i })); }), 'citations has 6 items, the maximum is 5');
assert.deepStrictEqual(shape((v) => { v.citations = Array.from({ length: 5 }, (_, i) => ({ start_seconds: i, quote: 'a quote of enough length ' + i })); }), [], '5 citations allowed');
has(shape((v) => { v.citations = ['x']; }), 'citations[0] must be an object');
has(shape((v) => { v.citations[0].start_seconds = '754'; }), 'citations[0].start_seconds must be a number');
has(shape((v) => { v.citations[0].start_seconds = '12:34'; }), 'citations[0].start_seconds must be a number');
has(shape((v) => { v.citations[0].start_seconds = -1; }), 'must be 0 or more');
has(shape((v) => { v.citations[0].start_seconds = NaN; }), 'start_seconds must be a number');
has(shape((v) => { delete v.citations[0].quote; }), 'citations[0].quote is missing');
has(shape((v) => { v.citations[0].quote = 'too short'; }), 'citations[0].quote is too short (9 characters');
assert.deepStrictEqual(shape((v) => { v.citations[0].quote = 'a'.repeat(15); }), [], '15 characters allowed');
has(shape((v) => { v.citations[0].quote = 'a'.repeat(201); }), 'citations[0].quote is too long (201 characters');
has(shape((v) => { v.citations[0].note = 'hi'; }), 'citations[0] has an unexpected field "note"');

// ---- normalising (decode entities, lowercase, drop [..] tags, letters/digits/spaces, collapse) ----
assert.strictEqual(normalizeText("Don't PANIC,  now!"), 'don t panic now');
assert.strictEqual(normalizeText('[12:34] The softmax'), 'the softmax', '[mm:ss] prefix removed');
assert.strictEqual(normalizeText('[1:02:05] and later'), 'and later', '[h:mm:ss] prefix removed');
assert.strictEqual(normalizeText('hello [Music] world [Applause]'), 'hello world');
assert.strictEqual(decodeEntities('Tom &amp; Jerry &#39;x&#39; &quot;y&quot; &#x41; &unknown;'), `Tom & Jerry 'x' "y" A &unknown;`);
assert.strictEqual(normalizeText('Tom &amp; Jerry'), 'tom jerry', 'entity decoded first, then punctuation dropped');
assert.strictEqual(normalizeText('café Привет नमस्ते 42'), 'café привет नमस्ते 42', 'any language, digits kept');

// ---- findQuoteNear ----
const near = (q, t, w = 30) => findQuoteNear(q, t, lines, w);
assert.ok(near('The softmax turns scores into probabilities.', 754));
assert.ok(near('the SOFTMAX turns scores, into probabilities', 754), 'case and punctuation ignored');
assert.ok(near('[12:34] The softmax turns scores into probabilities.', 754), 'quote with a [12:34] prefix still matches');
assert.ok(near('Tom & Jerry "cheese" \'rules\' apply here', 104), 'HTML entities in the transcript are decoded');
assert.ok(near('Tom and Jerry cheese rules apply here', 104) === false, 'but a different word is not a match');
assert.ok(near('Tom [Music] & Jerry cheese rules apply', 104), 'a [Music] tag inside the quote is ignored');
assert.ok(near('how attention works, and why it changed everything', 10), 'quote may span two caption lines');
assert.ok(near('The softmax turns scores into probabilites.', 754), 'small typo tolerated (~10%)');
assert.ok(!near('The softmax turns scorez into probabilitez, yes', 754), 'too many typos is not a match');
assert.ok(near('The softmax turns scores into probabilities.', 780), 'start line within 30 s of the stated time');
assert.ok(!near('The softmax turns scores into probabilities.', 800), 'start line more than 30 s away fails');
assert.ok(near('The softmax turns scores into probabilities.', 800, 60), 'a wider window finds it');
assert.ok(!near('', 754) && !near('   ', 754));
// a [Music] line in the transcript does not break matching around it
assert.ok(findQuoteNear('Tom & Jerry cheese rules apply here', 100, lines));

// ---- 12.34 vs 754 ----
{
  const v = good(); v.citations[0].start_seconds = 12.34; // the model wrote [12:34] as 12.34
  assert.deepStrictEqual(validateShape(v), [], 'shape: 12.34 is a number');
  has(validateTruth(v, lines, LEN), 'citations[0].quote not found in the transcript near 0:12');
  v.citations[0].start_seconds = 754;
  assert.deepStrictEqual(validateTruth(v, lines, LEN), [], '754 is right');
}

// ---- truth ----
assert.deepStrictEqual(validateTruth(good(), lines, LEN), []);
{ const v = good(); v.citations[0].start_seconds = 100; has(validateTruth(v, lines, LEN), 'citations[0].quote not found in the transcript near 1:40'); }
{ const v = good(); v.citations[0].quote = 'Gradient descent minimizes the loss function'; has(validateTruth(v, lines, LEN), 'citations[0].quote not found in the transcript near 12:34'); }
{
  const v = good(); v.citations.push({ start_seconds: 3000, quote: 'Thanks for watching, see you next time!' }); v.citations[0].start_seconds = 5;
  const e = validateTruth(v, lines, LEN); assert.strictEqual(e.length, 1); has(e, 'citations[0].quote not found');
}
{ const v = good(); v.citations[0].start_seconds = 9999; has(validateTruth(v, lines, LEN), 'is after the end of the video (50:15)'); }
{ const v = good(); v.citations = []; has(validateTruth(v, lines, LEN), 'found_in_video is true, but there are no citations'); v.found_in_video = false; assert.deepStrictEqual(validateTruth(v, lines, LEN), []); }
{ // found_in_video:false WITH citations is allowed, but each citation is still truth-checked
  const v = good(); v.found_in_video = false;
  assert.deepStrictEqual(validateShape(v), []);
  assert.deepStrictEqual(validateTruth(v, lines, LEN), []);
  v.citations[0].quote = 'invented text that is not there';
  has(validateTruth(v, lines, LEN), 'citations[0].quote not found');
}

// ---- duplicate citations are dropped silently, before the count check ----
{
  const c = good().citations[0];
  const v = good(); v.citations = [c, { ...c }, { ...c, quote: c.quote.toUpperCase() }]; // same time, same quote (case aside)
  assert.strictEqual(dedupeCitations(v).citations.length, 1);
  const r = validateReply(JSON.stringify(v), lines, LEN);
  assert.ok(r.ok && r.value.citations.length === 1, 'duplicates removed, no error');
  // 7 items where 3 are duplicates -> 5 distinct -> allowed; 6 distinct -> error
  const mk = (i) => ({ start_seconds: 754, quote: 'The softmax turns scores into probabilities.' + ' '.repeat(0) + (i ? ' ' + 'x'.repeat(i) : '') });
  const five = good(); five.citations = [0, 1, 2, 3, 4].map(mk).concat([mk(0), mk(1)]);
  assert.strictEqual(validateReply(JSON.stringify(five), lines, LEN).shapeErrors.length, 0, '7 items with duplicates -> 5 distinct passes the count');
  const six = good(); six.citations = [0, 1, 2, 3, 4, 5].map(mk);
  has(validateReply(JSON.stringify(six), lines, LEN).shapeErrors, 'citations has 6 items');
}

// ---- both layers ----
{
  assert.ok(validateReply(JSON.stringify(good()), lines, LEN).ok);
  const bad = good(); bad.confidence = 'sure'; bad.citations[0].quote = 'invented text that is not there';
  const r2 = validateReply(JSON.stringify(bad), lines, LEN);
  assert.ok(!r2.ok && !r2.shapeOk && r2.truthErrors.length === 0, 'truth is skipped when the shape is wrong');
  const lie = good(); lie.citations[0].quote = 'invented text that is not there';
  const r3 = validateReply(JSON.stringify(lie), lines, LEN);
  assert.ok(r3.shapeOk && !r3.truthOk, 'valid JSON, false quote');
}

// ---- prompt text + helpers ----
assert.strictEqual(transcriptToLines([{ start: 754, text: 'hi  there' }, { start: 4503, text: 'late' }, { start: 4724, text: '   ' }]), '[754s | 12:34] hi there\n[4503s | 1:15:03] late');
assert.deepStrictEqual(toLines([[1, 'a'], [2, 'b']]), [{ start: 1, text: 'a' }, { start: 2, text: 'b' }]);

// ---- prompt text: the quote rules are in the system prompt AND the retry message ----
{
  const { SYSTEM_PROMPT, QUOTE_RULES, retryMessage } = await import('../shared/prompts.js');
  for (const text of [SYSTEM_PROMPT, retryMessage(['some error'])]) {
    for (const part of ['shortest exact phrase', 'not filler', 'at least about 5 words', 'ideally 5 to 20 words', 'under 150 characters (never over 200)',
      'one single contiguous span', 'no "..."', 'no stitching', 'no added or changed words', 'Quoting only part of a sentence is fine', 'WITHOUT the [274s | 4:34]-style tag'])
      assert.ok(text.includes(part), 'prompt is missing: ' + part);
  }
  assert.ok(SYSTEM_PROMPT.includes(QUOTE_RULES) && retryMessage(['e']).includes(QUOTE_RULES), 'one shared text');
  assert.ok(retryMessage(['e1', 'e2']).includes('- e1\n- e2'), 'errors are still listed exactly');
  assert.ok(!SYSTEM_PROMPT.includes('15 to 200'), 'the old "15 to 200 characters" wording is gone from the prompt');
}

// ---- request bodies ----
{
  const c = buildClaudeBody('claude-haiku-5-5', 'LINES', 'Q');
  assert.deepStrictEqual(Object.keys(c.output_config).sort(), ['effort', 'format'], 'effort and format in ONE output_config');
  assert.strictEqual(c.output_config.effort, 'low');
  assert.strictEqual(c.output_config.format.type, 'json_schema');
  assert.strictEqual(c.max_tokens, 4000);
  assert.ok(!('temperature' in c) && !('top_p' in c) && !('top_k' in c) && !('thinking' in c));
  assert.ok(c.messages[0].content[0].cache_control && c.messages.length === 1);
  const r = { previousReply: '{"x":1}', errors: ['e1'] };
  const c2 = buildClaudeBody('claude-haiku-5-5', 'LINES', 'Q', { retry: r });
  assert.deepStrictEqual(c2.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.deepStrictEqual(c2.messages[0], c.messages[0], 'original user message (cached transcript block) is identical, so the cache hits');
  assert.deepStrictEqual(c2.system, c.system); assert.deepStrictEqual(c2.output_config, c.output_config);
  assert.ok(c2.messages[2].content[0].text.includes('- e1') && c2.messages[1].content[0].text === '{"x":1}');
  const c3 = buildClaudeBody('claude-haiku-5-5', 'LINES', 'Q', { retry: r, inlineRetry: true });
  assert.deepStrictEqual(c3.messages.map((m) => m.role), ['user'], 'inline fallback: no assistant turn');
  assert.ok(c3.messages[0].content[2].text.includes('{"x":1}') && c3.messages[0].content[2].text.includes('- e1'));
  const text = JSON.stringify(c.output_config.format.schema);
  for (const bad of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum']) assert.ok(!text.includes(bad), bad);
  assert.strictEqual(Object.keys(c.output_config.format.schema.properties)[0], 'answer', 'answer is the first property');
  const g0 = buildGeminiBody('L', 'Q', { retry: r, mode: 0 });
  assert.deepStrictEqual(g0.contents.map((m) => m.role), ['user', 'model', 'user']);
  assert.strictEqual(g0.generationConfig.responseFormat.text.mimeType, 'application/json');
  assert.ok(g0.generationConfig.responseFormat.text.schema && !('responseJsonSchema' in g0.generationConfig));
  const g1 = buildGeminiBody('L', 'Q', { mode: 1 });
  assert.ok(g1.generationConfig.responseJsonSchema && g1.generationConfig.responseMimeType === 'application/json' && !g1.generationConfig.responseFormat);
  const g2 = buildGeminiBody('L', 'Q', { mode: 2 });
  assert.ok(!g2.generationConfig.responseJsonSchema && !g2.generationConfig.responseFormat && !g2.generationConfig.responseMimeType);
}

// ---- pipeline with a fake fetch ----
const claudeOk = (text, extra = {}) => ({ ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 20 }, ...extra }) });
const geminiOk = (text, extra = {}) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, thoughtsTokenCount: 5 }, ...extra }) });
const err400 = (message) => ({ ok: false, status: 400, json: async () => ({ error: { type: 'invalid_request_error', message } }) });
function fake(responses) { let n = 0; const bodies = [], urls = [];
  globalThis.fetch = async (url, opt) => { bodies.push(JSON.parse(opt.body)); urls.push(url); const r = responses[Math.min(n++, responses.length - 1)]; return typeof r === 'function' ? r() : r; };
  return { bodies, urls }; }
const base = { modelId: 'claude-haiku-5-5', key: 'k', lines, question: 'What is softmax?' };
const lie = () => { const v = good(); v.citations[0].quote = 'Softmax is a kind of sorting algorithm'; return v; };

resetModes();
{ fake([claudeOk(JSON.stringify(good()))]); const r = await askVerified(base); assert.ok(r.ok && r.attempts === 1 && r.schemaMode === 'on'); }
{ // fixed on retry; exact errors sent back; the first message is unchanged
  const { bodies } = fake([claudeOk(JSON.stringify(lie())), claudeOk(JSON.stringify(good()))]);
  const r = await askVerified(base);
  assert.ok(r.ok && r.attempts === 2 && r.usage.input === 200 && bodies.length === 2);
  assert.deepStrictEqual(bodies[1].messages[0], bodies[0].messages[0]);
  assert.strictEqual(bodies[1].messages[1].content[0].text, JSON.stringify(lie()));
  assert.ok(bodies[1].messages[2].content[0].text.includes('citations[0].quote not found in the transcript near 12:34'));
}
{ const { bodies } = fake([claudeOk('nonsense'), claudeOk('{"answer":""}')]); const r = await askVerified(base);
  assert.ok(!r.ok && r.attempts === 2 && bodies.length === 2, 'only ONE retry'); assert.ok(r.errors.some((e) => e.includes('answer is empty'))); }
{ // refusal: friendly error, NO retry
  const { bodies } = fake([claudeOk('', { stop_reason: 'refusal', content: [] })]);
  await assert.rejects(() => askVerified(base), (e) => e.code === 'REFUSED' && /declined/.test(e.message));
  assert.strictEqual(bodies.length, 1, 'no retry after a refusal');
}
{ // Gemini safety block: also no retry
  const { bodies } = fake([{ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} }) }]);
  await assert.rejects(() => askVerified({ ...base, modelId: 'gemini-flash' }), (e) => e.code === 'REFUSED');
  assert.strictEqual(bodies.length, 1);
  resetModes();
}
{ // cut off at max_tokens: shape error, fixed on retry
  fake([claudeOk('{"answer":"unfinis', { stop_reason: 'max_tokens' }), claudeOk(JSON.stringify(good()))]);
  const r = await askVerified(base);
  assert.ok(r.ok && r.attempts === 2 && r.history[0].shapeErrors[0].includes('cut off'));
}
{ // cut off twice: fails with details, still only one retry
  const { bodies } = fake([claudeOk('{"a', { stop_reason: 'max_tokens' })]);
  const r = await askVerified(base);
  assert.ok(!r.ok && bodies.length === 2 && r.errors[0].includes('cut off'));
}
{ // Claude refuses the schema: falls back (remembered), and says so
  resetModes();
  const { bodies } = fake([err400('output_config.format.schema is not supported'), claudeOk(JSON.stringify(good()))]);
  const r = await askVerified(base);
  assert.ok(r.ok && r.schemaMode === 'off' && bodies.length === 2 && !bodies[1].output_config.format && bodies[1].output_config.effort === 'low');
  const later = fake([claudeOk(JSON.stringify(good()))]);
  await askVerified(base);
  assert.strictEqual(later.bodies.length, 1, 'the failed call is not repeated for later questions');
  resetModes();
}
{ // Claude refuses the assistant turn on retry: previous reply goes inside the user message
  resetModes();
  const { bodies } = fake([claudeOk(JSON.stringify(lie())), err400('messages: assistant turn not allowed with structured output'), claudeOk(JSON.stringify(good()))]);
  const r = await askVerified(base);
  assert.ok(r.ok && r.attempts === 2 && bodies.length === 3);
  assert.deepStrictEqual(bodies[2].messages.map((m) => m.role), ['user']);
  resetModes();
}
{ // Gemini ladder: responseFormat -> responseJsonSchema -> off; remembered
  resetModes();
  const { bodies } = fake([err400('Invalid JSON payload received. Unknown name "responseFormat"'), err400('responseJsonSchema is not supported'), geminiOk(JSON.stringify(good()))]);
  const r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.schemaMode === 'off' && bodies.length === 3);
  assert.ok(bodies[0].generationConfig.responseFormat && bodies[1].generationConfig.responseJsonSchema && !bodies[2].generationConfig.responseJsonSchema);
  const later = fake([geminiOk(JSON.stringify(good()))]);
  const r2 = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(later.bodies.length === 1 && !later.bodies[0].generationConfig.responseFormat && r2.schemaMode === 'off', 'remembered for the session');
  resetModes();
}
{ // Gemini: first form works -> "on", no fallback
  resetModes(); fake([geminiOk(JSON.stringify(good()))]);
  const r = await askVerified({ ...base, modelId: 'gemini-flash' });
  assert.ok(r.ok && r.schemaMode === 'on');
}
{ // a 400 for a BAD KEY must never trigger a fallback
  resetModes();
  const { bodies } = fake([{ ok: false, status: 400, json: async () => ({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }) }]);
  await assert.rejects(() => askVerified({ ...base, modelId: 'gemini-flash' }), (e) => e.code === 'BAD_KEY' || e.code === 'OTHER');
  assert.strictEqual(bodies.length, 1, 'no fallback for a bad key');
  const b2 = fake([{ ok: false, status: 400, json: async () => ({ error: { status: 'INVALID_ARGUMENT', code: 'api_key_invalid', message: 'bad key mentions schema?' } }) }]);
  await assert.rejects(() => askVerified({ ...base, modelId: 'gemini-flash' }));
  assert.strictEqual(b2.bodies.length, 1);
  resetModes();
}
{ // 429 and 401 never fall back either
  const { bodies } = fake([{ ok: false, status: 429, json: async () => ({ error: { message: 'schema quota' } }) }]);
  await assert.rejects(() => askVerified(base), (e) => e.code === 'RATE_LIMIT');
  assert.strictEqual(bodies.length, 1);
}
{ // the timeout applies to EACH call: a hung first call times out on its own and the error is friendly
  globalThis.fetch = (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('a'), { name: 'AbortError' }))));
  const { ask } = await import('../shared/api.js');
  await assert.rejects(() => ask({ modelId: 'claude-haiku-5-5', key: 'k', transcriptLines: 'x', question: 'q', timeoutMs: 100 }), (e) => e.code === 'TIMEOUT' && /Timed out after/.test(e.message));
}
console.log('all validate tests passed');
