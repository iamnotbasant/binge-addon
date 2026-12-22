// Binge Addon — v1.8.3 search/meta regression (basant, 22 Dec 2026).
// Video report: search "Fool Night" ~18 s skeleton; results under
// Trending Movies + Series; tapping the movie result opened "The
// House on Pine Street" (2015) after a ~43 s spinner.
// Root causes, reproduced live:
//  (1) All 20 catalogs declared `search` -> Nuvio fired 20 identical
//      live TMDB searches (result depends only on type+query).
//  (2) TMDB ids are per-type: tv 326247 = Fool Night (tt43613803),
//      movie 326247 = The House on Pine Street. The bundle id-map
//      stores tmdb:<id> -> tt... with NO type, and the meta handler
//      trusted the map hit for either type -> wrong film served.
//  (3) No timeouts on meta/search upstream fetches -> a hung call
//      hangs the request.
// Fixes: search extra on 1 movie + 1 series catalog; search cache +
// in-flight dedupe; meta detail IMDb-id verification with fallthrough
// to /find then Cinemeta; 4 s timeouts on every upstream hop.
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { resolveMeta } = require('../app/lib/meta-fetch');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(JSON.stringify(got) === JSON.stringify(want),
  `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

console.log('=== 1. Manifest ===');
eq(MANIFEST.version, '1.9.6', 'manifest version 1.9.6');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs');
eq(catalogs().filter((c) => c.extra).map((c) => c.id).sort(),
  ['trending-indian-movie', 'trending-indian-series'],
  'search extra only on 1 movie + 1 series catalog');

console.log('=== 2. Wrong-type meta guard (Fool Night case) ===');
const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
let sawTimeoutSignal = false;
function stubFetch(url, opts) {
  if (opts && opts.signal) sawTimeoutSignal = true;
  const u = String(url);
  // TMDB movie 326247 = The House on Pine Street (different IMDb id)
  if (u.includes('/3/movie/326247')) {
    return Promise.resolve(jsonRes({
      id: 326247, title: 'The House on Pine Street', imdb_id: 'tt3847644',
      release_date: '2015-01-01', runtime: 111, genres: [{ name: 'Horror' }],
      credits: { cast: [], crew: [] }, images: { logos: [] },
    }));
  }
  // TMDB tv 326247 = Fool Night (the requested tt id)
  if (u.includes('/3/tv/326247')) {
    return Promise.resolve(jsonRes({
      id: 326247, name: 'Fool Night', first_air_date: '2026-01-01',
      episode_run_time: [25], genres: [{ name: 'Animation' }],
      external_ids: { imdb_id: 'tt43613803' },
      seasons: [{ season_number: 1, episode_count: 2 }],
      credits: { cast: [], crew: [] }, images: { logos: [] },
    }));
  }
  if (u.includes('/3/find/tt43613803')) {
    return Promise.resolve(jsonRes({ movie_results: [], tv_results: [{ id: 326247 }] }));
  }
  if (u.includes('cinemeta') && u.includes('/meta/movie/tt43613803')) {
    return Promise.resolve(jsonRes({ meta: {
      name: 'Fool Night', type: 'movie', releaseInfo: '2026', year: '2026',
      genres: ['Animation'], cast: [], runtime: '111 min',
    } }));
  }
  return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
}
const mapFoolNight = async (tt) => (tt === 'tt43613803' ? '326247' : null);

(async () => {
  const asMovie = await resolveMeta('tt43613803', 'movie',
    { key: 'test', fetchFn: stubFetch, tmdbIdForImdb: mapFoolNight });
  check(asMovie.meta && asMovie.meta.name === 'Fool Night',
    `movie request for series title -> Fool Night, NOT House on Pine Street (got ${asMovie.meta && asMovie.meta.name})`);
  eq(asMovie.via, 'cinemeta', 'mismatched map candidate rejected, Cinemeta served');

  const asSeries = await resolveMeta('tt43613803', 'series',
    { key: 'test', fetchFn: stubFetch, tmdbIdForImdb: mapFoolNight });
  check(asSeries.meta && asSeries.meta.name === 'Fool Night', 'series request -> Fool Night');
  eq(asSeries.via, 'map', 'matching map candidate still fast-paths');
  check(asSeries.meta && Array.isArray(asSeries.meta.videos) && asSeries.meta.videos.length === 2,
    'series videos present');

  check(sawTimeoutSignal, 'upstream fetches carry an AbortSignal timeout');

  console.log(fail ? `\n${fail} FAIL` : '\nALL PASS');
  process.exit(fail ? 1 : 0);
})();
