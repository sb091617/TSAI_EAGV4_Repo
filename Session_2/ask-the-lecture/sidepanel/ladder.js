// The escalation ladder as ONE small function that the panel and the tests both call. No extension APIs, no DOM, no storage.
// Each rung is a normal answer (first try + one retry with the errors) done by callRung(). Move up a rung ONLY when
//   - the rung's final answer still fails the shape or truth check after its retry, or
//   - the provider is unavailable (rate limit, outage, timeout, no internet, no/rejected key, out of credits, provider error).
// A reply that passes the checks is final (even an honest "not covered"). Never move down.
import { AskError } from '../shared/api.js';
import { priceUsages, fmtCost } from '../bench/lib.mjs';

const UNAVAILABLE = new Set(['RATE_LIMIT', 'OVERLOADED', 'OFFLINE', 'TIMEOUT', 'NO_KEY', 'BAD_KEY', 'NO_CREDITS', 'OTHER']);
const WHY = { RATE_LIMIT: 'rate limit', OVERLOADED: 'provider busy', OFFLINE: 'no internet', TIMEOUT: 'timed out', BAD_KEY: 'key rejected', NO_CREDITS: 'out of credits', OTHER: 'provider error' };

// Chaos mode only ever touches rung 1's first attempt: the hook is handed to rung 1 and to nobody else.
export const hookForRung = (index, hook) => (index === 0 ? hook : undefined);

// callRung(rung, { signal, index }) -> the result of askVerified (ok, history, rejected, errors, attemptUsages ...) or throws an AskError.
// -> { status, result, answeredBy, rejected, trail, history, usages, seconds }
//   status: 'verified' | 'unverified' (every rung failed; `rejected` is the last rung's answer, to show greyed as NOT verified)
//         | 'none' (no answer at all) | 'stopped' (user pressed Stop) | 'total-timeout' (the whole ladder hit totalMs)
export async function runLadder({ rungs, callRung, signal, totalMs, onRung, now = Date.now }) {
  const t0 = now();
  const ac = new AbortController();
  let stopped = false, timedOut = false;
  const onAbort = () => { stopped = true; ac.abort(); };
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, totalMs);
  const trail = [], history = [], usages = [];
  let rejected = null;
  const out = (status, extra = {}) => ({ status, result: null, answeredBy: null, rejected: null, trail, history, usages, seconds: (now() - t0) / 1000, ...extra });
  try {
    for (let index = 0; index < rungs.length; index++) {
      if (ac.signal.aborted) break;
      const rung = rungs[index];
      if (onRung) onRung({ index, rung, trail });
      try {
        const r = await callRung(rung, { signal: ac.signal, index });
        history.push(...(r.history || [])); usages.push({ rung, attemptUsages: r.attemptUsages || [] });
        if (r.ok) return out('verified', { result: r, answeredBy: rung });
        const last = (r.history || [])[(r.history || []).length - 1];
        trail.push({ rung, kind: 'checks', detail: `failed the ${last && !last.shapeOk ? 'shape' : 'truth'} check after retry` });
        if (r.rejected) rejected = { reply: r.rejected, rung };
      } catch (e) {
        usages.push({ rung, attemptUsages: (e && e.attemptUsages) || [] });
        if (e && e.history && e.history.length) history.push(...e.history);
        if (ac.signal.aborted) break;                                   // Stop or the total limit: this rung's error is not "unavailable"
        if (e instanceof AskError && UNAVAILABLE.has(e.code)) {
          const skipped = e.code === 'NO_KEY';
          trail.push({ rung, kind: skipped ? 'skipped' : 'unavailable', detail: skipped ? 'skipped (no key)' : 'unavailable: ' + (WHY[e.code] || 'provider error') });
          if (!(e.history && e.history.length)) {                       // so "Why did the first try fail?" lists this rung too
            history.push({ attempt: 1, modelLabel: rung.short, ok: false, text: '', parsed: null, shapeOk: false, truthOk: false, shapeErrors: [], truthErrors: [],
              issues: [{ check: 'call', field: 'call', message: e.message, code: e.code }], sentBack: null, callError: e.code });
          }
          continue;
        }
        throw e;                                                        // a refusal or a bug is not a reason to move up
      }
    }
    if (stopped) return out('stopped');
    if (timedOut) return out('total-timeout', { rejected });
    return rejected ? out('unverified', { rejected }) : out('none');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// "Answered by Haiku (Flash-Lite failed the truth check after retry)"; with nobody: "No verified answer (Flash-Lite ...; Haiku ...)".
export function describeTrail(out) {
  const why = out.trail.map((t) => `${t.rung.short} ${t.detail}`).join('; ');
  if (out.status === 'verified') return `Answered by ${out.answeredBy.short}` + (why ? ` (${why})` : '');
  return 'No verified answer' + (why ? ` (${why})` : '');
}

// Cost of every rung used. prices = bench/prices.json. -> { usd, text } ("$0 (free tier)", "$0.0012 + TODO (cache read price)")
export function ladderCost(usages, prices) {
  if (!prices) return { usd: null, text: 'cost unknown' };
  let usd = 0, free = true; const todo = new Set();
  for (const u of usages) {
    const c = priceUsages(u.rung.id, u.attemptUsages, prices);
    usd += c.usd; c.todo.forEach((t) => todo.add(t)); free = free && c.free === true;
  }
  return { usd, text: fmtCost({ usd, todo: [...todo], free: free && usd === 0 }) };
}
