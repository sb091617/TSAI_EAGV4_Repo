// bench/ladder.mjs: the ladder is SIMULATED from recorded outcomes (no API calls). Uses a small fixture, never results-after.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, walkLadder, buildLadder, runLadder } from '../bench/ladder.mjs';

const fixture = () => JSON.parse(fs.readFileSync(new URL('./fixtures/ladder-fixture.json', import.meta.url), 'utf8'));
const IDS = ['t1', 't2', 't3', 't4', 't5', 't6', 't7'];
const FL = 'gemini-flash-lite', H = 'claude-haiku-5-5', S = 'claude-sonnet-5-5';

test('decide(): checks passed -> final; failed checks or unavailable -> escalate; no data -> unknown (never guessed)', () => {
  assert.equal(decide({ status: 'verified', answerVerified: true }), 'pass');
  assert.equal(decide({ status: 'not verified', answerVerified: false }), 'escalate');
  for (const s of ['unavailable (provider)', 'rate-limited', 'rate-limited (daily)', 'timed out', 'unavailable (model not found)']) assert.equal(decide({ status: s }), 'escalate', s);
  assert.equal(decide({ status: 'verified' }), 'unknown'); assert.equal(decide(undefined), 'unknown'); assert.equal(decide({ status: 'error', answerVerified: true }), 'unknown');
});

test('decide() uses ONLY status and answerVerified: the benchmark grading fields can never change it', () => {
  for (const v of [true, false]) for (const ok of [true, false]) for (const kf of [true, false]) {
    const grading = { success: ok, failReasons: ok ? [] : ['x'], keyFactPresent: kf, found_in_video: !ok, mentionsInjection: kf, citations: [{ start_seconds: ok ? 1 : 99999 }] };
    assert.equal(decide({ status: v ? 'verified' : 'not verified', answerVerified: v, ...grading }), v ? 'pass' : 'escalate');
  }
  const src = decide.toString();
  assert.ok(!/success|failReasons|keyFact|found_in_video|inVideo|range|citations/.test(src), 'the decision code does not mention grading fields');
});

test('walk: a pass on rung 1 is final (rungs 2 and 3 are never used or paid for), even when it is graded wrong', () => {
  const w = walkLadder(fixture(), IDS);
  const t1 = w.find((x) => x.task === 't1'), t4 = w.find((x) => x.task === 't4');
  assert.deepEqual([t1.rung, t1.success, t1.usd, t1.calledRungs], [FL, true, 0, [FL]]);
  assert.deepEqual([t4.rung, t4.success, t4.usd, t4.calledRungs], [FL, false, 0, [FL]]);  // passed the checks but graded wrong: NOT escalated
});

test('walk: failed checks after the retry escalate; unavailable escalates; all rungs failing is "no verified answer"; costs add up', () => {
  const w = Object.fromEntries(walkLadder(fixture(), IDS).map((x) => [x.task, x]));
  assert.deepEqual([w.t2.rung, w.t2.success, w.t2.calledRungs], [H, true, [FL, H]]); assert.ok(Math.abs(w.t2.usd - 0.001) < 1e-12);
  assert.equal(w.t3.rung, S); assert.equal(w.t3.success, false);                            // checks passed on Sonnet; graded wrong; still the answer
  assert.deepEqual(w.t3.calledRungs, [FL, H, S]); assert.ok(Math.abs(w.t3.usd - 0.011) < 1e-12);
  assert.match(w.t3.path.join(' → '), /Flash-Lite ✗ unavailable \(provider\) → Haiku ✗ failed the checks after the retry → Sonnet ✓/);
  assert.deepEqual([w.t5.outcome, w.t5.rung, w.t5.success], ['none', null, false]);
  assert.deepEqual(w.t2.todo, ['cache read price']);
});

test('walk: a missing model or task is n/a, never guessed', () => {
  const w = Object.fromEntries(walkLadder(fixture(), IDS).map((x) => [x.task, x]));
  assert.equal(w.t6.outcome, 'n/a');      // Sonnet has no t6 record and the first two failed
  assert.equal(w.t7.outcome, 'n/a');      // Flash-Lite has no t7 record
  assert.equal(w.t6.success, null);
});

test('escalation ignores grading: scrambling every grading field changes no rung, path or cost (only the score may change)', () => {
  const a = fixture(), b = fixture();
  for (const m of Object.values(b.entries)) for (const e of Object.values(m)) {
    e.success = !e.success; e.failReasons = ['whatever']; e.keyFactPresent = !e.keyFactPresent; e.found_in_video = !e.found_in_video; e.citations = [{ start_seconds: 123456, quote: 'zzz' }];
  }
  const strip = (w) => w.map(({ success, ...rest }) => rest);
  assert.deepEqual(strip(walkLadder(b, IDS)), strip(walkLadder(a, IDS)));
});

test('report: per-task table, the Ladder row next to the three single-model rows, cost note, and the verbatim notes', () => {
  const { md } = buildLadder(fixture(), IDS);
  const row = (name) => md.split('\n').find((l) => l.startsWith('| ' + name));
  assert.match(row('**Ladder**'), /2\/5 \(2 n\/a\)/);                                           // t1 yes, t2 yes, t3-t5 no; t6, t7 n/a
  assert.match(row('**Ladder**'), /Flash-Lite 2, Haiku 1, Sonnet 1, nobody 1/);
  assert.match(row('**Ladder**'), /\$0\.0230 \+ TODO \(cache read price\)/);                    // 0.001 + 0.011 + 0.011 (Haiku todo kept)
  assert.match(row('Flash-Lite only'), /n\/a/);                                                // Flash-Lite has no t7: missing, not guessed
  assert.match(row('Sonnet only'), /n\/a/);                                                    // Sonnet has no t6
  assert.match(row('Haiku only'), /\| 3\/7 \| 7 of 7 \|/);
  assert.ok(md.includes("Simulated from recorded single runs, not a live run. The ladder escalates only on failed checks or an unavailable provider, so a wrong answer that passes the checks (e.g. a confident 'not covered' when the topic is in the video) is not escalated. n = 11; treat as a small sample."));
  assert.match(md, /\| t1 .*\| Flash-Lite \| yes \|/); assert.match(md, /\| t5 .*\| nobody \(no verified answer\) \| no \|/);
});

test('runLadder reads bench/results-<label>.json, writes only the ladder .md, and never changes its input', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ladder-'));
  const txt = JSON.stringify(fixture()); fs.writeFileSync(path.join(dir, 'results-fixture.json'), txt);
  const out = path.join(dir, 'results-ladder-fixture.md');
  const r = runLadder('fixture', dir);                                                          // task ids come from bench/tasks.json (11): the fixture only has t1..t7 -> all n/a
  assert.equal(r.out, out); assert.ok(fs.existsSync(out));
  assert.equal(fs.readFileSync(path.join(dir, 'results-fixture.json'), 'utf8'), txt);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['results-fixture.json', 'results-ladder-fixture.md']);
  assert.match(r.md, /n\/a/);
  assert.throws(() => runLadder('nope', dir), /not found/); assert.throws(() => runLadder('../x', dir), /label/);
});

test('STATIC: ladder.mjs makes no network calls and imports no provider code', () => {
  const src = fs.readFileSync(new URL('../bench/ladder.mjs', import.meta.url), 'utf8');
  assert.ok(!/fetch\(|shared\/api|shared\/pipeline|process\.env|\.env/.test(src));
});
