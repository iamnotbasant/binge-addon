// Binge Addon — v1.8.0 direct-HTTP rows visible (basant, 18 Dec 2026).
//
// PencariMovie (v1.7.9) probed 53 Hindi rows on Dangal yet never
// appeared live: early-return fired from fast torrent sources
// before any direct-HTTP source settled. Basant was told the
// trade-off and said "Karo add" — direct-link rows (PencariMovie /
// HdHub / PenguPlay) should show, list may be slightly slower.
// Early-return gains condition (d): ≥2 enabled direct sources
// settled (answered/failed/timed out; kept streams not required;
// two not one — HdHub always settles first and satisfied a ≥1 rule
// before PencariMovie answered, live-checked 18 Dec), waived down
// to however many direct sources are enabled.
//
// Covers: manifest 1.8.0/20/id; torrent-only quota does NOT fire
// while direct pending; fires once one direct settles (even empty
// /failed); fires with direct disabled; still waits Hindi < 8.
// Run: node tests/test-v180.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { earlyReturnReady } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

console.log('(0) manifest');
eq(MANIFEST.version, '1.9.2', 'manifest version 1.9.2');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs');

console.log('(1) direct-HTTP condition');
const hindiRow = () => ({ langs: new Set(['hindi']) });
const res = (name, rows) => ({ name, streams: rows, cam: [] });
const ALL = ['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet', 'hdhub', 'pencari', 'penguplay'];
const torrentQuota = [
  res('torrentio', Array.from({ length: 6 }, hindiRow)),
  res('meteor', Array.from({ length: 6 }, hindiRow)),
];
eq(earlyReturnReady(torrentQuota, ALL), false,
  'torrent quota met but direct sources pending → wait (PencariMovie gets its chance)');
eq(earlyReturnReady([...torrentQuota, res('hdhub', Array.from({ length: 4 }, hindiRow))], ALL), false,
  'only one direct settled (HdHub first, PencariMovie pending) → still wait');
eq(earlyReturnReady([...torrentQuota,
  res('hdhub', Array.from({ length: 4 }, hindiRow)),
  res('pencari', Array.from({ length: 4 }, hindiRow))], ALL), false,
  'v1.9.2: PenguPlay pending → wait (all direct must settle so CAM rows are not cut)');
eq(earlyReturnReady([...torrentQuota,
  res('hdhub', Array.from({ length: 4 }, hindiRow)),
  res('pencari', Array.from({ length: 4 }, hindiRow)),
  res('penguplay', Array.from({ length: 4 }, hindiRow))], ALL), true,
  'direct sources settled incl. PenguPlay → early-return');
eq(earlyReturnReady([...torrentQuota, res('hdhub', []), res('pencari', []), res('penguplay', [])], ALL), true,
  'direct settled empty/failed → early-return (dead direct cannot hang list)');
eq(earlyReturnReady([...torrentQuota, res('hdhub', [])],
  ['torrentio', 'meteor', 'hdhub']), true,
  'only one direct enabled and it settled → condition waived down to 1');
eq(earlyReturnReady(torrentQuota, ['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet']), true,
  'no direct source enabled → condition waived');
eq(earlyReturnReady([
  res('torrentio', Array.from({ length: 3 }, hindiRow)),
  res('pencari', Array.from({ length: 3 }, hindiRow)),
  res('hdhub', []),
], ALL), false, 'direct settled but Hindi clean < 8 → still wait');
eq(earlyReturnReady(torrentQuota), false,
  'no active list supplied → direct assumed enabled → wait');

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
