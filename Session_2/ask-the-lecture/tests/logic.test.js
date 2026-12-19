// Run with: node tests/logic.test.js
const assert = require('assert');
const L = require('../sidepanel/logic.js');
const DAY = L.DAY;

// time + links
assert.strictEqual(L.fmtTime(754), '12:34');
assert.strictEqual(L.fmtTime(3725), '1:02:05');
assert.strictEqual(L.ytLink('abc', 754.9), 'https://www.youtube.com/watch?v=abc&t=754s');
assert.strictEqual(L.ytLink('abc', 0), 'https://www.youtube.com/watch?v=abc');

// greeting
assert.strictEqual(L.greeting(9, ''), 'Good morning');
assert.strictEqual(L.greeting(15, 'Sam'), 'Good afternoon, Sam');
assert.strictEqual(L.greeting(21, 'Sam'), 'Good evening, Sam');

// Struggle Spotter: windows rewatched 3+ times are merged into ranges
const r = L.struggleRanges({ 24: 3, 25: 4, 26: 3, 27: 2, 40: 5 });
assert.deepStrictEqual(r.map((x) => [x.start, x.end]), [[720, 810], [1200, 1230]]);
assert.strictEqual(L.fmtTime(r[0].start) + '–' + L.fmtTime(r[0].end), '12:00–13:30');
assert.deepStrictEqual(L.struggleRanges({ 1: 2, 2: 2 }), []);
assert.ok(L.rangeHandled(r[0], [25]) && !L.rangeHandled(r[1], [25]));

// Smart Revisit: only 1/3/7 day-old notes, one card, respects done + snooze
const now = 100 * DAY;
const mk = (id, ageDays, text = 'idea') => ({ id, t: 60, text, created: now - ageDays * DAY - 1000 });
const notesBy = { v1: [mk('a', 0), mk('b', 3, 'gradient'), mk('c', 5)], v2: [mk('d', 1), mk('e', 7)] };
let pick = L.pickRevisit(notesBy, {}, now);
assert.strictEqual(pick.note.id, 'e', 'oldest eligible note wins (7 days)');
assert.strictEqual(pick.days, 7);
pick = L.pickRevisit(notesBy, { e: { handled: [7] } }, now);
assert.strictEqual(pick.note.id, 'b', 'done notes are skipped');
pick = L.pickRevisit(notesBy, { e: { handled: [7] }, b: { until: now + DAY } }, now);
assert.strictEqual(pick.note.id, 'd', 'snoozed notes are skipped');
assert.strictEqual(L.pickRevisit({ v: [mk('x', 0), mk('y', 5)] }, {}, now), null, 'nothing 0 or 5 days old');

// Lecture Memory: keep the newest 30, stay under the byte budget
let index = [];
const evicted = [];
for (let i = 0; i < 35; i++) {
  const plan = L.planCache(index, { id: 'v' + i, size: 1000, saved: i }, 30, 4000000);
  index = plan.index; evicted.push(...plan.evict);
}
assert.strictEqual(index.length, 30);
assert.deepStrictEqual(evicted, ['v0', 'v1', 'v2', 'v3', 'v4'], 'oldest are evicted first');
assert.strictEqual(index[0].id, 'v34');
const big = L.planCache([{ id: 'b', size: 1500000, saved: 2 }, { id: 'a', size: 1500000, saved: 1 }], { id: 'c', size: 1500000, saved: 3 }, 30, 4000000);
assert.deepStrictEqual(big.evict, ['a'], 'byte budget evicts too');
assert.deepStrictEqual(L.planCache([{ id: 'a', size: 10, saved: 1 }], { id: 'a', size: 20, saved: 2 }, 30, 1e6).index, [{ id: 'a', size: 20, saved: 2 }], 're-saving replaces, not duplicates');

// Welcome back: 5+ min videos, 20 s minimum, under 90%, within 7 days, newest first
const rec = (id, t, dur, ageDays) => ({ id, title: id, t, dur, ts: now - ageDays * DAY });
const un = L.unfinishedList({
  ok1: rec('ok1', 600, 3600, 1), ok2: rec('ok2', 100, 600, 0.1), short: rec('short', 100, 299, 0), tiny: rec('tiny', 10, 3600, 0),
  nearEnd: rec('nearEnd', 3300, 3600, 0), old: rec('old', 600, 3600, 8), edge: rec('edge', 540, 600, 0) }, now);
assert.deepStrictEqual(un.map((r) => r.id), ['ok2', 'ok1'], 'only unfinished 5+ min videos from the last 7 days, newest first');
assert.deepStrictEqual(L.unfinishedList(null, now), []);

// Markdown export
const md = L.notesMarkdown('ID123', 'My [Great] Lecture', [{ id: '2', t: 754, text: 'second\nline two', created: 2 }, { id: '1', t: 5, text: 'first', created: 1 }]);
assert.ok(md.startsWith('# My \\[Great\\] Lecture'));
assert.ok(md.indexOf('[0:05](https://www.youtube.com/watch?v=ID123&t=5s) — first') < md.indexOf('[12:34](https://www.youtube.com/watch?v=ID123&t=754s) — second'), 'sorted by time');
assert.ok(md.includes('\n  line two'), 'multi-line notes stay inside their bullet');
assert.ok(L.allNotesMarkdown([{ id: 'a', title: 'A', notes: [mk('n', 0)] }]).includes('## A'));
assert.strictEqual(L.fileSafe('Why? <Transformers>: a talk'), 'Why-Transformers-a-talk');
console.log('all logic tests passed');
