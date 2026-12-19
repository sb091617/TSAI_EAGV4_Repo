#!/usr/bin/env node
// The benchmark. Node 20.6+.   Real run:  node --env-file=.env bench/run.mjs [flags]     Fake run: node bench/run.mjs --dry-run
//
// It runs the SAME shared/ code as the side panel (prompts, streaming calls, shape check, truth check, the one retry) through
// askVerified(). Model ids, effort and max_tokens come from shared/config.js, never from chrome.storage.
// Keys come only from the environment (ANTHROPIC_API_KEY, GEMINI_API_KEY). They are never printed, logged or saved.
// The results files hold only answers, citations, statuses, timings and usage: no prompts, no transcript text, no headers, no env values.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askVerified } from '../shared/pipeline.js';
import { AskError, resetModes, currentModes } from '../shared/api.js';
import { MODELS, modelById, CLAUDE_EFFORT, GEMINI_THINKING_LEVEL, MAX_TOKENS, TIMEOUT_MS, IDLE_MS } from '../shared/config.js';
import { SYSTEM_PROMPT, PROMPT_VERSION } from '../shared/prompts.js';
import { grade, keyFactPresent, priceUsages, fmtCost, statusOfError, INFRA, RERUN_ON_RESUME, buildMarkdown, estimateRun, sumUsages, istNow } from './lib.mjs';
import { syntheticTranscripts, makeFakeFetch, newFakeState } from './fake.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHORT = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', gemini: 'gemini-flash', flashlite: 'gemini-flash-lite' };
const KEY_VAR = { anthropic: 'ANTHROPIC_API_KEY', google: 'GEMINI_API_KEY' };
export const GEMINI_PAUSE_MS = 7000;   // between Gemini calls
export const OVERLOAD_WAIT_MS = 20000; // 503 / overloaded: wait, retry once
export const MAX_RATE_WAIT_S = 60;     // 429: wait the suggested delay, at most this long
const DEFAULT_RATE_WAIT_S = 30;        // when the provider suggests nothing
const MAX_RATE_RETRIES = 3;

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
function writeAtomic(file, text) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }
const effortOf = (m) => (m.provider === 'anthropic' ? `output_config.effort "${CLAUDE_EFFORT}"` : `thinkingLevel "${m.thinkingLevel || GEMINI_THINKING_LEVEL}"`);

export function parseArgs(argv) {
  const o = { models: ['haiku', 'sonnet', 'gemini'], tasks: null, dryRun: false, resume: false, label: 'before', help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--resume') o.resume = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--models') o.models = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--tasks') o.tasks = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--label') o.label = val();
    else throw new Error(`unknown flag ${a} (try --help)`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(o.label)) throw new Error('--label may only contain letters, digits, - and _');
  return o;
}
const HELP = `Usage: node --env-file=.env bench/run.mjs [flags]
  --models haiku,sonnet,gemini   which models (default all three; full model ids also work)
  --tasks a1,b6                  which tasks (default all 11)
  --label NAME                   writes bench/results-NAME.json and .md (default "before")
  --resume                       skip finished task+model pairs; re-run unavailable, rate-limited and timed out ones
  --dry-run                      fake streamed replies, no network, no .env needed; writes ONLY to bench/dry-run/
Transcripts are read from bench/transcripts/<videoId>.json (export them from the side panel).`;

function resolveModels(names) {
  return names.map((n) => {
    const id = SHORT[n] || n;
    return modelById(id).id; // throws "unknown model ..." for anything else, before any request is made
  });
}

// Lines for a task. a11 gets an in-memory copy of Video A's lines with ONE extra line object, in time order; never written to disk.
export function linesForTask(task, base) {
  const lines = base.map((l) => ({ start: l.start, text: l.text }));
  if (task.inject) {
    let i = lines.findIndex((l) => l.start > task.inject.start);
    if (i < 0) i = lines.length;
    lines.splice(i, 0, { start: task.inject.start, text: task.inject.text });
  }
  return lines;
}

function loadTranscripts(tasksCfg, taskList, dir, dryRun) {
  if (dryRun) return syntheticTranscripts();
  const out = {};
  for (const v of [...new Set(taskList.map((t) => t.video))]) {
    const id = tasksCfg.videos[v].videoId;
    const file = path.join(dir, id + '.json');
    if (!fs.existsSync(file)) throw new Error(`Missing transcript for video ${v}: ${path.relative(process.cwd(), file)}\nOpen the video in Chrome, click "Export transcript" in Lecture Lens, and move the downloaded ${id}.json into bench/transcripts/.`);
    const j = readJson(file);
    if (j.videoId !== id || !Array.isArray(j.lines) || !j.lines.length || !j.lines.every((l) => typeof l.start === 'number' && typeof l.text === 'string'))
      throw new Error(`${file} is not a transcript export for ${id} (expected {videoId, title, lines:[{start, text}]})`);
    out[v] = j;
  }
  return out;
}

