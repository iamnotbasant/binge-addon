// Binge Addon — v1.7.1 speed (basant, 17 Dec 2026).
//
// "yeh bahut load le raha hai, addon... movies ki details ko load
// hone ke liye" — detail page sat on a black spinner. Measured:
// meta ~0.65 s warm (edge-cached 24 h), but the function ran in
// iad1 (US East) and stream lists (~4 s four-source fan-out, no
// cache) re-ran on every open. Fixes: vercel.json regions bom1
// (Mumbai), stream responses cacheMaxAge 240 + staleRevalidate 600
// (empty lists 60 s).
//
// Covers: manifest 1.7.1; vercel.json regions bom1 + crons intact;
// stream handler cache fields present in source.
// Run: node tests/test-v171.js (exit 0 = all pass)
'use strict';

const fs = require('fs');
const path = require('path');
const { MANIFEST, catalogs } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

console.log('(0) manifest');
eq(MANIFEST.version, '2.0.3', 'manifest version 1.9.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

console.log('(1) function region Mumbai');
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'vercel.json'), 'utf8'));
eq(JSON.stringify(vercel.regions), JSON.stringify(['bom1']), 'regions = [bom1]');
eq(vercel.crons.length, 3, '3 rebuild crons intact');
check(!!vercel.functions['api/index.js'], 'api/index.js function config intact');

console.log('(2) stream cache fields');
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'index.js'), 'utf8');
check(indexSrc.includes('cacheMaxAge: 240, staleRevalidate: 600'),
  'non-empty stream list caches 240 s + staleRevalidate 600');
check(indexSrc.includes('cacheMaxAge: 60, staleRevalidate: 120, staleError: 120'),
  'empty stream list caches 60 s + SWR 120 (v1.9.9)');

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
