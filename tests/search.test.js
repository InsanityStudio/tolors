// Run with: node --test   (from the repo root)
// No dependencies; uses Node's built-in test runner (Node 18+).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const S = require('../search.js');

const source = fs.readFileSync(path.join(__dirname, '..', 'scratch.mit.edu.txt'), 'utf8');
const entries = S.parseSuggestions(source);
const index = S.buildIndex(entries);
const ids = (q) => S.search(index, q).results.map((r) => r.entry.id);
const top = (q) => ids(q)[0];

/* ------------------------------ parser ------------------------------ */
test('parses every entry with a well-formed quote', () => {
  const headerCount = (source.slice(source.indexOf('THE REJECTED SUGGESTIONS'))
    .match(/\[b\]\d+\.\d+\s/g) || []).length;
  assert.ok(entries.length > 0);
  assert.equal(entries.length, headerCount);
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, 'IDs are unique');
  for (const e of entries) {
    assert.match(e.id, /^\d+\.\d+$/);
    assert.ok(e.title.length > 0, e.id + ' has a title');
    assert.ok(!/\[\/?(b|i|u|url|color|small)/i.test(e.title + e.text), e.id + ' has BBCode stripped');
    assert.ok(e.bbcode.startsWith('[quote=The Informal and Unofficial List of Rejected Suggestions][b]' + e.id + ' '));
    assert.ok(e.bbcode.endsWith('[/quote]'));
    assert.ok(!/\[big\]\[b\]\[u\]/.test(e.bbcode), e.id + ' quote does not leak the next section header');
  }
});

test('returns nothing when the list marker is missing', () => {
  assert.deepEqual(S.parseSuggestions('no list here'), []);
});

/* ----------------------- entry number queries ----------------------- */
// The original quoter's ID tiers: exact, starts with, contains (list order).
function oldIdOrder(q) {
  const t = [[], [], []];
  for (const e of entries) {
    if (e.id === q) t[0].push(e.id);
    else if (e.id.startsWith(q)) t[1].push(e.id);
    else if (e.id.includes(q)) t[2].push(e.id);
  }
  return t.flat();
}

test('entry number queries keep the original ID order', () => {
  const queries = ['1', '2', '10', '11', '1.', '2.', '1.1', '3.2', '10.1', '10.10', '11.3', '.1', '9.9'];
  for (const e of entries) queries.push(e.id);
  for (const q of queries) {
    const got = ids(q);
    const want = oldIdOrder(q.replace(/^\./, '.'));
    if (/^\d/.test(q)) assert.deepEqual(got.slice(0, want.length), want, q);
  }
});

test('exact entry number is first and badged', () => {
  for (const e of entries) {
    const r = S.search(index, e.id).results[0];
    assert.equal(r.entry.id, e.id);
    assert.equal(r.badge, 'exact');
  }
  assert.equal(top('#3.2'), '3.2');
  assert.equal(top(' 3.2 '), '3.2');
});

/* --------------------------- text queries --------------------------- */
const GOLDEN = [
  // word order, plurals and word forms
  ['cloud chat', '3.1'],
  ['chat cloud', '3.1'],
  ['dislikes', '4.2'],
  ['dislike button', '4.2'],
  ['delete comment', '6.1'],
  ['censor remixes', '3.2'],
  ['change username', '9.1'],
  ['username change', '9.1'],
  ['private message', '8.1'],
  ['studio host', '5.5'],
  ['nested list', '1.6'],
  ['cloud list', '1.5'],
  // punctuation, quotes, hyphens
  ['short form', '3.8'],
  ['shortform', '3.8'],
  ['short-form', '3.8'],
  ['"see inside"', '4.1'],
  ['see inside', '4.1'],
  ['april fools', '10.9'],
  ['april fool\'s day', '10.9'],
  ['scratchers unshared projects', '3.6'],
  ['f4f', '7.1'],
  ['follow for follow', '7.1'],
  // prefixes while typing
  ['60 sec rule', '11.1'],
  ['remove 60 second rule', '11.1'],
  ['when stop sign', '1.2'],
  ['3d', '1.7'],
  ['c block', '1.9'],
  ['forever if', '1.9'],
  ['vpn', '9.10'],
  ['ai images', '3.7'],
  ['300 clone', '2.4'],
  // text beyond the preview paragraph
  ['matrices', '1.6'],
  ['cooldown', '11.1'],
  // typos
  ['fourm polls', '10.6'],
  ['colud lists', '1.5'],
  ['advertisments', '8.5'],
  // rare word wins in the closest-match fallback
  ['ban vpn', '9.10'],
  ['follow 4 follow', '7.1']
];

for (const [q, want] of GOLDEN) {
  test('"' + q + '" finds ' + want + ' first', () => {
    assert.equal(top(q), want, q + ' -> ' + ids(q).slice(0, 5).join(', '));
  });
}

