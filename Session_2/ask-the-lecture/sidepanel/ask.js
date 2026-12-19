// "Ask" tab: asks the model, checks the reply (shape + truth, one retry), and only then shows it as verified.
import { AskError } from '../shared/api.js';
import { askVerified } from '../shared/pipeline.js';
import { fmtStamp } from '../shared/prompts.js';
import { describeAttempt, attemptsToExplain } from '../shared/diagnostics.js';
import { rawBoxes } from './rawboxes.js';
import { MODELS, MODEL_CHOICES, LADDER, LADDER_TOTAL_MS, DEFAULT_MODEL, SLOW_NOTICE_MS } from '../shared/config.js';
import { runLadder, hookForRung, describeTrail, ladderCost } from './ladder.js';
import { makeChaosHook, chaosLabel, CHAOS_KINDS } from './chaos.js';

const $ = (id) => document.getElementById(id);
const el = {
  q: $('askQ'), btn: $('askBtn'), out: $('askOut'), chips: $('askChips'), badge: $('askBadge'), meta: $('askMeta'),
  chaos: $('askChaos'), rung: $('askRung'), err: $('askErr'), fix: $('askFix'), stop: $('askStop'), status: $('askStatus'), model: $('askModel'), details: $('askDetails'), why: $('askWhy'),
};
let runId = 0;
let running = false;      // while a reply is streaming: Ask is disabled and the model label is locked
let ctl = null;           // AbortController for the Stop button
let chaosTag = '';        // ' · chaos: made-up quote' while chaos mode is on for the current question, else ''
const SLOW_TEXT = 'Still working… (free-tier models can be slow)';

// Read the saved model from storage. Missing = first run = the default. Present but unknown = an error, never a silent Claude.
async function currentModelId() {
  const r = await chrome.storage.local.get('model');
  if (r.model === undefined) return DEFAULT_MODEL;
  if (!MODEL_CHOICES.some((m) => m.id === r.model)) throw new AskError('BAD_MODEL', `The saved model "${r.model}" is not one I know. Open Settings and choose a model again.`);
  return r.model;
}
async function showModel() {
  if (running) return; // the model is locked while a reply is streaming (it is chosen in Settings, not in this panel)
  try {
    const id = await currentModelId();
    el.model.textContent = 'Model: ' + MODEL_CHOICES.find((m) => m.id === id).label;
  } catch (e) { el.model.textContent = 'Model: not set (open Settings)'; }
}
const TAG = '[Lecture Lens · Ask]';
showModel();
chrome.storage.onChanged.addListener((c) => { if (c.model) showModel(); });

function clearResult() {
  el.err.hidden = true; el.fix.hidden = true; el.details.hidden = true; el.details.open = false;
  el.meta.textContent = ''; el.meta.title = ''; el.out.textContent = ''; el.out.classList.remove('streaming'); setStatus('');
  el.chips.replaceChildren(); el.badge.hidden = true; el.why.replaceChildren();
  el.chaos.hidden = true; el.chaos.textContent = ''; chaosTag = ''; el.rung.hidden = true; el.rung.textContent = '';
}
function setStatus(t) { el.status.textContent = t; el.status.hidden = !t; }
function setBusy(b) {
  running = b;
  el.btn.disabled = b; el.btn.textContent = b ? 'Asking…' : 'Ask';
  el.stop.hidden = !b;
  if (!b) showModel();
}
const firstAnswerTip = (r) => (typeof r.firstAnswerSeconds === 'number' ? `first answer character after ${r.firstAnswerSeconds.toFixed(1)} s; total ${r.seconds.toFixed(1)} s` : '');

function showError(e) {
  el.err.textContent = e instanceof AskError ? e.message : 'Something unexpected went wrong. Try again.';
  el.err.hidden = false;
  el.fix.hidden = !(e instanceof AskError && (e.code === 'NO_KEY' || e.code === 'BAD_KEY'));
}

const usageLine = (r) => {
  const u = r.usage;
  return `${r.modelLabel} · ${r.seconds.toFixed(1)} s · ${u.input.toLocaleString()} in / ${u.output.toLocaleString()} out${u.thinking ? ` (${u.thinking.toLocaleString()} thinking)` : ''} · cached ${u.cached.toLocaleString()}` +
    (u.cacheWritten ? ` (saved ${u.cacheWritten.toLocaleString()} for next time)` : '');
};

