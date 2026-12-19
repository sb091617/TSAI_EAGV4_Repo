// Run with: node tests/search.test.js   (no install needed)
const assert = require('assert');
global.window = {};
require('../sidepanel/search.js');
const S = window.LLSearch;

const segs = [[0, 'Welcome to the lecture on the Transfomer'], [5, "architecture. It's a big deal, really."],
  [10, "Don't panic about attention heads"], [15, 'neural'], [20, 'networks are great']];
const idx = S.build(segs);
const hit = (q) => S.find(idx, q).map((m) => [m.t, idx.text.substr(m.pos, m.len)]);

assert.deepStrictEqual(hit('transformer')[0][0], 0, 'one typo in a 5+ letter word is found');
assert.deepStrictEqual(hit('TRANSFOMER'), [[0, 'Transfomer']], 'case-insensitive');
assert.deepStrictEqual(hit('transformer architecture'), [[0, 'Transfomer architecture']], 'phrase across two lines, mapped to first line');
assert.deepStrictEqual(hit('dont panic'), [[10, "Don't panic"]], 'punctuation ignored');
assert.deepStrictEqual(hit('neural networks'), [[15, 'neural networks']], 'phrase across lines');
assert.deepStrictEqual(hit('attenton heads'), [[10, 'attention heads']], 'typo inside a phrase');
assert.deepStrictEqual(hit('bg deal'), [], 'no typo allowed in words under 5 letters');
assert.deepStrictEqual(hit('nope'), []);
assert.deepStrictEqual(hit('...'), []);
assert.ok(S.within1('abcde', 'abdce'), 'swap counts as one typo');
assert.ok(!S.within1('abcde', 'abxye'), 'two typos rejected');

// typo budget: 5-7 letters -> 1 typo, 8+ letters -> 2 typos
assert.deepStrictEqual(hit('lectre'), [[0, 'lecture']], '6-letter word, 1 typo');
assert.deepStrictEqual(hit('lctre'), [], '5-letter word, 2 typos rejected');
assert.deepStrictEqual(hit('archtectre'), [[5, 'architecture']], '10-letter word, 2 typos');
assert.deepStrictEqual(hit('atentin'), [], '7-letter word, 2 typos rejected');
assert.ok(S.withinK('abcdefgh', 'abdcefhg', 2) && !S.withinK('abcdefgh', 'axcdxfgx', 2));

// exact matches are listed before typo matches, even when the typo is earlier
const idx2 = S.build([[0, 'the attenton mechanism'], [30, 'now attention is all you need']]);
const r2 = S.find(idx2, 'attention');
assert.deepStrictEqual(r2.map((m) => [m.t, m.fuzzy]), [[30, false], [0, true]], 'exact first, then fuzzy');

// speed on a 3-hour video (3,500 lines)
const big = [];
for (let i = 0; i < 3500; i++) big.push([i * 3, 'so the gradient descent algorithm updates the weights of the network at every step ' + i]);
const bi = S.build(big);
const t0 = performance.now();
const r = S.find(bi, 'gradiant descent');
const ms = performance.now() - t0;
assert.strictEqual(r.length, 3500);
assert.ok(ms < 100, 'fuzzy search over 3,500 lines took ' + ms + ' ms');
console.log('all search tests passed (fuzzy over 3,500 lines: ' + ms.toFixed(1) + ' ms)');