test('every exact title finds its own entry first', () => {
  for (const e of entries) assert.equal(top(e.title), e.id, e.title);
});

test('every title finds its entry first with the words reversed', () => {
  for (const e of entries) {
    const rev = e.title.split(/\s+/).reverse().join(' ');
    assert.equal(top(rev), e.id, rev + ' -> ' + ids(rev).slice(0, 3).join(', '));
  }
});

test('every run of title words finds the entry', () => {
  for (const e of entries) {
    const words = e.title.split(/\s+/);
    for (let a = 0; a < words.length; a++) {
      for (let b = a + 1; b <= words.length; b++) {
        const q = words.slice(a, b).join(' ');
        if (S.tokenize(q).length === 0) continue;
        assert.ok(ids(q).includes(e.id), '"' + q + '" should include ' + e.id);
      }
    }
  }
});

test('every partly typed title word finds the entry', () => {
  for (const e of entries) {
    for (const w of S.tokenize(e.title)) {
      for (let n = 1; n <= w.length; n++) {
        const q = w.slice(0, n);
        assert.ok(ids(q).includes(e.id), '"' + q + '" should include ' + e.id);
      }
    }
  }
});

test('short words do not match inside other words', () => {
  // "ai" used to match "certain", "available", ...
  const r = ids('ai');
  assert.equal(r[0], '3.7');
  assert.ok(r.length <= 3, 'got ' + r.length + ' results');
});

test('every result contains every required word', () => {
  const r = S.search(index, 'cloud variables');
  assert.equal(r.partial, false);
  for (const { entry } of r.results) {
    const all = S.tokenize(entry.title + ' ' + entry.text + ' ' + entry.rest).map(S.stem);
    assert.ok(all.includes('cloud') && all.includes('variabl'), entry.id);
  }
});

test('nonsense finds nothing and filler-only queries still work', () => {
  assert.deepEqual(ids('zzqxv'), []);
  assert.deepEqual(ids('!!!'), []);
  assert.ok(ids('the').length > 0);
  assert.equal(S.search(index, 'zzqxv qqqzz').partial, false);
});

test('closest-match fallback is flagged', () => {
  const r = S.search(index, 'ban vpn');
  assert.equal(r.partial, true);
  assert.equal(S.search(index, 'cloud chat').partial, false);
});

test('empty query returns the whole list in order', () => {
  assert.deepEqual(ids(''), entries.map((e) => e.id));
  assert.deepEqual(ids('   '), entries.map((e) => e.id));
});

test('results are deterministic and unique', () => {
  for (const q of ['block', 'scratch team', 'remove', 'clo', 'forum']) {
    const a = ids(q);
    assert.deepEqual(a, ids(q));
    assert.equal(new Set(a).size, a.length);
  }
});

/* --------------------------- helpers ---------------------------- */
test('stem maps simple word forms together', () => {
  const same = [
    ['block', 'blocks'], ['censor', 'censoring'], ['censor', 'censored'], ['remove', 'removed'],
    ['remove', 'removing'], ['remix', 'remixes'], ['reply', 'replies'], ['ban', 'banned'],
    ['change', 'changing'], ['message', 'messaging'], ['username', 'usernames']
  ];
  for (const [a, b] of same) assert.equal(S.stem(a), S.stem(b), a + ' / ' + b);
  assert.equal(S.stem('class'), 'class');
  assert.equal(S.stem('1.4'), '1.4');
});

test('editDistance handles swaps and limits', () => {
  assert.equal(S.editDistance('fourm', 'forum', 1), 1);
  assert.equal(S.editDistance('colud', 'cloud', 1), 1);
  assert.equal(S.editDistance('abc', 'abc', 1), 0);
  assert.ok(S.editDistance('abcdef', 'uvwxyz', 1) > 1);
});

test('highlight escapes HTML and marks whole words', () => {
  const set = new Set(['see', 'inside']);
  assert.equal(S.highlight('Disable “See Inside”', set),
    'Disable “<mark class="search-highlight">See</mark> <mark class="search-highlight">Inside</mark>”');
  assert.equal(S.highlight('<b>a & b</b>', new Set()), '&lt;b&gt;a &amp; b&lt;/b&gt;');
  assert.equal(S.highlight('x <y> see', set), 'x &lt;y&gt; <mark class="search-highlight">see</mark>');
  assert.equal(S.highlight("Scratchers' projects", new Set(['scratchers'])),
    '<mark class="search-highlight">Scratchers\'</mark> projects');
});

test('hyphenated filler words still search', () => {
  // "to-do" is made only of filler words plus their joined form.
  assert.ok(Array.isArray(ids('to-do')));
  assert.ok(ids('of-the').length > 0);
  assert.equal(top('pop-up'), '8.7');
  assert.equal(top('popup'), '8.7');
});
