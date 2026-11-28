// Search speed check. Run with: node tests/benchmark.js
// Times every query against the real list and against a list 50x larger.
const fs = require('fs');
const path = require('path');
const S = require('../search.js');

const source = fs.readFileSync(path.join(__dirname, '..', 'scratch.mit.edu.txt'), 'utf8');
const QUERIES = ['c', 'cl', 'clo', 'cloud', 'cloud c', 'cloud chat', '1', '1.1', 'remove the',
  'fourm polls', 'scratchers unshared projects', 'zzqxv', 'ban vpn', 'see inside', 'a'];

function bench(label, entries) {
  const t0 = process.hrtime.bigint();
  const index = S.buildIndex(entries);
  const tIndex = Number(process.hrtime.bigint() - t0) / 1e6;
  const rounds = 200;
  let worst = 0;
  const t1 = process.hrtime.bigint();
  for (let r = 0; r < rounds; r++) {
    for (const q of QUERIES) {
      const s = process.hrtime.bigint();
      S.search(index, q);
      const ms = Number(process.hrtime.bigint() - s) / 1e6;
      if (r > 0 && ms > worst) worst = ms;   // skip warm-up round
    }
  }
  const avg = Number(process.hrtime.bigint() - t1) / 1e6 / (rounds * QUERIES.length);
  console.log(label.padEnd(22) + entries.length.toString().padStart(5) + ' entries | index ' +
    tIndex.toFixed(1) + ' ms | avg query ' + avg.toFixed(3) + ' ms | worst ' + worst.toFixed(3) + ' ms');
}

bench('Real list', S.parseSuggestions(source));
const big = [];
for (let k = 0; k < 50; k++) for (const e of S.parseSuggestions(source)) big.push(Object.assign({}, e, { id: (k + 20) + '.' + e.id }));
bench('50x larger list', big);
