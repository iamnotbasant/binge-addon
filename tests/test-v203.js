// v2.0.3 — Antigravity diagnosis batch: cold stalls, payload trim,
// prewarm/cache. (Subtitles v2.0.0 work folded in same ship.)
'use strict';
const assert = require('assert');
const fs = require('fs');
const { MANIFEST } = require('../app/lib/manifest');
const { CC } = require('../app/lib/http-cache');
assert.strictEqual(MANIFEST.version, '2.0.3');
assert.strictEqual(MANIFEST.catalogs.length, 20);
assert.ok(CC.meta.includes('max-age=300') && CC.meta.includes('s-maxage=86400'));
const gh = fs.readFileSync(__dirname + '/../app/lib/github-store.js', 'utf8');
assert.ok(gh.includes('withTimeout(1500)'), 'github timeout 1500');
const search = fs.readFileSync(__dirname + '/../app/lib/search.js', 'utf8');
assert.ok(search.includes('Promise.race([lookupP'), 'search lookup race');
assert.ok(!search.includes('background: item.backdrop_path'), 'no search background');
const meta = fs.readFileSync(__dirname + '/../app/lib/meta.js', 'utf8');
assert.ok(meta.includes('castSrc.slice(0, 12)'), 'cast cap 12');
const parse = fs.readFileSync(__dirname + '/../app/lib/parse.js', 'utf8');
assert.ok(parse.includes('[...new Set(s.sources)].slice(0, 10)'), 'tracker cap');
console.log('test-v203 OK');
