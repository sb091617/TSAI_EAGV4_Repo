// Calls to Claude and Gemini. Plain ES module: no chrome.*, no DOM, only fetch.
// EVERY call streams (one code path). Keys are only ever put in request headers, never logged, never in error messages.
import { ANTHROPIC_VERSION, TIMEOUT_MS, IDLE_MS, MAX_TOKENS, CLAUDE_EFFORT, GEMINI_THINKING_LEVEL, modelById } from './config.js';
import { SYSTEM_PROMPT, retryMessage } from './prompts.js';
import { REPLY_SCHEMA, GEMINI_SCHEMA } from './schema.js';
import { newAcc, readClaudeStream, readGeminiStream, applyClaudeMessage, applyGeminiResponse, StreamError } from './stream.js';

export class AskError extends Error {
  constructor(code, message) {
    super(message); this.name = 'AskError'; this.code = code; this.status = 0;
    this.schemaRejected = false; this.assistantRejected = false; this.orderingRejected = false; this.thinkingRejected = false;
    this.partialText = ''; this.partialUsage = null; // what had streamed in before a failure (for the diagnostics and the totals)
    this.retryAfterSeconds = null; this.daily = false; // set on a 429: the provider's suggested wait, and whether it is a per-day quota
  }
}

const PROVIDER_NAME = { anthropic: 'Anthropic', google: 'Gemini' };
const secs = (ms) => (ms >= 1000 ? Math.round(ms / 1000) + ' seconds' : ms + ' ms');

// Turn an HTTP status (and the provider's error type, if any) into a friendly error.
function httpError(provider, status, errType, errCode) {
  const who = PROVIDER_NAME[provider];
  const type = String(errType || '').toLowerCase();
  const code = String(errCode || '').toLowerCase();
  if (status === 402 || type === 'billing_error' || code === 'payment_required') {
    return new AskError('NO_CREDITS', `Your ${who} account is out of credits. Add credits in the ${who} console, then try again.`);
  }
  if (code === 'enforced_spend_limit_reached') {
    return new AskError('NO_CREDITS', `Your ${who} spending limit has been reached. Raise the limit in the ${who} console, then try again.`);
  }
  if (status === 401 || type === 'authentication_error') {
    return new AskError('BAD_KEY', `${who} did not accept this key. Open Settings, paste the key again and check for extra spaces.`);
  }
  if (status === 403) {
    return new AskError('BAD_KEY', `${who} refused this key (not allowed). Check the key in Settings.`);
  }
  if (status === 429) {
    return new AskError('RATE_LIMIT', `${who} says you are asking too fast (rate limit). Wait about a minute and try again.`);
  }
  if (status === 529 || status === 503 || type === 'overloaded_error') {
    return new AskError('OVERLOADED', `${who} is busy right now. Try again in a moment.`);
  }
  if (status === 400 && provider === 'google' && (code === 'api_key_invalid' || type === 'api_key_invalid')) {
    return new AskError('BAD_KEY', 'Gemini did not accept this key. Open Settings and check it.');
  }
  return new AskError('OTHER', `${who} returned an error (HTTP ${status}${errType ? ', ' + errType : ''}). Try again.`);
}

// One error body (from an HTTP error response OR from an "error" event inside a stream) -> AskError.
function errorFromBody(provider, status, err) {
  err = err || {};
  const details = err.details || {};
  const e = httpError(provider, status, err.type || err.status, details.error_code || err.code);
  e.status = status;
  // Internal flags only (the server's text is never shown or logged). A bad-key 400 must never count as a schema problem.
  const msg = String(err.message || '');
  e.schemaRejected = status === 400 && e.code !== 'BAD_KEY' && !/api[ _-]?key/i.test(msg)
    && /schema|response_?format|output_config|mime_?type|generationConfig|structured|unknown name|property_?ordering/i.test(msg);
  e.assistantRejected = status === 400 && /assistant|prefill/i.test(msg);
  e.orderingRejected = status === 400 && /property_?ordering/i.test(msg);
  e.thinkingRejected = status === 400 && e.code !== 'BAD_KEY' && !/api[ _-]?key/i.test(msg) && /thinking/i.test(msg); // a refused thinking setting
  return e;
}

const TYPE_STATUS = { overloaded_error: 529, rate_limit_error: 429, authentication_error: 401, permission_error: 403, billing_error: 402,
  invalid_request_error: 400, not_found_error: 404, UNAVAILABLE: 503, RESOURCE_EXHAUSTED: 429, UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, INVALID_ARGUMENT: 400 };
const fromStreamError = (provider, se) => errorFromBody(provider, se.status || TYPE_STATUS[se.type] || 500, { type: se.type, message: se.message });

