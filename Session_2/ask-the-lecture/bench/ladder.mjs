#!/usr/bin/env node
// node bench/ladder.mjs after   ->  bench/results-ladder-after.md
// SIMULATES the escalation ladder  Flash-Lite (free) -> Haiku -> Sonnet  from outcomes ALREADY recorded in bench/results-<label>.json.
// No API calls, no keys. It reads the results file and writes only bench/results-ladder-<label>.md.
//
// The escalation decision uses ONLY what the app could know at run time: did the final answer pass the shape + truth checks
// (`answerVerified`, with `status`), or was the provider unavailable (`status`). It never looks at the benchmark's grading
// (success, failReasons, keyFactPresent, expected found_in_video / time range): those are used only to SCORE the result afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INFRA, fmtCost, istNow } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RUNGS = ['gemini-flash-lite', 'claude-haiku-5-5', 'claude-sonnet-5-5'];
const SHORT = { 'gemini-flash-lite': 'Flash-Lite', 'claude-haiku-5-5': 'Haiku', 'claude-sonnet-5-5': 'Sonnet' };
const NA = 'n/a';

// What the app knows after a rung finished. Reads status and answerVerified ONLY.
//   'pass'      the final answer passed both checks (final, even an honest "not covered")
//   'escalate'  failed the checks after the retry, or the provider was unavailable
//   'unknown'   anything else (no data): never guessed
export function decide(entry) {
  if (!entry || typeof entry.status !== 'string') return 'unknown';
  if (INFRA.has(entry.status)) return 'escalate';                                  // rate limit, outage, timeout, key problem...
  if (entry.status === 'verified' || entry.status === 'not verified') return entry.answerVerified === true ? 'pass' : entry.answerVerified === false ? 'escalate' : 'unknown';
  return 'unknown';
}
const reason = (e) => (INFRA.has(e.status) ? e.status : 'failed the checks after the retry');

// results.entries[model][task]  ->  per task: { task, outcome, rung, path, success, cost, todo, free, calledRungs }
export function walkLadder(results, taskIds) {
  return taskIds.map((task) => {
    const path = []; let usd = 0, free = true; const todo = new Set(); const called = [];
    const finish = (outcome, rung, success) => ({ task, outcome, rung, success, path, usd, todo: [...todo], free, calledRungs: called });
    for (const rung of RUNGS) {
      const e = results.entries && results.entries[rung] && results.entries[rung][task];
      const d = decide(e);
      if (d === 'unknown') { path.push(`${SHORT[rung]}: no usable record`); return finish('n/a', null, null); } // missing model or task: never guess
      if (e.called !== false) { called.push(rung); const c = e.cost || {}; usd += Number(c.usd) || 0; (c.todo || []).forEach((t) => todo.add(t)); free = free && c.free === true; }
      if (d === 'pass') { path.push(`${SHORT[rung]} ✓ checks passed`); return finish('answered', rung, e.success === true); } // success = grading, used only to score
      path.push(`${SHORT[rung]} ✗ ${reason(e)}`);
    }
    return finish('none', null, false); // every rung failed or was unavailable: no verified answer
  });
}

// The same file read as "this model alone": success x/n (unavailable ones are not in n), cost of its recorded calls.
function single(results, rung, taskIds) {
  const m = results.entries && results.entries[rung];
  if (!m || !taskIds.every((t) => m[t])) return null;
  let ok = 0, n = 0, k = 0, usd = 0, free = true; const todo = new Set();
  for (const t of taskIds) {
    const e = m[t];
    if (INFRA.has(e.status)) k++; else { n++; if (e.success === true) ok++; }
    if (e.called !== false) { const c = e.cost || {}; usd += Number(c.usd) || 0; (c.todo || []).forEach((x) => todo.add(x)); free = free && c.free === true; }
  }
  return { ok, n, k, answered: taskIds.length - k, cost: { usd, todo: [...todo], free } };
}