function showVerified(r) {
  const a = r.reply;
  el.out.classList.remove('streaming'); setStatus('');
  el.out.textContent = a.answer; // plain text only, never HTML
  el.chips.replaceChildren(...a.citations.map((c) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.title = c.quote;
    const quote = c.quote.length > 70 ? c.quote.slice(0, 70).trimEnd() + '…' : c.quote;
    const t = document.createElement('b'); t.textContent = '▶ ' + fmtStamp(c.start_seconds);
    b.append(t, ' · ' + quote); // textContent only
    b.addEventListener('click', () => window.LLSeek && window.LLSeek(c.start_seconds));
    return b;
  }));
  el.badge.className = 'badge' + (r.attempts === 1 ? '' : ' fixed');
  el.badge.textContent = '✓ shape ✓ truth · ' + (r.attempts === 1 ? 'first try' : 'fixed on retry');
  el.badge.hidden = false;
  const extra = [a.found_in_video ? '' : 'not covered in this lecture', 'confidence ' + a.confidence, r.schemaMode !== 'on' ? 'schema mode: ' + r.schemaMode : ''].filter(Boolean).join(' · ');
  el.meta.textContent = usageLine(r) + ' · ' + extra + chaosTag;
  el.meta.title = firstAnswerTip(r);
}

// "Why did the first try fail?": one block per failed attempt, all plain text. Also logged to the console.
function showWhy(r) {
  const failed = attemptsToExplain(r.history);
  if (!failed.length) return;
  const blocks = [];
  for (const h of failed) {
    const wrap = document.createElement('div'); wrap.className = 'why';
    const pre = document.createElement('pre'); pre.textContent = (h.note ? '🧪 Chaos: ' + h.note + '\n\n' : '') + describeAttempt(h, 2);
    wrap.append(pre);
    for (const box of rawBoxes(h)) { // one box normally; with chaos: the model's real text, then "After chaos"
      const raw = document.createElement('details');
      const sum = document.createElement('summary'); sum.textContent = box.summary;
      const rawPre = document.createElement('pre'); rawPre.textContent = box.text;
      raw.append(sum, rawPre);
      wrap.append(raw);
    }
    blocks.push(wrap);
  }
  if (!r.ok && r.rejected) { // both tries failed: show the rejected answer, greyed out, never as verified
    const box = document.createElement('div'); box.className = 'rejected';
    const label = document.createElement('div'); label.className = 'label'; label.textContent = 'NOT verified, rejected';
    const txt = document.createElement('div'); txt.className = 'askout'; txt.textContent = r.rejected.answer;
    box.append(label, txt);
    blocks.push(box);
  }
  el.why.replaceChildren(...blocks);
  el.details.hidden = false;
}

// Console of the SIDE PANEL's DevTools (right-click inside the panel -> Inspect -> Console). Never contains keys.
function logWhy(r) {
  const failed = attemptsToExplain(r.history);
  if (!failed.length) return;
  console.log(`[Lecture Lens · Ask] ${r.ok ? 'fixed on retry' : 'FAILED both tries'} · ${r.modelLabel}`);
  for (const h of failed) {
    console.log('[Lecture Lens · Ask] ' + describeAttempt(h, 2) + '\n\n' + rawBoxes(h).map((b) => b.summary + ':\n' + b.text).join('\n\n'));
    console.log('[Lecture Lens · Ask] attempt ' + h.attempt + ' as objects:', { issues: h.issues, sentBack: h.sentBack });
  }
  if (!r.ok && r.rejected) console.log('[Lecture Lens · Ask] NOT verified, rejected answer:', r.rejected);
}

function showFailure(r) {
  el.err.textContent = "I couldn't get an answer I can verify. The model's reply failed my checks twice, so I'm not showing it as an answer. Open “Why did the first try fail?” below to see the reasons.";
  el.err.hidden = false;
  el.meta.textContent = usageLine(r) + (r.schemaMode !== 'on' ? ' · schema mode: ' + r.schemaMode : '') + chaosTag;
  el.meta.title = firstAnswerTip(r);
}

// Chaos mode (Settings): corrupt the first reply after it has fully arrived and before the checks. Off unless switched on.
async function setupChaos(id) {
  const cs = await chrome.storage.local.get(['chaosOn', 'chaosKind']);
  if (cs.chaosOn !== true) return undefined;
  const kind = CHAOS_KINDS.some((k) => k.id === cs.chaosKind) ? cs.chaosKind : 'random';
  chaosTag = ' · chaos: ' + chaosLabel(kind);
  el.chaos.textContent = '🧪 Chaos mode is ON (' + chaosLabel(kind) + '): the first reply will be corrupted on purpose.'; el.chaos.hidden = false;
  return makeChaosHook(kind, (note) => { if (id === runId) { el.chaos.textContent = '🧪 Chaos: ' + note; console.log(`${TAG} chaos: ${note}`); } });
}

let pricesP = null; // bench/prices.json is the one place prices live; the ladder's cost line reads it
const loadPrices = () => (pricesP = pricesP || fetch('../bench/prices.json').then((r) => r.json()).catch(() => null));

