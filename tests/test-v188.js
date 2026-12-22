// Binge Addon v1.8.8 — search type-filter + creators + best-first score regression (basant, 22 Dec
// 2026: Fool Night showed TWICE, Movies row + Series row, after
// v1.8.3). TMDB lists Fool Night as both a movie entry and a tv
// entry sharing tt43613803; separate /search/movie + /search/tv each
// returned it. v1.8.4: one /search/multi, strict media_type filter,
// IMDb dedupe within + across types (series wins).
'use strict';

const { searchCatalogs } = require('../app/lib/search');
const { MANIFEST, catalogs } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

process.env.TMDB_API_KEY = 'fake-key-for-tests-only';

// Multi stub: Fool Night as movie AND tv (same tt), a person result,
// Dangal (movie), Dhindora (series), duplicate Dangal entry.
const RESULTS = [
  { id: 9001, media_type: 'movie', title: 'Fool Night', release_date: '2026-01-01', poster_path: '/fn-m.jpg', overview: 'movie entry' },
  { id: 326247, media_type: 'tv', name: 'Fool Night', first_air_date: '2026-01-01', poster_path: '/fn-s.jpg', overview: 'series entry' },
  { id: 7001, media_type: 'person', name: 'Some Actor', profile_path: '/a.jpg' },
  { id: 7002, media_type: 'movie', title: 'Dangal', release_date: '2016-12-23', poster_path: '/d.jpg', overview: 'wrestling' },
  { id: 7002, media_type: 'movie', title: 'Dangal', release_date: '2016-12-23', poster_path: '/d.jpg', overview: 'wrestling' },
  { id: 7003, media_type: 'tv', name: 'Dhindora', first_air_date: '2021-10-14', poster_path: '/dh.jpg', overview: 'comedy' },
];
const IMDB = { 9001: 'tt43613803', 326247: 'tt43613803', 7002: 'tt5074352', 7003: 'tt14650074' };
function stub(url) {
  if (url.includes('/search/multi')) {
    // page 2 empty so results are not doubled
    const page2 = url.includes('page=2');
    return Promise.resolve({ ok: true, json: async () => ({ results: page2 ? [] : RESULTS }) });
  }
  const m = url.match(/\/(movie|tv)\/(\d+)\/external_ids/);
  if (m) return Promise.resolve({ ok: true, json: async () => ({ imdb_id: IMDB[m[2]] }) });
  return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
}