export function buildLadder(results, taskIds, tasks = []) {
  const walk = walkLadder(results, taskIds);
  const label = results.label;
  const q = Object.fromEntries(tasks.map((t) => [t.id, t.question]));
  const L = [`# Escalation ladder, simulated from "${label}"`, '',
    `Generated ${istNow()} from \`bench/results-${label}.json\` (prompt ${results.prompt_version || 'v1'}). Ladder: Flash-Lite (free) → Haiku → Sonnet. A rung's answer is final as soon as it passes the checks; the next rung is used only if it failed the checks after its retry or the provider was unavailable.`, '',
    '## Per task', '', '| Task | Answered by | Counts as a benchmark success? | Path | Cost of the rungs used |', '|---|---|---|---|---|'];
  for (const w of walk) {
    const by = w.outcome === 'answered' ? SHORT[w.rung] : w.outcome === 'none' ? 'nobody (no verified answer)' : NA;
    const ok = w.outcome === 'n/a' ? NA : w.success ? 'yes' : 'no';
    const cost = w.outcome === 'n/a' ? NA : fmtCost({ usd: w.usd, todo: w.todo, free: w.free && w.usd === 0 });
    L.push(`| ${w.task}${q[w.task] ? ' · ' + q[w.task].replace(/\|/g, '\\|').slice(0, 60) : ''} | ${by} | ${ok} | ${w.path.join(' → ')} | ${cost} |`);
  }
  const decided = walk.filter((w) => w.outcome !== 'n/a');
  const lad = { ok: decided.filter((w) => w.success).length, n: decided.length, usd: 0, todo: new Set(), free: true };
  const by = {}; for (const w of decided) { const k = w.outcome === 'answered' ? w.rung : 'none'; by[k] = (by[k] || 0) + 1; }
  decided.forEach((w) => { lad.usd += w.usd; w.todo.forEach((t) => lad.todo.add(t)); lad.free = lad.free && w.free; });
  const row = (name, s, answeredBy) => (s ? `| ${name} | ${s.ok}/${s.n}${s.k ? ` (${s.k} unavailable)` : ''} | ${answeredBy} | ${fmtCost(s.cost)} |` : `| ${name} | ${NA} | ${NA} | ${NA} |`);
  L.push('', '## Summary', '', '| | Success (x/n) | Answered by | Cost for the set |', '|---|---|---|---|');
  L.push(`| **Ladder** | ${decided.length ? `${lad.ok}/${lad.n}` : NA}${walk.length > decided.length ? ` (${walk.length - decided.length} n/a)` : ''} | ${decided.length ? [...RUNGS.map((r) => `${SHORT[r]} ${by[r] || 0}`), `nobody ${by.none || 0}`].join(', ') : NA} | ${decided.length ? fmtCost({ usd: lad.usd, todo: [...lad.todo], free: lad.free && lad.usd === 0 }) : NA} |`);
  for (const r of RUNGS) { const s = single(results, r, taskIds); L.push(row(`${SHORT[r]} only`, s, s ? `${s.answered} of ${taskIds.length}` : NA)); }
  L.push('', 'Simulated from recorded single runs, not a live run. The ladder escalates only on failed checks or an unavailable provider, so a wrong answer that passes the checks (e.g. a confident \'not covered\' when the topic is in the video) is not escalated. n = 11; treat as a small sample.', '');
  return { md: L.join('\n'), walk };
}

export function runLadder(label, dir = HERE, out = null) {
  if (!/^[A-Za-z0-9_-]+$/.test(label)) throw new Error('the label may only contain letters, digits, - and _');
  const file = path.join(dir, `results-${label}.json`);
  if (!fs.existsSync(file)) throw new Error(`${path.relative(process.cwd(), file)} not found. Run the benchmark with --label ${label} first.`);
  const results = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(path.join(HERE, 'tasks.json'), 'utf8'));
  const { md } = buildLadder(results, cfg.tasks.map((t) => t.id), cfg.tasks);
  const target = out || path.join(dir, `results-ladder-${label}.md`);
  fs.writeFileSync(target, md);
  return { out: target, md };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const label = process.argv[2];
    if (!label) throw new Error('Usage: node bench/ladder.mjs after');
    const { out } = runLadder(label);
    console.log('Wrote ' + path.relative(process.cwd(), out));
  } catch (e) { console.error('Error: ' + e.message); process.exit(1); }
}