// The ladder: Flash-Lite -> Haiku -> Sonnet. Each rung is a normal askVerified (first try + one retry).
async function runLadderMode(id, question, cur) {
  const keys = await chrome.storage.local.get(['anthropicKey', 'geminiKey']);
  ctl = new AbortController();
  setBusy(true);
  el.model.textContent = 'Model: ' + LADDER.label;
  const chaosHook = await setupChaos(id);
  console.log(`${TAG} Ask pressed with the ladder: ${LADDER.rungs.map((r) => r.short).join(' -> ')}`);
  const showRung = (text) => { el.rung.textContent = text; el.rung.hidden = !text; };
  try {
    const out = await runLadder({
      rungs: LADDER.rungs, totalMs: LADDER_TOTAL_MS, signal: ctl.signal,
      onRung: ({ index, rung, trail }) => { // a new rung: whatever a failed rung streamed is gone, never shown as verified
        if (id !== runId) return;
        el.out.textContent = ''; el.out.classList.remove('streaming');
        showRung((trail.length ? trail.map((t) => `${t.rung.short} ${t.detail}`).join('; ') + '. ' : '') + `Trying ${rung.short}…`);
        setStatus('waiting for ' + rung.short + '…');
      },
      callRung: (rung, { signal, index }) => {
        const key = rung.provider === 'anthropic' ? keys.anthropicKey : keys.geminiKey;
        if (!key) throw new AskError('NO_KEY', `No ${rung.provider === 'anthropic' ? 'Anthropic' : 'Gemini'} key saved, so ${rung.short} is skipped.`);
        return askVerified({
          modelId: rung.id, key, lines: cur.lines, question, signal, pressedAt: Date.now(), transformFirstReply: hookForRung(index, chaosHook),
          onLog: (o) => console.log(`${TAG} ladder · ${rung.short} attempt ${o.attempt} ${o.event === 'attempt-start' ? 'started' : 'ended: ' + o.outcome + (o.detail ? ' (' + o.detail + ')' : '')}` + (o.seconds !== undefined ? ` · ${o.seconds.toFixed(1)} s` : '')),
          onAnswer: ({ text }) => { if (id !== runId || !text) return; el.out.classList.add('streaming'); el.out.textContent = text; setStatus(`checking ${rung.short}… (not verified yet)`); },
          onAttemptFailed: ({ errors }) => { if (id !== runId) return; el.out.textContent = ''; el.out.classList.remove('streaming'); setStatus(`${rung.short} retrying: ` + errors[0] + (errors.length > 1 ? ` (+${errors.length - 1} more)` : '')); },
        });
      },
    });
    if (id !== runId) return;
    el.out.textContent = ''; el.out.classList.remove('streaming'); setStatus(''); el.meta.textContent = '';
    const cost = ladderCost(out.usages, await loadPrices());
    const info = `Ladder · ${out.seconds.toFixed(1)} s total · cost ${cost.text}` + chaosTag;
    if (out.status === 'verified') {
      showVerified(out.result);
      showRung(describeTrail(out));
      el.meta.textContent = info + ' · ' + el.meta.textContent;
    } else {
      showRung(describeTrail(out));
      el.err.textContent = out.status === 'stopped' ? 'Stopped. No verified answer.'
        : out.status === 'total-timeout' ? `The ladder hit its ${LADDER_TOTAL_MS / 1000} s limit. ` + (out.rejected ? 'The last answer is shown below as NOT verified.' : 'No verified answer.')
        : out.status === 'unverified' ? "No rung gave an answer I can verify, so I'm not showing one as an answer. The last answer is shown below as NOT verified."
        : 'No verified answer: every rung was unavailable.';
      el.err.hidden = false;
      el.meta.textContent = info;
    }
    const view = { ok: out.status === 'verified', history: out.history, rejected: out.rejected ? out.rejected.reply : null, modelLabel: LADDER.label };
    showWhy(view); logWhy(view);
  } catch (e) {
    if (id === runId) {
      el.out.textContent = ''; el.out.classList.remove('streaming'); setStatus(''); showRung('');
      el.meta.textContent = chaosTag.trim();
      if (e && e.history) { showWhy({ ok: false, history: e.history, rejected: null }); logWhy({ ok: false, history: e.history, modelLabel: LADDER.label }); }
      showError(e);
    }
  } finally { if (id === runId) { setBusy(false); ctl = null; } }
}

