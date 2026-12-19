// Streaming helpers. Plain ES module: no chrome.*, no DOM. Runs in Chrome and in Node 20.6+.
//   readSSE(body)               - bytes -> { event, data } server-sent events
//   partialAnswer(rawJson)      - reads ONLY the "answer" string out of unfinished JSON (never JSON.parse on partial text)
//   readClaudeStream / readGeminiStream - events -> accumulated text, usage and stop reason
// Nothing here ever sees a key or a request header.

export class StreamError extends Error { // an error the provider sent INSIDE a stream (the HTTP status was already 200)
  constructor(provider, type, message, status = 0) { super(message || type || 'stream error'); this.name = 'StreamError'; this.provider = provider; this.type = type || ''; this.status = status; }
}

// ---------------------------------------------------------------- SSE
function parseBlock(block) {
  let event = '';
  const data = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;          // blank line or comment (": keep-alive")
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let val = i < 0 ? '' : line.slice(i + 1);
    if (val.startsWith(' ')) val = val.slice(1);
    if (field === 'event') event = val;
    else if (field === 'data') data.push(val);                  // several data: lines become one value joined with \n
  }
  if (!event && !data.length) return null;
  return { event, data: data.join('\n') };
}

// body: a ReadableStream of bytes (response.body). onBytes(chunk) is called for EVERY chunk that arrives
// (pings and thinking included), so the caller can reset an idle timer.
export async function* readSSE(body, onBytes) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  const normalise = () => { // CRLF and lone CR become LF; a trailing CR is kept until the next chunk shows whether LF follows
    const hold = buf.endsWith('\r') ? '\r' : '';
    if (hold) buf = buf.slice(0, -1);
    buf = buf.replace(/\r\n?/g, '\n') + hold;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (onBytes) onBytes(value);
      buf += decoder.decode(value, { stream: true }); // stream:true keeps a UTF-8 character split across chunks intact
      normalise();
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const ev = parseBlock(buf.slice(0, i));
        buf = buf.slice(i + 2);
        if (ev) yield ev;
      }
    }
    buf += decoder.decode(); // flush
    buf = buf.replace(/\r\n?/g, '\n');
    for (const block of buf.split('\n\n')) { const ev = parseBlock(block); if (ev) yield ev; } // a last event with no blank line after it
  } finally {
    try { reader.releaseLock(); } catch (e) { /* already released */ }
  }
}

// ---------------------------------------------------------------- partial "answer"
const SIMPLE_ESC = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

// raw: the JSON text received so far (maybe cut anywhere, even inside an escape like \u00 or \).
// -> { text, complete }. text is the decoded "answer" so far; an unfinished escape is simply not shown yet.
// Each call re-reads from the start, so the result for a longer prefix always starts with the result for a shorter one.
export function partialAnswer(raw) {
  const m = /"answer"\s*:\s*"/.exec(raw);
  if (!m) return { text: '', complete: false };
  let i = m.index + m[0].length;
  let out = '';
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"') return { text: out, complete: true };
    if (ch !== '\\') { out += ch; i++; continue; }
    if (i + 1 >= raw.length) break;                    // a lone backslash at the very end: wait for more
    const n = raw[i + 1];
    if (Object.prototype.hasOwnProperty.call(SIMPLE_ESC, n)) { out += SIMPLE_ESC[n]; i += 2; continue; }
    if (n === 'u') {
      if (i + 6 > raw.length) break;                   // \u00 ... wait for the other digits
      const hex = raw.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) { i += 2; continue; } // malformed: skip it
      const code = parseInt(hex, 16);
      if (code >= 0xd800 && code <= 0xdbff) {          // first half of an emoji-style pair: wait for the second half
        const rest = raw.slice(i + 6, i + 12);
        if (rest.length < 6 && ('\\u'.startsWith(rest) || rest.startsWith('\\u'))) break; // the second half may still be on its way
        const lo = /^\\u([dD][c-fC-F][0-9a-fA-F]{2})/.exec(rest);
        if (lo) { out += String.fromCharCode(code, parseInt(lo[1], 16)); i += 12; continue; }
        i += 6; continue;                              // a lone first half: drop it
      }
      out += String.fromCharCode(code); i += 6; continue;
    }
    i += 2;                                            // unknown escape: skip it
  }
  return { text: out, complete: false };
}

// ---------------------------------------------------------------- Claude
export const newAcc = () => ({
  text: '', stopReason: null, finishReason: null, blocked: false, ended: false,
  usage: { input: 0, output: 0, thinking: 0, cached: 0, cacheWritten: 0 },
  _c: { in: 0, read: 0, write: 0, out: 0 },
});

