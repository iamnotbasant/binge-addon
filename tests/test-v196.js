// Binge Addon v1.9.6 — speed fix (basant video 22 Dec 2026:
// "Finding streams" ~16 s, #1 PenguPlay "Starting stream..."
// stuck 20 s+; cast photos OK). Root causes measured live:
// Blob store 403 ~1.3 s/read sequential config+profiles, v1.9.2
// all-direct-settled wait, PenguPlay top row 8 s then HTTP 428.
'use strict';

const { compareWithProfile } = require('../app/lib/parse');
const { earlyReturnReady, healthCheckDemote } = require('../app/lib/sources');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { MANIFEST } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);

eq(MANIFEST.version, '1.9.6', 'manifest version 1.9.6');
eq(MANIFEST.catalogs.length, 20, '20 catalogs');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');

// --- early-return: >=2 direct + quota, HdHub wait capped ---
const hindiRows = (n) => Array.from({ length: n }, () => ({ langs: new Set(['hindi']) }));
const active = ['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet', 'hdhub', 'pencari', 'penguplay'];
const twoDirect = [
  { name: 'penguplay', streams: hindiRows(5) },
  { name: 'pencari', streams: hindiRows(5) },
];
check(!earlyReturnReady(twoDirect, active, 1000), 'quota met but HdHub pending <2.2s: wait');
check(earlyReturnReady(twoDirect, active, 3000), 'quota met, HdHub wait expired: fire (slowest direct no longer gates)');
const withHdhub = [...twoDirect, { name: 'hdhub', streams: hindiRows(1) }];
check(earlyReturnReady(withHdhub, active, 1000), 'HdHub settled + quota: fire immediately');
check(!earlyReturnReady([{ name: 'penguplay', streams: hindiRows(9) }], active, 3000),
  'only 1 direct settled: no fire');

// --- health: 428 dead, timeout slowStart ---
(async () => {
  const mk = (source, url) => ({
    source, displayTitle: 'X (2026)', langs: new Set(['hindi']),
    resolution: 1080, size: '2 GB', visual: [], raw: { url },
  });
  const rows = [mk('penguplay', 'https://x.test/a'), mk('hdhub', 'https://x.test/b'), mk('pencari', 'https://x.test/c')];
  const fetchFn = async (url, opts) => {
    if (url.endsWith('/a')) return { status: 428, body: null };
    if (url.endsWith('/b')) return { status: 206, body: null };
    // never answers; reject when the probe budget aborts (like fetch)
    return new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('AbortError')));
    });
  };
  const out = await healthCheckDemote(rows, { fetchFn, budgetMs: 300 });
  eq(out.demoted, 1, 'HTTP 428 row demoted as dead');
  check(rows[0].healthDead === true, '428 marked healthDead');
  check(rows[2].slowStart === true, 'no-answer probe marked slowStart');
  check(!rows[1].healthDead && !rows[1].slowStart, '206 row untouched');

  // --- slowStart score penalty: responsive row beats slow row ---
  const slow = { ...mk('penguplay', 'https://x.test/s'), slowStart: true, healthMs: 1200 };
  const fast = { ...mk('hdhub', 'https://x.test/f'), healthMs: 150 };
  check(compareWithProfile(fast, slow, DEFAULT_PROFILES.desktop) < 0,
    'responsive direct row ranks above slowStart row');

  // --- HdHub first within CAM, latest version within HdHub ---
  const cam = (source, v) => ({
    ...mk(source, `https://x.test/${source}${v}`), isCam: true, camKind: 'HDTC', camRank: 1, printVersion: v,
  });
  const pencariV3 = cam('pencari', 3);
  const hdhubV2 = cam('hdhub', 2);
  const hdhubV3 = cam('hdhub', 3);
  check(compareWithProfile(hdhubV2, pencariV3, DEFAULT_PROFILES.desktop) < 0,
    'HdHub CAM above PencariMovie CAM');
  check(compareWithProfile(hdhubV3, hdhubV2, DEFAULT_PROFILES.desktop) < 0,
    'within HdHub CAM: Version 3 above Version 2');

  console.log(fail === 0 ? '\nALL v1.9.6 TESTS PASSED' : `\n${fail} v1.9.6 TEST(S) FAILED`);
  process.exit(fail ? 1 : 0);
})();
