// Binge Addon v1.9.0 — best direct stream #1 regardless of source
// (basant reversal 22 Dec 2026 15:04: "PenguPlay must NOT always
// be top"). No source blocks within direct; pure score across
// HdHub/PenguPlay/PencariMovie; torrent last as a class; Hindi
// absolute. Castle NOT added (premium-gated, not shipped).
'use strict';

const { streamScore, compareWithProfile } = require('../app/lib/parse');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { earlyReturnReady } = require('../app/lib/sources');
const { MANIFEST } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

eq(MANIFEST.version, '2.0.3', 'manifest version 1.9.9');
const desk = DEFAULT_PROFILES.desktop;
const mk = (o) => ({ langs: new Set(['hindi']), visual: ['WEB-DL'], resolution: 1080,
  size: { value: 2.7, unit: 'GB' }, seeders: null, displayTitle: 'Dangal (2016)', raw: { url: 'https://x/y' }, ...o });

// HdHub beats PenguPlay when its row is better (fast probe, efficient)
const hdhubBest = mk({ source: 'hdhub', healthMs: 60, size: { value: 1.8, unit: 'GB' } });
const penguSlow = mk({ source: 'penguplay', healthMs: 900, size: { value: 4.8, unit: 'GB' }, visual: ['HDRip'] });
check(streamScore(hdhubBest, desk) > streamScore(penguSlow, desk),
  `HdHub best (${streamScore(hdhubBest, desk)}) beats PenguPlay slow (${streamScore(penguSlow, desk)})`);
check(compareWithProfile(hdhubBest, penguSlow, desk) < 0, 'comparator: HdHub #1 over PenguPlay');

// And vice versa
const penguBest = mk({ source: 'penguplay', healthMs: 50, size: { value: 1.9, unit: 'GB' } });
const hdhubSlow = mk({ source: 'hdhub', healthMs: 850, size: { value: 4.9, unit: 'GB' }, visual: ['HDRip'] });
check(compareWithProfile(penguBest, hdhubSlow, desk) < 0, 'comparator: PenguPlay #1 when its row is best');

// Identical rows: source name alone must not decide (equal score)
const sameH = mk({ source: 'hdhub' });
const sameP = mk({ source: 'penguplay' });
const sameC = mk({ source: 'pencari' });
eq(streamScore(sameH, desk), streamScore(sameP, desk), 'identical HdHub/PenguPlay rows equal score');
eq(streamScore(sameP, desk), streamScore(sameC, desk), 'identical PenguPlay/PencariMovie rows equal score');

// Torrent still last as a class, Hindi absolute
const torrent = mk({ source: 'torrentio', seeders: 500, raw: { infoHash: 'a' } });
check(compareWithProfile(penguSlow, torrent, desk) < 0, 'weakest direct still above torrent (torrent last)');
const engDirect = mk({ source: 'hdhub', langs: new Set(['english']) });
check(compareWithProfile(torrent, engDirect, desk) < 0, 'Hindi torrent above English direct');

// Early-return (v1.9.2): ALL direct sources must settle so CAM
// rows from a slow direct source are not cut; quota alone with
// PenguPlay pending no longer fires.
const hindiRows = (n) => Array.from({ length: n }, () => ({ langs: new Set(['hindi']) }));
const collected = [
  { name: 'hdhub', streams: hindiRows(5) },
  { name: 'pencari', streams: hindiRows(5) },
];
check(earlyReturnReady(collected, ['torrentio', 'hdhub', 'pencari', 'penguplay']) === true,
  'v1.9.6: early-return fires at >=2 direct settled + quota (HdHub in, PenguPlay pending)');
check(earlyReturnReady([...collected, { name: 'penguplay', streams: hindiRows(1) }],
  ['torrentio', 'hdhub', 'pencari', 'penguplay']) === true,
  'v1.9.2: early-return fires once every direct source settled + quota met');

console.log(fail === 0 ? '\nALL v1.9.0 TESTS PASSED' : `\n${fail} v1.9.0 TEST(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