async function run() {
  if (running) return;
  const question = el.q.value.trim();
  if (!question) { el.q.focus(); return; }
  const pressedAt = Date.now();
  const cur = window.LLCurrent && window.LLCurrent();
  clearResult();
  if (!cur || !cur.lines || !cur.lines.length) {
    return showError(new AskError('NO_TRANSCRIPT', 'The transcript is not ready yet. Wait for it to load (see the Search tab), then ask again.'));
  }
  const id = ++runId;
  let modelId;
  try { modelId = await currentModelId(); } catch (e) { return showError(e); } // read from storage NOW, at the moment Ask is pressed
  if (modelId === LADDER.id) return runLadderMode(id, question, cur);
  const m = MODELS.find((x) => x.id === modelId);
  const keyName = m.provider === 'anthropic' ? 'anthropicKey' : 'geminiKey';
  const key = (await chrome.storage.local.get(keyName))[keyName];
  ctl = new AbortController();
  setBusy(true);
  el.model.textContent = 'Model: ' + m.label; // locked to what was just read
  setStatus('waiting for ' + m.label + '…'); // always names the model that is really being called
  console.log(`${TAG} Ask pressed. Saved model read from storage just now: ${modelId} (${m.label}); provider: ${m.provider}`);

  const transformFirstReply = await setupChaos(id);
  let slow = null, visible = false;
  const startSlow = () => { // "Still working…" if no visible answer text after 15 s, even while thinking or ping events arrive
    clearTimeout(slow); visible = false;
    slow = setTimeout(() => { if (id === runId && !visible) el.meta.textContent = SLOW_TEXT; }, SLOW_NOTICE_MS);
  };
  try {
    const r = await askVerified({
      modelId, key, lines: cur.lines, question, signal: ctl.signal, pressedAt, transformFirstReply,
      onAttempt: () => startSlow(),
      onLog: (o) => console.log(`${TAG} attempt ${o.attempt} ${o.event === 'attempt-start' ? 'started' : 'ended: ' + o.outcome + (o.detail ? ' (' + o.detail + ')' : '')} · ${o.modelLabel} (${o.modelId})` + (o.seconds !== undefined ? ` · ${o.seconds.toFixed(1)} s` : '')),
      onAnswer: ({ text }) => { // greyed out, textContent only: nothing is verified yet
        if (id !== runId || !text) return;
        if (!visible) { visible = true; clearTimeout(slow); if (el.meta.textContent === SLOW_TEXT) el.meta.textContent = ''; }
        el.out.classList.add('streaming');
        el.out.textContent = text;
        setStatus('checking… (not verified yet)');
      },
      onAttemptFailed: ({ errors }) => { // move the streamed text out of the main area (it stays in "Why did the first try fail?")
        if (id !== runId) return;
        el.out.textContent = ''; el.out.classList.remove('streaming');
        setStatus('retrying: ' + errors[0] + (errors.length > 1 ? ` (+${errors.length - 1} more)` : ''));
      },
    });
    if (id !== runId) return;
    el.meta.textContent = '';
    if (r.ok) showVerified(r); else showFailure(r);
    el.out.classList.remove('streaming'); setStatus('');
    showWhy(r); logWhy(r);
  } catch (e) {
    if (id === runId) {
      el.out.textContent = ''; el.out.classList.remove('streaming'); setStatus('');
      el.meta.textContent = (e && e.usage ? usageLine(e) : '') + chaosTag; // tokens used before a stop or timeout still count
      if (e && e.history) { el.meta.title = firstAnswerTip(e); showWhy({ ok: false, history: e.history, rejected: null }); logWhy({ ok: false, history: e.history, modelLabel: e.modelLabel }); }
      showError(e);
    }
  } finally {
    clearTimeout(slow);
    if (id === runId) { setBusy(false); ctl = null; }
  }
}

el.btn.addEventListener('click', run);
// Export transcript: the exact lines Ask sends to the model, as <videoId>.json (a Blob and an <a download>: no extra permission).
$('askExport').addEventListener('click', () => {
  const cur = window.LLCurrent && window.LLCurrent();
  const msg = $('askExportMsg');
  if (!cur || !cur.lines || !cur.lines.length) { msg.textContent = 'The transcript is not ready yet.'; return; }
  const id = String(cur.videoId).replace(/[^A-Za-z0-9_-]/g, '_');
  const blob = new Blob([JSON.stringify({ videoId: cur.videoId, title: cur.title, lines: cur.lines }, null, 1)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = id + '.json';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  msg.textContent = `Saved ${id}.json (${cur.lines.length.toLocaleString()} lines)`;
});
el.stop.addEventListener('click', () => { if (ctl) ctl.abort(); }); // -> "Stopped." (no retry, no verified mark)
el.q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); } });
el.fix.addEventListener('click', () => chrome.runtime.openOptionsPage());
// a new video: clear the old answer
window.addEventListener('ll-video-changed', () => { runId++; if (ctl) ctl.abort(); ctl = null; clearResult(); setBusy(false); });