// 429 details for the benchmark: the wait the provider suggests (Retry-After header, Gemini's RetryInfo "retryDelay",
// or "retry in 37s" in the message) and whether the quota is per DAY. Pattern-based: only text that is already in the body.
function rateLimitInfo(res, data) {
  let wait = null;
  try { const h = res.headers && res.headers.get && res.headers.get('retry-after'); if (h && Number.isFinite(Number(h))) wait = Number(h); } catch (e) { /* no headers */ }
  const text = JSON.stringify((data && data.error) || {});
  if (wait === null) {
    const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(text) || /retry in ([\d.]+)\s*s/i.exec(text);
    if (m) wait = Math.ceil(Number(m[1]));
  }
  return { retryAfterSeconds: wait, daily: /per.?day|daily|PerDay/i.test(text) };
}

const resetAcc = (acc) => Object.assign(acc, newAcc());

// ONE streamed HTTP call. Its limits:
//   - total time: the ATTEMPT's deadline (deadlineAt = start of the attempt + timeoutMs, 120 s in the app). A mode-ladder
//     fallback inside the same attempt shares that one deadline; it does not get a fresh clock.
//   - idle time: idleMs (30 s) with no bytes at all. The idle clock starts only AFTER THE FIRST BYTE, because an
//     overloaded Gemini can be silent for a long time before the first byte and still succeed.
//     Every chunk that arrives (pings, thinking, thought parts) resets it.
//   - Stop: the caller's `signal`.
// All three abort one combined signal (AbortSignal.any: Chrome 116+, Node 20.3+). Stop wins over the timeouts if both fired.
// WATCHDOG: the call ALSO races against that signal, so it ends at its limit even if the browser's fetch or stream
// read does not reject when the signal aborts. Whatever the provider does, this function settles.
async function streamCall(provider, url, headers, body, { signal, timeoutMs, idleMs, deadlineAt, acc, reader, applyJson, onText }) {
  const who = PROVIDER_NAME[provider];
  const totalCtl = new AbortController();
  const totalTimer = setTimeout(() => totalCtl.abort(), Math.max(1, deadlineAt - Date.now()));
  const idleCtl = new AbortController();
  let idleTimer = null, idleFired = false, finished = false;
  const bump = () => { if (finished) return; clearTimeout(idleTimer); idleTimer = setTimeout(() => { idleFired = true; idleCtl.abort(); }, idleMs); };
  const totalSignal = totalCtl.signal;
  const any = AbortSignal.any(signal ? [signal, totalSignal, idleCtl.signal] : [totalSignal, idleCtl.signal]);
  const abortedBecause = () => {
    if (signal && signal.aborted) return new AskError('STOPPED', 'Stopped.');
    if (totalSignal.aborted) return new AskError('TIMEOUT', `Timed out after ${secs(timeoutMs)} without a finished answer. ${who} may be slow or busy right now. Try again, or pick another model in Settings.`);
    if (idleFired) return new AskError('TIMEOUT', `Timed out: no data arrived for ${secs(idleMs)}, so I stopped waiting. ${who} may be slow or busy right now. Try again, or pick another model in Settings.`);
    return null;
  };
  let res = null;
  const work = (async () => {
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: any });
    } catch (e) {
      throw abortedBecause() || new AskError('OFFLINE', "I couldn't reach " + who + '. Check your internet connection and try again.');
    }
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      const e = errorFromBody(provider, res.status, data && data.error);
      if (res.status === 429) Object.assign(e, rateLimitInfo(res, data));
      throw e;
    }
    try {
      const live = (...a) => { if (!finished && onText) onText(...a); };
      if (res.body && typeof res.body.getReader === 'function') await reader(res.body, acc, { onBytes: bump, onText: live });
      else applyJson(acc, await res.json(), live); // a response object with no body stream: same handlers, one piece
    } catch (e) {
      const a = abortedBecause();
      if (a) throw a;
      if (e instanceof StreamError) throw fromStreamError(provider, e);
      if (e instanceof AskError) throw e;
      throw new AskError('OFFLINE', `The connection to ${who} dropped before the answer finished. Check your internet connection and try again.`);
    }
  })();
  work.catch(() => {}); // if the watchdog wins, a late failure of `work` must not become an unhandled rejection
  let onAbort;
  const watchdog = new Promise((_, reject) => {
    onAbort = () => reject(abortedBecause() || new AskError('ABORTED', 'Cancelled.'));
    if (any.aborted) onAbort(); else any.addEventListener('abort', onAbort, { once: true });
  });
  watchdog.catch(() => {});
  try {
    await Promise.race([work, watchdog]);
  } finally {
    finished = true; // nothing that arrives later may touch the panel or the totals
    clearTimeout(idleTimer); clearTimeout(totalTimer);
    any.removeEventListener('abort', onAbort);
    try { if (res && res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {}); } catch (e) { /* best effort: free the connection */ }
  }
}