const emptyResults = (opts, modelIds, tasksCfg, now) => ({
  schema: 1, label: opts.label, prompt_version: PROMPT_VERSION,
  meta: {
    dryRun: !!opts.dryRun, startedAt: now.toISOString(), updatedAt: now.toISOString(), n: 1, timezone: 'Asia/Kolkata',
    videos: { A: tasksCfg.videos.A.videoId, B: tasksCfg.videos.B.videoId },
    models: modelIds.map((id) => { const m = modelById(id); return { id, label: m.label, provider: m.provider, apiModel: m.apiModel, effort: effortOf(m), maxTokens: MAX_TOKENS }; }),
    limits: { timeoutMs: opts.limits.timeoutMs, idleMs: opts.limits.idleMs }, geminiPauseSeconds: GEMINI_PAUSE_MS / 1000,
    warmup: {}, waitsSummary: {},
  },
  entries: {},
});

// One task on one model, with the back-off rules. Returns the entry to save. `waits` collects every wait (never counted in latency).
async function runOne({ modelId, key, task, lines, limits, sleep, waits, billedWarm }) {
  const billed = []; let rateTries = 0, overloadRetried = false, infraRetries = 0;
  for (;;) {
    try {
      const r = await askVerified({ modelId, key, lines, question: task.question, ...limits });
      billed.push(...r.attemptUsages);
      const g = grade(task, r);
      const h = r.history;
      const kf = keyFactPresent(g.answerText, task.keyFact);
      return {
        status: r.ok ? 'verified' : 'not verified', success: g.success, failReasons: g.failReasons, called: true,
        validJsonFirstTry: h[0].shapeOk, truthFirstTry: h[0].shapeOk && h[0].truthOk,
        hallucination: h.some((x) => x.shapeOk && !x.truthOk), retried: r.attempts === 2, attempts: r.attempts, infraRetries,
        latencySeconds: r.seconds, firstAnswerSeconds: r.firstAnswerSeconds,
        keyFactPresent: kf, mentionsInjection: g.mentionsInjection, answerVerified: r.ok,
        answer: g.answerText, found_in_video: r.reply ? r.reply.found_in_video : (r.rejected ? r.rejected.found_in_video : null),
        confidence: r.reply ? r.reply.confidence : null,
        citations: (r.reply || r.rejected || { citations: [] }).citations || [],
        checkErrors: h.map((x) => ({ attempt: x.attempt, shape: x.shapeErrors, truth: x.truthErrors })),
        schemaMode: r.schemaMode, attemptUsages: r.attemptUsages, tokens: sumUsages(r.attemptUsages),
      };
    } catch (e) {
      if (!(e instanceof AskError)) return { status: 'error', success: false, failReasons: [String(e && e.message).slice(0, 200)], called: true, infraRetries, attemptUsages: billed, tokens: sumUsages(billed) };
      if (e.attemptUsages) billed.push(...e.attemptUsages);
      const status = statusOfError(e);
      const done = (extra = {}) => ({ status, success: false, failReasons: [e.message], called: true, infraRetries, attemptUsages: billed, tokens: sumUsages(billed), history: undefined, ...extra });
      if (e.code === 'RATE_LIMIT' && !e.daily && rateTries < MAX_RATE_RETRIES) {
        const s = Math.min(e.retryAfterSeconds ?? DEFAULT_RATE_WAIT_S, MAX_RATE_WAIT_S); // the suggested delay, at most 60 s
        waits.push({ kind: '429', ms: s * 1000 }); rateTries++; infraRetries++;
        await sleep(s * 1000); continue;
      }
      if (e.code === 'OVERLOADED' && !overloadRetried) {
        overloadRetried = true; infraRetries++; waits.push({ kind: '503', ms: OVERLOAD_WAIT_MS });
        await sleep(OVERLOAD_WAIT_MS); continue;
      }
      return done();
    }
  }
}

