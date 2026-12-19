// The "Raw model output before parsing" boxes, through the real pipeline with the fake provider:
// chaos off -> one box with the model's reply; chaos on -> the model's real text, then the corrupted JSON; a call that broke mid-stream -> what had arrived.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rawBoxes } from '../sidepanel/rawboxes.js';
import { makeChaosHook } from '../sidepanel/chaos.js';
import { askVerified } from '../shared/pipeline.js';
import { attemptsToExplain } from '../shared/diagnostics.js';
import * as fake from '../bench/fake.mjs';
import { makeFakeFetch, newFakeState, syntheticTranscripts } from '../bench/fake.mjs';

const lines = syntheticTranscripts().A.lines;
const cfg = JSON.parse(fs.readFileSync(new URL('../bench/tasks.json', import.meta.url)));
const task = (id) => cfg.tasks.find((t) => t.id === id);
const FIRST = 'Raw model output before parsing (first 2,000 characters)', SECOND = 'After chaos (what the checks saw)';

async function ask(taskId, extra = {}, wrapFetch = (f) => f) {
  const state = newFakeState();
  const fake = wrapFetch(makeFakeFetch({ tasks: cfg.tasks, warmupQuestion: cfg.warmup.question, state }));
  const real = globalThis.fetch; globalThis.fetch = fake;
  try { return await askVerified({ modelId: 'claude-haiku-5-5', key: 'k', lines, question: task(taskId).question, timeoutMs: 2000, idleMs: 1000, ...extra }); }
  finally { globalThis.fetch = real; }
}

test('chaos OFF: a reply that failed the truth check shows its real text in ONE box, on try 1 (a3 fails once on Haiku)', async () => {
  const r = await ask('a3');
  const h = r.history[0];
  assert.equal(h.ok, false); assert.equal(h.shapeOk, true); assert.equal(h.truthOk, false);
  assert.ok(h.text && h.text.length > 20, 'the history keeps the reply');
  assert.equal(h.original, undefined, 'original is only set when chaos changed the reply');
  const boxes = rawBoxes(h);
  assert.equal(boxes.length, 1); assert.equal(boxes[0].summary, FIRST);
  assert.notEqual(boxes[0].text, '(empty reply)'); assert.equal(boxes[0].text, h.text);
  assert.deepEqual(JSON.parse(boxes[0].text).citations.length, 1);
});

test('chaos OFF, both tries failed (b7 on Haiku): the box is filled on try 1 AND try 2', async () => {
  const r = await ask('b7');
  assert.equal(r.ok, false);
  const failed = attemptsToExplain(r.history); assert.equal(failed.length, 2);
  for (const h of failed) { const b = rawBoxes(h); assert.equal(b.length, 1); assert.ok(b[0].text.startsWith('{'), 'try ' + h.attempt + ' shows the reply'); assert.equal(b[0].text, h.text); }
});

test('chaos ON: box 1 = what the model really wrote, box 2 = the corrupted JSON the checks saw; the retry has ONE box', async () => {
  const r = await ask('a1', { transformFirstReply: makeChaosHook('past-end') });
  const h = r.history[0]; assert.equal(h.ok, false); assert.equal(typeof h.original, 'string');
  const boxes = rawBoxes(h);
  assert.equal(boxes.length, 2); assert.equal(boxes[0].summary, FIRST); assert.equal(boxes[1].summary, SECOND);
  assert.equal(boxes[0].text, h.original); assert.equal(boxes[1].text, h.text); assert.notEqual(boxes[0].text, boxes[1].text);
  assert.equal(JSON.parse(boxes[0].text).citations[0].start_seconds, task('a1') && JSON.parse(h.original).citations[0].start_seconds);
  assert.ok(JSON.parse(boxes[1].text).citations[0].start_seconds > JSON.parse(boxes[0].text).citations[0].start_seconds, 'second box has the corrupted time');
  assert.equal(rawBoxes(r.history[1]).length, 1);
});

test('chaos ON but the hook changed nothing (reply not JSON): still ONE box with the real text', () => {
  assert.equal(rawBoxes({ text: 'not json', original: undefined }).length, 1);
  assert.equal(rawBoxes({ text: 'not json', original: undefined })[0].text, 'not json');
});

test('a call that broke mid-stream: the box shows what had arrived; "(empty reply)" only when nothing arrived', async () => {
  // the fake's "hang" scenario: it streams the start of a reply and then goes quiet, so the idle timeout ends the call
  const saved = fake.SCENARIOS.haiku.a1; fake.SCENARIOS.haiku.a1 = 'hang';
  const run = async (wrap) => { try { await ask('a1', { idleMs: 300 }, wrap); } catch (e) { return e; } assert.fail('should have thrown'); };
  try {
    const e1 = await run();
    assert.equal(e1.code, 'TIMEOUT'); assert.ok(e1.history && e1.history.length, 'the error carries the history');
    const h = e1.history[0];
    assert.ok(h.callError, 'it is a call failure, not a failed check'); assert.ok(h.text.length > 0, 'what had arrived is kept');
    assert.equal(rawBoxes(h)[0].text, h.text); assert.notEqual(rawBoxes(h)[0].text, '(empty reply)');

    // nothing at all arrives: an open stream that never sends a byte
    const silent = () => async () => ({ ok: true, status: 200, headers: { get: () => null }, body: new ReadableStream({ start() { /* never sends, never closes */ } }) });
    const e2 = await run(silent);
    assert.equal(e2.history[0].text, ''); assert.equal(rawBoxes(e2.history[0])[0].text, '(empty reply)');
  } finally { fake.SCENARIOS.haiku.a1 = saved; }
});