// What worked earlier in this session, so later questions don't repeat failed calls.
const memo = { claudeSchema: true, claudeInlineRetry: false, geminiMode: 0, geminiOrdering: true, thinkingOff: {} }; // thinkingOff: apiModel -> true once Google refused its thinking setting
export const GEMINI_MODES = ['responseFormat', 'responseJsonSchema', 'off']; // tried in this order
// Where the schema-mode ladder is right now (for the benchmark's results). Never contains keys.
export const currentModes = () => ({ claudeSchema: memo.claudeSchema, claudeInlineRetry: memo.claudeInlineRetry, geminiMode: memo.geminiMode, geminiStep: GEMINI_MODES[memo.geminiMode], geminiOrdering: memo.geminiOrdering, thinkingOff: { ...memo.thinkingOff } });
export const resetModes = () => { memo.claudeSchema = true; memo.claudeInlineRetry = false; memo.geminiMode = 0; memo.geminiOrdering = true; memo.thinkingOff = {}; };

// ---- Claude: system, then the transcript (cached), then the question ----
// retry = { previousReply, errors }. Retry is multi-turn: [user: transcript + question] [assistant: previous raw reply] [user: errors].
// inlineRetry puts the previous reply inside the last user message instead (used only if the API refuses an assistant turn).
export function buildClaudeBody(model, transcriptLines, question, { retry = null, schema = true, inlineRetry = false } = {}) {
  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'TRANSCRIPT:\n' + transcriptLines, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'QUESTION: ' + question },
    ],
  }];
  if (retry && !inlineRetry) {
    messages.push({ role: 'assistant', content: [{ type: 'text', text: retry.previousReply || '(no reply)' }] });
    messages.push({ role: 'user', content: [{ type: 'text', text: retryMessage(retry.errors) }] });
  } else if (retry) {
    messages[0].content.push({ type: 'text', text: 'YOUR PREVIOUS REPLY:\n' + (retry.previousReply || '(no reply)') + '\n\n' + retryMessage(retry.errors) });
  }
  const output_config = { effort: CLAUDE_EFFORT };                        // ONE output_config object:
  if (schema) output_config.format = { type: 'json_schema', schema: REPLY_SCHEMA }; // effort + format together
  return { model: modelById(model).apiModel, max_tokens: MAX_TOKENS, stream: true, output_config, system: [{ type: 'text', text: SYSTEM_PROMPT }], messages };
}

async function askClaude(m, key, transcriptLines, question, o) {
  const headers = {
    'content-type': 'application/json',
    'x-api-key': key,
    'anthropic-version': ANTHROPIC_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  const acc = newAcc();
  try {
    for (let tries = 0; ; tries++) {
      const opts = { retry: o.retry, schema: memo.claudeSchema, inlineRetry: memo.claudeInlineRetry };
      try {
        await streamCall('anthropic', 'https://api.anthropic.com/v1/messages', headers, buildClaudeBody(m.id, transcriptLines, question, opts),
          { ...o, acc, reader: readClaudeStream, applyJson: applyClaudeMessage });
        break;
      } catch (e) {
        if (!(e instanceof AskError) || e.status !== 400 || tries >= 2) throw e;
        if (e.assistantRejected && o.retry && !memo.claudeInlineRetry) memo.claudeInlineRetry = true; // assistant turn refused: put the previous reply in the user message
        else if (e.schemaRejected && memo.claudeSchema) memo.claudeSchema = false;      // schema refused: JSON from the prompt only (shown as "schema mode: off")
        else if (o.retry && !memo.claudeInlineRetry) memo.claudeInlineRetry = true;
        else throw e;
        resetAcc(acc);
      }
    }
    if (acc.stopReason === 'refusal') throw new AskError('REFUSED', 'The model declined to answer this question, so there is nothing to check. Try asking it differently.');
    return {
      text: acc.text.trim(), stopReason: acc.stopReason || '', cutOff: acc.stopReason === 'max_tokens',
      schemaMode: memo.claudeSchema ? 'on' : 'off', inlineRetry: memo.claudeInlineRetry && !!o.retry, usage: acc.usage,
    };
  } catch (e) {
    if (e instanceof AskError) { e.partialText = acc.text; e.partialUsage = acc.usage; }
    throw e;
  }
}

// ---- Gemini ----
// mode 0: generationConfig.responseFormat.text = { mimeType, schema }      (the form in Google's structured-output page)
// mode 1: generationConfig.responseMimeType + responseJsonSchema
// mode 2: nothing JSON-related in the request: the prompt alone asks for JSON ("schema mode: off")
// ordering: the schema carries propertyOrdering so "answer" comes first (dropped if Google rejects that keyword)
export function buildGeminiBody(transcriptLines, question, { retry = null, mode = 0, ordering = true, thinkingLevel = GEMINI_THINKING_LEVEL } = {}) {
  const contents = [{ role: 'user', parts: [{ text: 'TRANSCRIPT:\n' + transcriptLines }, { text: 'QUESTION: ' + question }] }];
  if (retry) {
    contents.push({ role: 'model', parts: [{ text: retry.previousReply || '(no reply)' }] });
    contents.push({ role: 'user', parts: [{ text: retryMessage(retry.errors) }] });
  }
  const schema = ordering ? GEMINI_SCHEMA : REPLY_SCHEMA;
  const generationConfig = { maxOutputTokens: MAX_TOKENS };
  if (thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel }; // null: send no thinking setting at all
  if (mode === 0) generationConfig.responseFormat = { text: { mimeType: 'application/json', schema } };
  else if (mode === 1) { generationConfig.responseMimeType = 'application/json'; generationConfig.responseJsonSchema = schema; }
  return { systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] }, contents, generationConfig };
}

