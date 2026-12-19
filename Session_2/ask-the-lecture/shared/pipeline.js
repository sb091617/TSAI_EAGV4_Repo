// Ask (streamed) -> check shape -> check truth -> (one retry with the exact errors) -> verified answer or a failure.
// Plain ES module, shared by the side panel and the Node benchmark.
// The checks ALWAYS run on the full text, only after the stream has ended. Nothing partial is ever JSON.parsed;
// partialAnswer() only reads the "answer" string out of the text so far, for display.
import { ask, AskError } from './api.js';
import { transcriptToLines, videoLengthFromLines, retryMessage } from './prompts.js';
import { validateReply } from './validate.js';
import { partialAnswer } from './stream.js';
import { modelById } from './config.js';

const addUsage = (a, b) => ({
  input: a.input + (b.input || 0), output: a.output + (b.output || 0), thinking: a.thinking + (b.thinking || 0),
  cached: a.cached + (b.cached || 0), cacheWritten: a.cacheWritten + (b.cacheWritten || 0),
});

// lines: [{ start, text }]  (the video length is taken from the lines: last start + 15 s)
// Callbacks (all optional):
//   onAttempt(n)                         an attempt (1 or 2) is starting
//   onAnswer({ attempt, text, raw })     the visible "answer" so far (text) and the full raw text so far (raw)
//   onAttemptFailed({ attempt, errors, issues })   attempt 1 failed the checks and a retry is about to start
//   transformFirstReply({ text, lines, videoLengthSeconds }) -> { text, note }   optional, used only for attempt 1: may replace the reply
//                                        text before the checks (the panel's chaos mode). Never called for the retry; the benchmark never passes it.
//   onLog({ event:'attempt-start'|'attempt-end', attempt, modelId, modelLabel, outcome?, seconds? })  one line at the start and at the end
//                                        of EVERY attempt, however it ends (for the console; never contains keys)
// pressedAt: Date.now() when the user pressed Ask (default: now). Timing:
//   firstAnswerSeconds = pressedAt -> the first visible character of the answer (not thinking, not the first byte)
//   seconds            = pressedAt -> the final verified/failed state, retry included
// -> { ok, attempts, reply, rejected, errors, history, usage, seconds, firstAnswerSeconds, schemaMode, modelId, modelLabel }
//    history: [{ attempt, modelLabel, ok, text, parsed, shapeOk, truthOk, shapeErrors, truthErrors, issues, sentBack, callError? }]
// Errors that are not about the reply (bad key, no internet, Stop, timeout, refusal...) are thrown as AskError: no retry for those.
// The thrown error carries e.history, e.usage (tokens used so far, partial streams included), e.seconds, e.modelLabel.
export async function askVerified({ modelId, key, lines, question, signal, onAttempt, onAnswer, onAttemptFailed, onLog, transformFirstReply, pressedAt = Date.now(), ...limits }) {
  const transcriptLines = transcriptToLines(lines);
  const videoLengthSeconds = videoLengthFromLines(lines);
  const modelLabel = modelById(modelId).label; // throws for an unknown id: never a silent fallback to another model
  const history = [];
  const attemptUsages = []; // tokens billed by each attempt on its own (the benchmark prices every attempt on its own tier)
  let usage = { input: 0, output: 0, thinking: 0, cached: 0, cacheWritten: 0 };
  let meta = { modelId, modelLabel, schemaMode: 'on' }, retry = null, firstAnswerAt = null;
  const total = () => (Date.now() - pressedAt) / 1000;
  const log = (o) => { if (onLog) { try { onLog({ modelId, modelLabel, ...o }); } catch (e) { /* logging must never break a run */ } } };
  const firstAnswerSeconds = () => (firstAnswerAt === null ? null : (firstAnswerAt - pressedAt) / 1000);

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (onAttempt) onAttempt(attempt);
    const attemptStart = Date.now();
    const took = () => (Date.now() - attemptStart) / 1000;
    log({ event: 'attempt-start', attempt });
    let r;
    try {
      r = await ask({
        modelId, key, transcriptLines, question, retry, signal, ...limits,
        onText: (delta, raw) => {
          const answer = partialAnswer(raw).text;
          if (answer && firstAnswerAt === null) firstAnswerAt = Date.now();
          if (onAnswer) onAnswer({ attempt, text: answer, raw });
        },
      });
    } catch (e) {
      if (e instanceof AskError) {
        if (e.partialUsage) { usage = addUsage(usage, e.partialUsage); attemptUsages.push(e.partialUsage); } // tokens used before a stop or timeout still count
        if (e.code === 'STOPPED' || e.code === 'TIMEOUT' || e.partialText) { // diagnostics for stopped / timed-out / broken calls too
          history.push({
            attempt, modelLabel, ok: false, text: e.partialText || '', parsed: null, shapeOk: false, truthOk: false,
            shapeErrors: [], truthErrors: [], issues: [{ check: 'call', field: 'call', message: e.message, code: e.code }], sentBack: null, callError: e.code,
          });
        }
        Object.assign(e, { history, usage, attemptUsages, seconds: total(), firstAnswerSeconds: firstAnswerSeconds(), modelLabel, attempt });
      }
      log({ event: 'attempt-end', attempt, outcome: e && e.code ? e.code : 'error', detail: e && e.message, seconds: took() });
      throw e;
    }
    if (r.modelId !== modelId) throw new Error(`model mismatch: asked for ${modelId} but ${r.modelId} answered`); // can never happen; a benchmark must be able to trust it
    usage = addUsage(usage, r.usage); attemptUsages.push(r.usage);
    meta = { modelId: r.modelId, modelLabel: r.modelLabel, schemaMode: r.schemaMode };

    let text = r.text, note = null, original; // original: what the model really wrote, kept only if the hook changed the text
    if (attempt === 1 && transformFirstReply && !r.cutOff) {
      try { const t = transformFirstReply({ text, lines, videoLengthSeconds }); if (t && typeof t.text === 'string') { text = t.text; note = t.note || null; if (text !== r.text) original = r.text; } } catch (e) { /* a demo hook must never break a run */ }
    }
    // A reply that was cut off at max_tokens is a shape error ("reply was cut off").
    const v = r.cutOff
      ? { ok: false, value: null, parsed: null, shapeOk: false, truthOk: false, shapeErrors: ['reply was cut off before it finished'], truthErrors: [], errors: ['reply was cut off before it finished'],
          issues: [{ check: 'shape', field: 'reply', message: 'reply was cut off before it finished' }] }
      : validateReply(text, lines, videoLengthSeconds);
    history.push({
      attempt, modelLabel: r.modelLabel, ok: v.ok, text, original, note, parsed: v.parsed,
      shapeOk: v.shapeOk, truthOk: v.truthOk, shapeErrors: v.shapeErrors, truthErrors: v.truthErrors, issues: v.issues,
      sentBack: !v.ok && attempt === 1 ? retryMessage(v.errors) : null,
    });
    log({ event: 'attempt-end', attempt, outcome: v.ok ? 'checks passed' : 'checks failed', seconds: took() });
    if (v.ok) return { ok: true, attempts: attempt, reply: v.value, errors: [], history, usage, attemptUsages, seconds: total(), firstAnswerSeconds: firstAnswerSeconds(), ...meta };
    if (attempt === 1 && onAttemptFailed) onAttemptFailed({ attempt, errors: v.errors, issues: v.issues });
    retry = { previousReply: text, errors: v.errors }; // what the model "said" (the corrupted text, if chaos changed it)
  }
  const last = history[history.length - 1];
  const p = last.parsed;
  const rejected = p && typeof p === 'object' && typeof p.answer === 'string' ? p : null; // shown greyed out as NOT verified
  return { ok: false, attempts: 2, reply: null, rejected, errors: [...last.shapeErrors, ...last.truthErrors], history, usage, attemptUsages, seconds: total(), firstAnswerSeconds: firstAnswerSeconds(), ...meta };
}