// One decoded Claude event (the data: JSON). Text comes ONLY from text_delta (thinking_delta, signature_delta, ping are ignored).
export function handleClaudeEvent(acc, d, onText) {
  const c = acc._c;
  switch (d && d.type) {
    case 'message_start': {
      const u = (d.message && d.message.usage) || {};
      c.in = u.input_tokens || 0; c.read = u.cache_read_input_tokens || 0; c.write = u.cache_creation_input_tokens || 0;
      c.out = u.output_tokens || 0;
      break;
    }
    case 'content_block_start': {
      const b = d.content_block;
      if (b && b.type === 'text' && b.text) { acc.text += b.text; if (onText) onText(b.text, acc.text); }
      break;
    }
    case 'content_block_delta': {
      const x = d.delta;
      if (x && x.type === 'text_delta' && typeof x.text === 'string' && x.text) { acc.text += x.text; if (onText) onText(x.text, acc.text); }
      break;
    }
    case 'message_delta': {
      if (d.delta && d.delta.stop_reason) acc.stopReason = d.delta.stop_reason;
      const u = d.usage || {};
      if (typeof u.output_tokens === 'number') c.out = u.output_tokens;           // a RUNNING TOTAL: replace, never add
      if (typeof u.cache_read_input_tokens === 'number') c.read = u.cache_read_input_tokens;       // the last message_delta wins if it has them
      if (typeof u.cache_creation_input_tokens === 'number') c.write = u.cache_creation_input_tokens;
      break;
    }
    case 'message_stop': acc.ended = true; break;
    case 'error': {
      const e = d.error || {};
      throw new StreamError('anthropic', e.type, e.message);
    }
    default: break; // ping, content_block_stop and anything new
  }
  acc.usage = { input: c.in + c.read + c.write, output: c.out, thinking: 0, cached: c.read, cacheWritten: c.write };
}

export async function readClaudeStream(body, acc, { onBytes, onText } = {}) {
  for await (const ev of readSSE(body, onBytes)) {
    if (!ev.data) continue;
    let d; try { d = JSON.parse(ev.data); } catch (e) { continue; }
    handleClaudeEvent(acc, d, onText);
  }
  return acc;
}

// ---------------------------------------------------------------- Gemini
// One decoded chunk. Thought parts (thought: true) are skipped; usageMetadata and finishReason are taken from the
// LAST chunk that has them. thoughtsTokenCount counts as output.
export function handleGeminiChunk(acc, d, onText) {
  if (d && d.error) {
    const e = d.error;
    throw new StreamError('google', e.status || '', e.message, typeof e.code === 'number' ? e.code : 0);
  }
  if (d && d.promptFeedback && d.promptFeedback.blockReason) acc.blocked = true;
  const cand = d && d.candidates && d.candidates[0];
  if (cand) {
    for (const p of (cand.content && cand.content.parts) || []) {
      if (p.thought === true || typeof p.text !== 'string' || !p.text) continue;
      acc.text += p.text;
      if (onText) onText(p.text, acc.text);
    }
    if (cand.finishReason) acc.finishReason = cand.finishReason;
  }
  const u = d && d.usageMetadata;
  if (u) {
    const th = u.thoughtsTokenCount || 0;
    acc.usage = { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + th, thinking: th, cached: u.cachedContentTokenCount || 0, cacheWritten: 0 };
  }
}

export async function readGeminiStream(body, acc, { onBytes, onText } = {}) {
  for await (const ev of readSSE(body, onBytes)) {
    if (!ev.data || ev.data === '[DONE]') continue;
    let d; try { d = JSON.parse(ev.data); } catch (e) { continue; }
    handleGeminiChunk(acc, d, onText);
  }
  return acc;
}

// A complete (non-streamed) JSON response shaped like the provider's normal reply, fed through the SAME handlers.
// Real calls always stream; this only exists for a response object that has no body stream (a plain fake in a test).
export function applyClaudeMessage(acc, data, onText) {
  const u = data.usage || {};
  handleClaudeEvent(acc, { type: 'message_start', message: { usage: { ...u, output_tokens: 0 } } });
  for (const b of data.content || []) if (b.type === 'text') handleClaudeEvent(acc, { type: 'content_block_delta', delta: { type: 'text_delta', text: b.text } }, onText);
  handleClaudeEvent(acc, { type: 'message_delta', delta: { stop_reason: data.stop_reason }, usage: { output_tokens: u.output_tokens || 0 } });
}
export const applyGeminiResponse = handleGeminiChunk;