// The thinking level to send: the model's own (if it names one), else the shared default; null once Google refused it.
const thinkingFor = (m) => (memo.thinkingOff[m.apiModel] ? null : (m.thinkingLevel || GEMINI_THINKING_LEVEL));

async function askGemini(m, key, transcriptLines, question, o) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m.apiModel) + ':streamGenerateContent?alt=sse';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': key }; // in a header, never in the URL
  const acc = newAcc();
  try {
    for (;;) {
      try {
        await streamCall('google', url, headers, buildGeminiBody(transcriptLines, question, { retry: o.retry, mode: memo.geminiMode, ordering: memo.geminiOrdering, thinkingLevel: thinkingFor(m) }),
          { ...o, acc, reader: readGeminiStream, applyJson: applyGeminiResponse });
        break;
      } catch (e) {
        // A refused thinking setting (only for a model that names its own level): drop it for that model and ask again. Other models are unchanged.
        if (e instanceof AskError && e.thinkingRejected && m.thinkingLevel && !memo.thinkingOff[m.apiModel]) { memo.thinkingOff[m.apiModel] = true; resetAcc(acc); continue; }
        // Only a 400 that names the schema/field moves down the ladder. Bad key, 429, credits etc. never do.
        if (!(e instanceof AskError && e.schemaRejected)) throw e;
        if (e.orderingRejected && memo.geminiOrdering) memo.geminiOrdering = false;   // Google dislikes propertyOrdering: same mode, plain schema
        else if (memo.geminiMode < GEMINI_MODES.length - 1) memo.geminiMode++;
        else throw e;
        resetAcc(acc);
      }
    }
    const text = acc.text.trim();
    const blocked = acc.blocked || (!text && /^(SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|RECITATION)$/.test(acc.finishReason || ''));
    if (!text && blocked) throw new AskError('REFUSED', 'Gemini declined to answer this question, so there is nothing to check. Try asking it differently.');
    return {
      text, stopReason: acc.finishReason || '', cutOff: acc.finishReason === 'MAX_TOKENS',
      schemaMode: memo.geminiMode === 0 ? 'on' : memo.geminiMode === 1 ? 'on (responseJsonSchema)' : 'off', usage: acc.usage,
    };
  } catch (e) {
    if (e instanceof AskError) { e.partialText = acc.text; e.partialUsage = acc.usage; }
    throw e;
  }
}

// The one function the side panel (and the benchmark) calls.
// returns { text, stopReason, cutOff, schemaMode, usage:{input,output,thinking,cached,cacheWritten}, seconds, modelId, modelLabel }
// It does NOT check the reply: see pipeline.js. onText(delta, fullTextSoFar) is called as visible text streams in.
// timeoutMs is the limit for this whole attempt (120 s in the app); a retry is a second ask() with its own limit.
// A failure is thrown as AskError; e.partialText / e.partialUsage hold whatever had arrived (Stop and timeouts included).
export async function ask({ modelId, key, transcriptLines, question, retry = null, signal, timeoutMs = TIMEOUT_MS, idleMs = IDLE_MS, onText }) {
  const m = modelById(modelId);
  if (!key || !String(key).trim()) throw new AskError('NO_KEY', `Add your ${PROVIDER_NAME[m.provider]} key in Settings first.`);
  const k = String(key).trim();
  const t0 = Date.now();
  const o = { signal, timeoutMs, idleMs, retry, onText, deadlineAt: t0 + timeoutMs }; // ONE deadline for this attempt, ladder fallbacks included
  const r = m.provider === 'anthropic'
    ? await askClaude(m, k, transcriptLines, question, o)
    : await askGemini(m, k, transcriptLines, question, o);
  return { ...r, seconds: (Date.now() - t0) / 1000, modelId: m.id, modelLabel: m.label };
}
