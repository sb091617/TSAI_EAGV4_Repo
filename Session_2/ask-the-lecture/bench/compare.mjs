#!/usr/bin/env node
// node bench/compare.mjs before after   ->  bench/results-compare.md
// Reads bench/results-<a>.json and results-<b>.json (never writes them) and puts the two runs side by side, one row per model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MODELS } from '../shared/config.js';
import { summarize, fmtCost, istNow } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NA = 'n/a';
const sec = (x) => (x === null || x === undefined ? NA : x.toFixed(1) + ' s');
const frac = (x, n) => `${x}/${n}`;
const rate = (x, n) => (n ? `${x}/${n} (${Math.round((100 * x) / n)}%)` : NA);

// One side of one model: null when the model is missing from that run or had no gradable answer (all rate-limited, unavailable...).
function side(results, id, prices) {
  if (!results.entries || !results.entries[id]) return null;
  const s = summarize(results.entries[id], null, id, prices);
  return s.n === 0 ? null : s;
}
const both = (a, b, f) => `${a ? f(a) : NA} → ${b ? f(b) : NA}`;

export function buildCompare(before, after, prices) {
  const pv = (r) => r.prompt_version || 'v1';
  const ids = MODELS.map((m) => m.id).filter((id) => (before.entries && before.entries[id]) || (after.entries && after.entries[id]));
  const L = [`# Before → after`, '',
    `Generated ${istNow()}. Before = "${before.label}" (prompt ${pv(before)}), after = "${after.label}" (prompt ${pv(after)}). Each cell reads before → after.`, '',
    '| Model | Prompt | Success | Valid JSON 1st try | Truth 1st try | Hallucination rate | Median latency | Cost for the set |',
    '|---|---|---|---|---|---|---|---|'];
  for (const id of ids) {
    const label = MODELS.find((m) => m.id === id).label;
    const b = side(before, id, prices), a = side(after, id, prices);
    const bHas = !!(before.entries && before.entries[id]), aHas = !!(after.entries && after.entries[id]);
    const prompt = `${bHas ? pv(before) : NA} → ${aHas ? pv(after) : NA}`;
    const cost = (s) => (s ? fmtCost(s.cost) : NA);
    L.push(`| ${label} | ${prompt} | ${both(b, a, (s) => frac(s.success, s.n))} | ${both(b, a, (s) => frac(s.validFirst, s.n))} | ${both(b, a, (s) => frac(s.truthFirst, s.n))} | ${both(b, a, (s) => rate(s.halluc, s.n))} | ${both(b, a, (s) => sec(s.latMedian))} | ${cost(b)} → ${cost(a)} |`);
  }
  L.push('', 'n = 11, one run per model; a change of 1–2 answers may be noise. Gemini Flash was rate-limited in the before run and is not in the after run, so it has no comparison.', '');
  return L.join('\n');
}

export function runCompare(labelA, labelB, dir = HERE, out = path.join(dir, 'results-compare.md')) {
  for (const l of [labelA, labelB]) if (!/^[A-Za-z0-9_-]+$/.test(l)) throw new Error('labels may only contain letters, digits, - and _');
  const read = (l) => { const f = path.join(dir, `results-${l}.json`); if (!fs.existsSync(f)) throw new Error(`${path.relative(process.cwd(), f)} not found. Run the benchmark with --label ${l} first.`); return JSON.parse(fs.readFileSync(f, 'utf8')); };
  const prices = JSON.parse(fs.readFileSync(path.join(HERE, 'prices.json'), 'utf8'));
  const md = buildCompare(read(labelA), read(labelB), prices);
  fs.writeFileSync(out, md);
  return { out, md };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [a, b] = process.argv.slice(2);
    if (!a || !b) throw new Error('Usage: node bench/compare.mjs before after');
    const { out } = runCompare(a, b);
    console.log('Wrote ' + path.relative(process.cwd(), out));
  } catch (e) { console.error('Error: ' + e.message); process.exit(1); }
}