(async () => {
  eq(MANIFEST.version, '1.8.8', 'manifest version 1.8.8');
  eq(catalogs().length, 20, '20 catalogs');
  const searchable = catalogs().filter((c) => Array.isArray(c.extra)
    && c.extra.some((e) => e.name === 'search'));
  eq(searchable.map((c) => c.id).sort().join(','),
    'trending-indian-movie,trending-indian-series',
    'search still declared on exactly 2 catalogs');

  const movie = (await searchCatalogs('movie', 'fool night', stub)).metas;
  check(!movie.some((m) => m.id === 'tt43613803'),
    `Fool Night NOT in movie search (got ${JSON.stringify(movie.map((m) => m.name))})`);
  eq(movie.filter((m) => m.id === 'tt5074352').length, 1, 'Dangal in movie search exactly once (deduped)');
  check(movie.every((m) => m.type === 'movie'), 'movie search all type=movie');

  const series = (await searchCatalogs('series', 'fool night', stub)).metas;
  eq(series.filter((m) => m.id === 'tt43613803').length, 1, 'Fool Night in series search exactly once');
  check(series.some((m) => m.id === 'tt14650074'), 'Dhindora in series search');
  check(series.every((m) => m.type === 'series'), 'series search all type=series');
  check(![...movie, ...series].some((m) => m.name === 'Some Actor'), 'person results dropped');


  // --- Creators/director/writer (v1.8.8) ---
  const { buildMetaFromTmdb } = require('../app/lib/meta');
  const fn = buildMetaFromTmdb('tt43613803', 'series', {
    name: 'Fool Night', first_air_date: '2026-01-01', genres: [{ name: 'Animation' }],
    created_by: [{ name: 'Kasumi Fukagawa' }],
    credits: { cast: [{ name: 'Koki Uchiyama' }], crew: [
      { job: 'Writer', name: 'Kasumi Fukagawa' }, { job: 'Director', name: 'Some Director' }] },
  });
  check(fn.director && fn.director.includes('Kasumi Fukagawa'), `series director includes creator (got ${fn.director})`);
  check(fn.director && fn.director.includes('Some Director'), 'series director includes crew Director');
  eq(fn.writer, 'Kasumi Fukagawa', 'writer from crew');
  const dg = buildMetaFromTmdb('tt5074352', 'movie', {
    title: 'Dangal', release_date: '2016-12-23', genres: [],
    credits: { cast: [], crew: [{ job: 'Director', name: 'Nitesh Tiwari' }, { job: 'Screenplay', name: 'Nitesh Tiwari' }] },
  });
  eq(dg.director, 'Nitesh Tiwari', 'movie director unchanged');
  eq(dg.writer, 'Nitesh Tiwari', 'movie writer from Screenplay');

  // --- Best-first score (v1.8.8) ---
  const { streamScore, compareWithProfile } = require('../app/lib/parse');
  const { DEFAULT_PROFILES, normalizeProfiles } = require('../app/lib/profiles');
  const mk = (o) => ({ langs: new Set(['hindi']), visual: ['BluRay'], resolution: 1080,
    size: { value: 2.7, unit: 'GB' }, seeders: null, displayTitle: 'Dangal (2016)', raw: {}, ...o });
  const direct = mk({ source: 'hdhub', raw: { url: 'https://pixeldrain.dev/x' } });
  const torrent = mk({ source: 'torrentio', seeders: 200, raw: { infoHash: 'a' } });
  const remux = mk({ source: 'torrentio', seeders: 500, size: { value: 32, unit: 'GB' }, visual: ['Remux'], raw: { infoHash: 'b' } });
  const desk = DEFAULT_PROFILES.desktop;
  check(streamScore(direct, desk) > streamScore(torrent, desk),
    `desktop: direct (${streamScore(direct, desk)}) beats torrent 200 seeds (${streamScore(torrent, desk)})`);
  check(streamScore(remux, desk) < streamScore(torrent, desk),
    `desktop: 32GB Remux (${streamScore(remux, desk)}) below efficient torrent`);
  check(compareWithProfile(direct, torrent, desk) < 0, 'comparator puts direct first on desktop');
  const phone = DEFAULT_PROFILES.phone;
  const direct720 = mk({ source: 'pencari', resolution: 720, size: { value: 900, unit: 'MB' }, visual: ['WEB-DL'], raw: { url: 'https://x/y' } });
  check(streamScore(direct720, phone) > streamScore(torrent, phone),
    `phone: 720 direct (${streamScore(direct720, phone)}) beats 1080 torrent (${streamScore(torrent, phone)})`);
  const tv = DEFAULT_PROFILES.tv;
  const torrent4k = mk({ source: 'torrentio', resolution: 2160, size: { value: 18, unit: 'GB' }, visual: ['Remux'], seeders: 300, raw: { infoHash: 'c' } });
  check(streamScore(torrent4k, tv) > streamScore(direct, tv),
    `TV: 4K Remux torrent (${streamScore(torrent4k, tv)}) beats 1080 direct (${streamScore(direct, tv)})`);
  // Hindi absolute: English direct never beats Hindi torrent
  const engDirect = mk({ source: 'hdhub', langs: new Set(['english']), raw: { url: 'https://pixeldrain.dev/z' } });
  check(compareWithProfile(torrent, engDirect, desk) < 0, 'Hindi torrent still above English direct');
  // Migration: pre-v4 stored keyOrder forced to score order
  const migrated = normalizeProfiles({ version: 3, profiles: { desktop: { keyOrder: ['language','host','resolution','source','sizeClass','tier','size','seeders'] } }, custom: {} });
  check(migrated.profiles.desktop.keyOrder.includes('score'), 'pre-v4 stored profile migrates to score keyOrder');


  // Fastest-first within direct: latency + bitrate fit
  const fast = mk({ source: 'penguplay', healthMs: 80, raw: { url: 'https://a/x' } });
  const slow = mk({ source: 'penguplay', healthMs: 780, raw: { url: 'https://b/x' } });
  check(streamScore(fast, desk) > streamScore(slow, desk),
    `fast host (${streamScore(fast, desk)}) beats slow host (${streamScore(slow, desk)})`);
  const fat = mk({ source: 'penguplay', size: { value: 40, unit: 'GB' }, raw: { url: 'https://c/x' } });
  check(streamScore(fat, desk) < streamScore(fast, desk),
    `oversized high-bitrate (${streamScore(fat, desk)}) penalised vs efficient (${streamScore(fast, desk)})`);

  console.log(fail === 0 ? '\nALL v1.8.8 TESTS PASSED' : `\n${fail} v1.8.8 TEST(S) FAILED`);
  process.exit(fail === 0 ? 0 : 1);
})();
