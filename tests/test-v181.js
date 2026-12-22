// Binge Addon — v1.8.1 Hindi Dubbed rows fix (basant, 19 Dec 2026).
//
// The v1.7.8 Hindi Dubbed movie+series rows shipped EMPTY in every
// rebuild: TMDB spoken_languages lists ORIGINAL production languages,
// so hasHindiDub alone kept 0 candidates. v1.8.1 makes the signal
// tiered (hindiDubTier): 0 = Hindi spoken listed, 1 = Indian-origin
// non-Hindi, 2 = other non-Hindi streaming flatrate in India;
// collectHindiDubbedRow fills the row tier-first, popularity order
// inside each tier. Nothing else changes (rank, other rows, format).
// Run: node tests/test-v181.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { hasHindiDub, hindiDubTier, collectHindiDubbedRow } =
  require('../app/scripts/build-catalogs');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

console.log('(0) manifest');
eq(MANIFEST.version, '1.9.0', 'manifest version 1.9.0');
eq(catalogs().length, 20, '20 catalogs');

console.log('(1) hindiDubTier classification');
eq(hindiDubTier({ original_language: 'te', spoken_languages: [{ iso_639_1: 'te' }, { iso_639_1: 'hi' }], origin_country: ['IN'] }), 0,
  'Hindi spoken listed = tier 0');
eq(hindiDubTier({ original_language: 'ta', spoken_languages: [{ iso_639_1: 'ta' }], origin_country: ['IN'] }), 1,
  'Indian-origin non-Hindi, no Hindi spoken = tier 1 (the v1.7.8 miss)');
eq(hindiDubTier({ original_language: 'en', spoken_languages: [{ iso_639_1: 'en' }], origin_country: ['US'] }), 2,
  'foreign non-Hindi = tier 2');
eq(hindiDubTier({ original_language: 'hi', spoken_languages: [{ iso_639_1: 'hi' }], origin_country: ['IN'] }), -1,
  'Hindi original = excluded');
eq(hindiDubTier(null), -1, 'null detail = excluded');
check(hasHindiDub({ original_language: 'ta', spoken_languages: [{ iso_639_1: 'ta' }] }) === false,
  'hasHindiDub unchanged (strict signal still strict)');

console.log('(2) collectHindiDubbedRow tiered fill (stubbed TMDB)');
// Discover page: mixed candidates in popularity order. Details keyed
// by tmdb id. Expect row order: tier0 first, then tier1, then tier2,
// popularity order preserved inside each tier; Hindi original and
// no-imdb titles dropped.
const items = [
  { id: 1, title: 'Foreign Hit', original_language: 'en', release_date: '2025-01-01' },
  { id: 2, title: 'Telugu Hit', original_language: 'te', release_date: '2025-02-01' },
  { id: 3, title: 'Proven Dub', original_language: 'ko', release_date: '2025-03-01' },
  { id: 4, title: 'Hindi Original', original_language: 'hi', release_date: '2025-04-01' },
  { id: 5, title: 'Tamil Hit', original_language: 'ta', release_date: '2025-05-01' },
  { id: 6, title: 'No Imdb', original_language: 'ml', release_date: '2025-06-01' },
];
const details = {
  1: { original_language: 'en', origin_country: ['US'], spoken_languages: [{ iso_639_1: 'en' }], external_ids: { imdb_id: 'tt0000001' } },
  2: { original_language: 'te', origin_country: ['IN'], spoken_languages: [{ iso_639_1: 'te' }], external_ids: { imdb_id: 'tt0000002' } },
  3: { original_language: 'ko', origin_country: ['KR'], spoken_languages: [{ iso_639_1: 'ko' }, { iso_639_1: 'hi' }], external_ids: { imdb_id: 'tt0000003' } },
  5: { original_language: 'ta', origin_country: ['IN'], spoken_languages: [{ iso_639_1: 'ta' }], external_ids: { imdb_id: 'tt0000005' } },
  6: { original_language: 'ml', origin_country: ['IN'], spoken_languages: [{ iso_639_1: 'ml' }], external_ids: {} },
};
const realFetch = global.fetch;
global.fetch = async (url) => {
  const u = new URL(url);
  let body;
  if (u.pathname === '/3/discover/movie') {
    body = { results: u.searchParams.get('page') === '1' ? items : [] };
  } else {
    const id = u.pathname.split('/').pop();
    body = details[id] || {};
  }
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
};

(async () => {
  const stats = { excludedNoImdb: 0, excludedTvShow: { total: 0, byReason: {}, names: [] } };
  const { metas, tiers } = await collectHindiDubbedRow(
    'movie', { sort_by: 'popularity.desc' }, 5, 'test-key', {}, new Map(), stats);
  global.fetch = realFetch;
  eq(metas.map((m) => m.name).join(','), 'Proven Dub,Telugu Hit,Tamil Hit,Foreign Hit',
    'row fills tier-first, popularity order inside tiers');
  eq(JSON.stringify(tiers), '[1,2,1]', 'tier counts reported');
  eq(metas.length, 4, 'Hindi original + no-imdb dropped, rest kept (row no longer empty)');
  eq(stats.excludedNoImdb, 1, 'no-imdb counted');

  console.log(fail ? `\n${fail} FAIL` : '\nALL PASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
