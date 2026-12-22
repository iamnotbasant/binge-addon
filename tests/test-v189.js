// Binge Addon v1.8.9 — cast photos via Nuvio app_extras (basant,
// 22 Dec 2026: Enrichment+Credits ON for a month, still initials).
// Nuvio addon protocol (nuvio.tv/docs/addon-protocol): photos go in
// meta.app_extras.cast/directors/writers {name, character, photo};
// v1.8.8 castMembers is Nuvio's internal model, dropped by parser.
'use strict';

const { buildMetaFromTmdb } = require('../app/lib/meta');
const { MANIFEST, catalogs } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

eq(MANIFEST.version, '1.9.6', 'manifest version 1.9.6');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs');

// Dangal (movie) stub
const dg = buildMetaFromTmdb('tt5074352', 'movie', {
  id: 360814, title: 'Dangal', release_date: '2016-12-23', genres: [],
  credits: {
    cast: [
      { name: 'Aamir Khan', character: 'Mahavir Singh Phogat', profile_path: '/aamir.jpg' },
      { name: 'No Photo Actor', character: 'Someone', profile_path: null },
    ],
    crew: [
      { job: 'Director', name: 'Nitesh Tiwari', profile_path: '/nitesh.jpg' },
      { job: 'Screenplay', name: 'Nitesh Tiwari', profile_path: '/nitesh.jpg' },
      { job: 'Writer', name: 'Nikhil Mehrotra', profile_path: null },
    ],
  },
});
check(dg.app_extras && Array.isArray(dg.app_extras.cast), 'Dangal app_extras.cast array');
eq(dg.app_extras.cast[0].name, 'Aamir Khan', 'cast[0] Aamir Khan');
eq(dg.app_extras.cast[0].character, 'Mahavir Singh Phogat', 'cast[0] character');
eq(dg.app_extras.cast[0].photo, 'https://image.tmdb.org/t/p/w185/aamir.jpg', 'cast[0] photo w185');
check(!('photo' in dg.app_extras.cast[1]), 'no TMDB photo -> photo key omitted, never invented');
eq(dg.app_extras.directors[0].name, 'Nitesh Tiwari', 'directors[0] Nitesh Tiwari');
eq(dg.app_extras.directors[0].photo, 'https://image.tmdb.org/t/p/w185/nitesh.jpg', 'director photo');
eq(dg.app_extras.writers.map((w) => w.name).join(','), 'Nitesh Tiwari,Nikhil Mehrotra', 'writers deduped names');
check(!('photo' in dg.app_extras.writers[1]), 'writer without photo -> key omitted');
eq(dg.cast[0], 'Aamir Khan', 'bare cast names kept');
eq(dg.moviedb_id, 360814, 'moviedb_id kept');

// Fool Night (series, aggregate_credits) stub
const fn = buildMetaFromTmdb('tt43613803', 'series', {
  id: 326247, name: 'Fool Night', first_air_date: '2026-01-01', genres: [],
  created_by: [{ name: 'Creator One', profile_path: '/creator.jpg' }],
  credits: { cast: [{ name: 'Koki Uchiyama', character: 'Toshiro', profile_path: '/koki.jpg' }], crew: [] },
  aggregate_credits: {
    cast: [{ name: 'Agg Actor', roles: [{ character: 'Agg Char' }], profile_path: '/agg.jpg' }],
    crew: [{ name: 'Jin Tanaka', profile_path: '/jin.jpg', jobs: [{ job: 'Writer' }] }],
  },
});
check(fn.app_extras && fn.app_extras.cast.length >= 1, 'Fool Night app_extras.cast present');
eq(fn.app_extras.cast[0].photo, 'https://image.tmdb.org/t/p/w185/koki.jpg', 'series cast photo');
eq(fn.app_extras.directors[0].name, 'Creator One', 'created_by in app_extras.directors');
eq(fn.app_extras.directors[0].photo, 'https://image.tmdb.org/t/p/w185/creator.jpg', 'creator photo');
eq(fn.app_extras.writers[0].name, 'Jin Tanaka', 'aggregate writer in app_extras.writers');
eq(fn.app_extras.writers[0].photo, 'https://image.tmdb.org/t/p/w185/jin.jpg', 'aggregate writer photo');

// Series with only aggregate cast (credits.cast empty) -> fallback
const aggOnly = buildMetaFromTmdb('tt0000000', 'series', {
  name: 'Agg Only', genres: [], credits: { cast: [], crew: [] },
  aggregate_credits: { cast: [{ name: 'Agg Actor', roles: [{ character: 'Agg Char' }], profile_path: '/agg.jpg' }], crew: [] },
});
eq(aggOnly.app_extras.cast[0].name, 'Agg Actor', 'aggregate cast fallback');
eq(aggOnly.app_extras.cast[0].character, 'Agg Char', 'aggregate character from roles[0]');

console.log(fail === 0 ? '\nALL v1.8.9 TESTS PASSED' : `\n${fail} v1.8.9 TEST(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