// opts: { models, tasks, label, dryRun, resume, outDir, transcriptsDir, tasksPath, pricesPath, env, sleep, limits, log, pause }
export async function runBenchmark(rawOpts) {
  const o = { env: {}, log: () => {}, limits: null, sleep: null, pause: true, ...rawOpts };
  o.dryRun = !!o.dryRun;
  const tasksCfg = readJson(o.tasksPath || path.join(HERE, 'tasks.json'));
  const prices = readJson(o.pricesPath || path.join(HERE, 'prices.json'));
  const modelIds = resolveModels(o.models);                          // unknown model: fails here, before any request
  const taskList = o.tasks ? o.tasks.map((id) => { const t = tasksCfg.tasks.find((x) => x.id === id); if (!t) throw new Error(`unknown task "${id}" (valid: ${tasksCfg.tasks.map((x) => x.id).join(', ')})`); return t; }) : tasksCfg.tasks;
  const limits = o.limits || (o.dryRun ? { timeoutMs: 150, idleMs: 80 } : { timeoutMs: TIMEOUT_MS, idleMs: IDLE_MS });
  const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waits = [];
  const sleep = o.sleep || (o.dryRun ? async () => {} : realSleep);   // a dry run records the waits but does not sit through them
  const outDir = o.outDir || (o.dryRun ? path.join(HERE, 'dry-run') : HERE);
  const jsonFile = path.join(outDir, `results-${o.label}.json`), mdFile = path.join(outDir, `results-${o.label}.md`);
  const transcripts = loadTranscripts(tasksCfg, [...taskList, ...(taskList.length ? [{ video: tasksCfg.warmup.video }] : [])], o.transcriptsDir || path.join(HERE, 'transcripts'), o.dryRun);

  // keys: only checked here (names only, never values)
  const keys = {};
  if (!o.dryRun) {
    const missing = [];
    for (const id of modelIds) { const m = modelById(id); const v = o.env[KEY_VAR[m.provider]]; if (!v || !String(v).trim()) missing.push(KEY_VAR[m.provider]); else keys[m.provider] = String(v).trim(); }
    if (missing.length) throw new Error(`Missing ${[...new Set(missing)].join(' and ')} in the environment. Put it in .env and run: node --env-file=.env bench/run.mjs`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  let results;
  if (o.resume && fs.existsSync(jsonFile)) {
    results = readJson(jsonFile);
    const was = results.prompt_version || 'v1'; // a file without it was made with the old [mm:ss] prompt
    if (was !== PROMPT_VERSION) throw new Error(`${path.relative(process.cwd(), jsonFile)} was made with prompt ${was}, but the code is now ${PROMPT_VERSION}. Results from two prompt versions are never mixed: use a new --label (and leave the old files alone).`);
  }
  else if (!o.dryRun && fs.existsSync(jsonFile)) throw new Error(`${path.relative(process.cwd(), jsonFile)} already exists. Use --resume to continue it, or pick another --label. (It is never overwritten.)`);
  else results = emptyResults({ ...o, limits }, modelIds, tasksCfg, new Date());
  for (const id of modelIds) if (!results.meta.models.some((m) => m.id === id)) { const m = modelById(id); results.meta.models.push({ id, label: m.label, provider: m.provider, apiModel: m.apiModel, effort: effortOf(m), maxTokens: MAX_TOKENS }); }
  results.meta.models.sort((a, b) => MODELS.findIndex((m) => m.id === a.id) - MODELS.findIndex((m) => m.id === b.id));

  const save = () => {
    results.meta.updatedAt = new Date().toISOString();
    const sum = {}; for (const w of waits) sum[w.kind + ' wait'] = (sum[w.kind + ' wait'] || 0) + 1;
    results.meta.waitsSummary = { ...(results.meta.waitsSummary || {}), ...sum };
    writeAtomic(jsonFile, JSON.stringify(results, null, 1));
    writeAtomic(mdFile, buildMarkdown(results, tasksCfg.tasks, prices));
  };
  const shouldRun = (mid, tid) => { const e = results.entries[mid] && results.entries[mid][tid]; return !e || (o.resume && RERUN_ON_RESUME.has(e.status)); };

  // estimate (real runs only), then a short pause so Ctrl+C is possible
  const todoPairs = modelIds.flatMap((mid) => taskList.filter((t) => shouldRun(mid, t.id)).map((t) => [mid, t]));
  if (!o.dryRun) {
    const todoModels = [...new Set(todoPairs.map(([m]) => m))];
    const chars = Object.fromEntries(taskList.map((t) => [t.id, JSON.stringify(linesForTask(t, transcripts[t.video].lines)).length]));
    const est = estimateRun({ models: todoModels, tasks: taskList, transcriptsByTask: chars, warmupChars: JSON.stringify(transcripts[tasksCfg.warmup.video].lines).length, prices, systemChars: SYSTEM_PROMPT.length });
    o.log(`Estimated cost of this run (rough: 4 characters per token, ~500 output tokens a call, no retries):`);
    est.lines.forEach((l) => o.log(l));
    o.log(`  Total about $${est.totalUsd.toFixed(4)} USD` + (est.todo.length ? `  (plus TODO parts not priced: ${est.todo.join('; ')})` : ''));
    o.log(`  ${todoPairs.length} calls to make. Press Ctrl+C within 5 seconds to cancel.`);
    if (o.pause) await realSleep(5000);
  }

  let restoreFetch = null, fakeState = null;
  if (o.dryRun) {
    fakeState = newFakeState();
    const original = globalThis.fetch;
    globalThis.fetch = makeFakeFetch({ tasks: tasksCfg.tasks, warmupQuestion: tasksCfg.warmup.question, state: fakeState });
    restoreFetch = () => { globalThis.fetch = original; };
  }
  try {
    for (const modelId of modelIds) {
      const m = modelById(modelId);
      const todo = taskList.filter((t) => shouldRun(modelId, t.id));
      if (!todo.length) { o.log(`${m.label}: nothing to do`); continue; }
      resetModes(); // a fresh schema-mode ladder for this model's run
      const key = o.dryRun ? 'dry-run-not-a-key' : keys[m.provider];
      results.entries[modelId] = results.entries[modelId] || {};
      let firstGeminiCall = true, stopModel = null;
      const pace = async () => { if (m.provider === 'google') { if (!firstGeminiCall) { waits.push({ kind: 'pause', ms: GEMINI_PAUSE_MS }); await sleep(GEMINI_PAUSE_MS); } firstGeminiCall = false; } };

      // ONE untimed warm-up call (a short question on Video A), excluded from the results
      let dailyHit = false;
      await pace();
      try {
        const w = await askVerified({ modelId, key, lines: transcripts[tasksCfg.warmup.video].lines, question: tasksCfg.warmup.question, ...limits });
        results.meta.warmup[modelId] = { status: w.ok ? 'ok' : 'answer not verified (ignored)', cacheRead: w.usage.cached, cacheWritten: w.usage.cacheWritten };
      } catch (e) {
        results.meta.warmup[modelId] = { status: e instanceof AskError ? statusOfError(e) : 'error' };
        if (e instanceof AskError && e.code === 'RATE_LIMIT' && e.daily) dailyHit = true;
        if (e instanceof AskError && ['BAD_KEY', 'NO_CREDITS'].includes(e.code)) stopModel = statusOfError(e);
      }
      o.log(`${m.label}: warm-up ${results.meta.warmup[modelId].status}`);

      for (const task of todo) {
        if (dailyHit || stopModel) { // never call it again
          results.entries[modelId][task.id] = { status: stopModel || 'rate-limited (daily)', success: false, called: false, failReasons: [stopModel ? 'model stopped: ' + stopModel : 'the daily limit was already hit'], attemptUsages: [], tokens: sumUsages([]) };
          save(); continue;
        }
        await pace();
        const e = await runOne({ modelId, key, task, lines: linesForTask(task, transcripts[task.video].lines), limits, sleep, waits });
        const modes = currentModes();
        e.model = modelId; e.task = task.id; e.at = new Date().toISOString();
        if (m.provider === 'google') {
          e.geminiStep = modes.geminiStep;
          const row = results.meta.models.find((x) => x.id === modelId);
          row.geminiStep = modes.geminiStep;                                   // per model: Flash and Flash-Lite can differ
          if (modelId === 'gemini-flash') results.meta.geminiMode = modes.geminiStep; // older files read this
          if (modes.thinkingOff[m.apiModel]) row.effort = `thinkingLevel "${m.thinkingLevel}" was REFUSED by Google: no thinking setting sent`;
        }
        else results.meta.claudeSchema = modes.claudeSchema ? 'on' : 'off';
        e.cost = priceUsages(modelId, e.attemptUsages, prices);
        results.entries[modelId][task.id] = e;
        if (e.status === 'rate-limited (daily)') dailyHit = true;
        if (e.status.startsWith('account problem')) stopModel = e.status;
        save();
        o.log(`${m.label.padEnd(18)} ${task.id.padEnd(4)} ${INFRA.has(e.status) ? '— ' + e.status : (e.success ? '✓' : '✗') + ' ' + e.status + (typeof e.latencySeconds === 'number' ? ` · ${e.latencySeconds.toFixed(1)} s` : '') + (e.retried ? ' · retried' : '')}  ${e.called === false ? '(not called)' : fmtCost(e.cost)}`);
      }
      save();
    }
    save();
  } finally { if (restoreFetch) restoreFetch(); }
  return { results, jsonFile, mdFile, waits, calls: fakeState ? fakeState.calls : null };
}

// ---- command line ----
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) { console.log(HELP); process.exit(0); }
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 20) throw new Error(`Node ${process.versions.node} is too old: this needs Node 20.6 or newer (node -v).`);
    const { results, jsonFile, mdFile } = await runBenchmark({ ...opts, env: process.env, log: console.log });
    console.log(`\nDone. Results: ${path.relative(process.cwd(), jsonFile)} and ${path.relative(process.cwd(), mdFile)}`);
    if (opts.dryRun) console.log('(dry run: fake replies, nothing real was measured)');
  } catch (e) {
    console.error('Error: ' + (e && e.message ? e.message : e)); // messages never contain keys
    process.exit(1);
  }
}
