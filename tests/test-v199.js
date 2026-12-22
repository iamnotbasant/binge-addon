// Binge Addon v1.9.9 — Antigravity speed-review batch (3 grouped
// changes): (A) explicit Cache-Control per route + bounded
// in-memory stream cache, (B) serial stalls removed (parallel
// config, search page-2 conditional + idmap reuse + caps, meta
// aggregate_credits series-only + 2.5 s timeout, lazy admin
// rebuild, dead castMembers removed), (C) CAM-only early exit +
// abort losing fetches + HEAD-refused host cache.
// Offline: stubbed fetch everywhere, no live calls.
'use strict';

const { MANIFEST } = require('../app/lib/manifest');
const { CC, cacheControlFor, cacheHeadersMiddleware } = require('../app/lib/http-cache');
const { createStreamCache } = require('../app/lib/stream-cache');
const { earlyReturnReady, fetchAllStreams, healthCheckDemote, clearHeadRefused, breakerState, HDHUB_WAIT_MS } = require('../app/lib/sources');
const { searchCatalogs, EXTERNAL_IDS_CAP } = require('../app/lib/search');
const { buildMetaFromTmdb } = require('../app/lib/meta');
const { fetchMetaForTmdbId, META_TIMEOUT_MS } = require('../app/lib/meta-fetch');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);

eq(MANIFEST.version, '2.0.3', 'manifest version 1.9.9');
eq(MANIFEST.catalogs.length, 20, '20 catalogs');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(HDHUB_WAIT_MS, 2200, 'HDHUB_WAIT stays 2200 (locked)');

// --- A1: Cache-Control policy ---
eq(cacheControlFor('/stream/movie/tt1.json', { streams: [{}] }),
  'public, max-age=240, s-maxage=300, stale-while-revalidate=600, stale-if-error=600',
  'stream non-empty header');
eq(cacheControlFor('/stream/movie/tt1.json', { streams: [] }),
  'public, max-age=60, s-maxage=60, stale-while-revalidate=120, stale-if-error=120',
  'stream empty header');
eq(cacheControlFor('/meta/movie/tt1.json', { meta: { id: 'tt1' } }), CC.meta, 'meta header 86400');
check(CC.meta.includes('max-age=300') && CC.meta.includes('s-maxage=86400') && CC.meta.includes('stale-while-revalidate=86400'),
  'meta max-age + SWR 86400');
eq(cacheControlFor('/catalog/movie/trending-indian-movie.json', { metas: [] }),
  'public, max-age=300, s-maxage=300, stale-while-revalidate=900, stale-if-error=900',
  'catalog header');
eq(cacheControlFor('/catalog/movie/trending-indian-movie/search=dangal.json', { metas: [{}] }),
  CC.catalog, 'search header = catalog header');
eq(cacheControlFor('/manifest.json', {}),
  'public, max-age=0, s-maxage=300, stale-while-revalidate=600, stale-if-error=600',
  'manifest header');
eq(cacheControlFor('/admin/api/config', {}), null, 'admin untouched');
eq(cacheControlFor('/health', {}), null, 'health untouched');

// Middleware wins over a header set by the handler/SDK before end.
{
  const headers = {};
  const req = { url: '/stream/movie/tt1.json' };
  const res = {
    statusCode: 200, headersSent: false,
    setHeader(k, v) { headers[k] = v; },
    end(chunk) { this.body = chunk; },
  };
  cacheHeadersMiddleware(req, res, () => {});
  res.setHeader('Cache-Control', 'max-age=240, public'); // SDK-style
  res.end(JSON.stringify({ streams: [{ name: 'x' }] }));
  eq(headers['Cache-Control'], CC.stream, 'middleware overrides SDK Cache-Control at res.end');
}

// --- C1: CAM-only early exit (pure) ---
const hindiCam = (n) => Array.from({ length: n }, () => ({ langs: new Set(['hindi']), isCam: true }));
const hindiClean = (n) => Array.from({ length: n }, () => ({ langs: new Set(['hindi']) }));
const active = ['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet', 'hdhub', 'pencari', 'penguplay'];
check(earlyReturnReady([
  { name: 'hdhub', streams: [], cam: hindiCam(2) },
  { name: 'pencari', streams: [], cam: hindiCam(1) },
], active, 1000), 'CAM-only: hdhub settled + >=2 direct + Hindi CAM -> fire');
check(!earlyReturnReady([
  { name: 'pencari', streams: [], cam: hindiCam(2) },
  { name: 'penguplay', streams: [], cam: hindiCam(1) },
], active, 1000), 'CAM-only: HdHub pending <2.2s -> wait (visibility locked)');
check(earlyReturnReady([
  { name: 'hdhub', streams: [], cam: hindiCam(1) },
  { name: 'pencari', streams: [], cam: [] },
  { name: 'penguplay', streams: [], cam: [] },
], active, 500), 'CAM-only: all direct settled -> fire');
check(!earlyReturnReady([
  { name: 'hdhub', streams: hindiClean(2), cam: hindiCam(2) },
  { name: 'pencari', streams: [], cam: hindiCam(1) },
], active, 1000), 'clean Hindi present but quota unmet -> CAM path does not fire');
check(!earlyReturnReady([
  { name: 'hdhub', streams: [], cam: [{ langs: new Set(['english']), isCam: true }] },
  { name: 'pencari', streams: [], cam: [] },
], active, 1000), 'English-only CAM -> no fire (Hindi absolute)');

(async () => {
  // --- A2: in-memory stream cache hit / stale / bound ---
  {
    let t = 1000000;
    const cache = createStreamCache({ max: 3, now: () => t });
    let computes = 0;
    const compute = async () => { computes++; return [{ name: `s${computes}` }]; };
    const a = await cache.get('desktop:movie:tt1', compute);
    eq(a.cache, 'miss', 'stream cache first = miss');
    const b = await cache.get('desktop:movie:tt1', compute);
    eq(b.cache, 'hit', 'stream cache second = hit');
    eq(computes, 1, 'hit does not recompute');
    t += 241 * 1000; // past fresh, inside stale window
    const c = await cache.get('desktop:movie:tt1', compute);
    eq(c.cache, 'stale', 'past 240s = stale serve');
    eq(c.streams[0].name, 's1', 'stale serves old list instantly');
    await new Promise((r) => setTimeout(r, 10)); // background refresh lands
    const d = await cache.get('desktop:movie:tt1', compute);
    eq(d.cache, 'hit', 'background refresh re-freshens');
    eq(d.streams[0].name, 's2', 'refreshed list served');
    // bound: max 3 entries
    await cache.get('k2', compute); await cache.get('k3', compute); await cache.get('k4', compute);
    eq(cache.size(), 3, 'cache bounded at max entries');
    // empty: fresh-only 60 s, no stale serve
    let emptyComputes = 0;
    const emptyCompute = async () => { emptyComputes++; return []; };
    await cache.get('empty', emptyCompute);
    t += 61 * 1000;
    const e = await cache.get('empty', emptyCompute);
    eq(e.cache, 'miss', 'empty list expires after 60s (no stale)');
    eq(emptyComputes, 2, 'empty recomputed');
  }

  // --- B1: search page logic (stub) ---
  process.env.TMDB_API_KEY = process.env.TMDB_API_KEY || 'test-key';
  const mkStub = (pages, imdbFor) => {
    const seen = [];
    const fn = async (url) => {
      seen.push(url);
      if (url.includes('/search/multi')) {
        const p = /page=(\d)/.exec(url)[1];
        return { ok: true, json: async () => ({ results: pages[p] || [] }) };
      }
      const m = /\/(movie|tv)\/(\d+)\/external_ids/.exec(url);
      if (m) return { ok: true, json: async () => ({ imdb_id: imdbFor(m[2]) }) };
      return { ok: false, status: 404, json: async () => ({}) };
    };
    fn.seen = seen;
    return fn;
  };
  const movieItems = (from, n) => Array.from({ length: n }, (_, i) => ({
    id: from + i, media_type: 'movie', title: `Film ${from + i}`,
    release_date: '2024-01-01', poster_path: '/p.jpg', overview: 'x',
  }));
  {
    // Page 1 rich (>=12 filtered): page 2 never fetched; cap 20.
    const stub = mkStub({ 1: movieItems(1000, 25), 2: movieItems(2000, 20) },
      (id) => `tt${1000000 + Number(id)}`);
    const { metas } = await searchCatalogs('movie', 'rich', stub, { idLookup: null });
    check(!stub.seen.some((u) => u.includes('page=2')), 'page1 >=12 filtered -> no page 2 fetch');
    eq(stub.seen.filter((u) => u.includes('external_ids')).length, EXTERNAL_IDS_CAP,
      'external_ids capped at top 20');
    eq(metas.length, 20, 'rich search returns 20 metas');
  }
  {
    // Page 1 thin (<12): page 2 fetched.
    const stub = mkStub({ 1: movieItems(3000, 5), 2: movieItems(4000, 5) },
      (id) => `tt${1000000 + Number(id)}`);
    const { metas } = await searchCatalogs('movie', 'thin', stub, { idLookup: null });
    check(stub.seen.some((u) => u.includes('page=2')), 'page1 <12 filtered -> page 2 fetched');
    eq(metas.length, 10, 'thin search merges both pages');
  }
  {
    // Bundle idmap reuse: type-verified hit skips external_ids;
    // cross-type collision falls through to external_ids.
    const items = [
      { id: 501, media_type: 'movie', title: 'Known Film', release_date: '2024-01-01', poster_path: '/p.jpg' },
      { id: 502, media_type: 'movie', title: 'Collision Film', release_date: '2024-01-01', poster_path: '/p.jpg' },
    ];
    const stub = mkStub({ 1: items, 2: [] }, () => 'tt9999999');
    const idLookup = {
      idmap: { 'tmdb:501': 'tt5010001', 'tmdb:502': 'tt5020002' },
      ttByType: { movie: new Set(['tt5010001']), series: new Set(['tt5020002']) },
    };
    const { metas } = await searchCatalogs('movie', 'known', stub, { idLookup });
    eq(metas[0].id, 'tt5010001', 'idmap hit used for catalogued movie');
    check(!stub.seen.some((u) => u.includes('/movie/501/external_ids')),
      'idmap hit skips external_ids');
    check(stub.seen.some((u) => u.includes('/movie/502/external_ids')),
      'cross-type idmap collision -> external_ids fallback');
    eq(metas[1].id, 'tt9999999', 'collision item resolved via external_ids');
  }

  // --- B2: meta aggregate_credits series-only + timeout + castMembers gone ---
  eq(META_TIMEOUT_MS, 2500, 'META_TIMEOUT 2500');
  {
    const urls = [];
    const stub = async (url) => {
      urls.push(url);
      return {
        ok: true,
        json: async () => ({
          id: 42, title: 'Film', name: 'Film', imdb_id: 'tt0000042',
          external_ids: { imdb_id: 'tt0000042' },
          credits: { cast: [{ name: 'A', character: 'X', profile_path: '/a.jpg' }], crew: [] },
          genres: [], seasons: [],
        }),
      };
    };
    const movieMeta = await fetchMetaForTmdbId('tt0000042', 'movie', 42, 'k', stub);
    check(!urls[0].includes('aggregate_credits'), 'movie meta: no aggregate_credits append');
    check(movieMeta && !('castMembers' in movieMeta), 'castMembers absent from meta payload');
    check(movieMeta.app_extras && movieMeta.app_extras.cast[0].photo,
      'app_extras cast photo still present');
    await fetchMetaForTmdbId('tt0000042', 'series', 42, 'k', stub);
    check(urls[1].includes('aggregate_credits'), 'series meta: aggregate_credits kept');
    const direct = buildMetaFromTmdb('tt1', 'movie', {
      id: 1, title: 'T', credits: { cast: [{ name: 'B', profile_path: '/b.jpg' }], crew: [] }, genres: [],
    });
    check(!('castMembers' in direct), 'buildMetaFromTmdb: no castMembers key');
  }

  // --- C2: CAM-only fan-out aborts losing fetches, no breaker hit ---
  {
    const realFetch = global.fetch;
    const camStream = {
      name: 'HdHub', title: 'New Film 2026 Hindi HDTC 1080p',
      url: 'https://example.test/film.mkv',
      behaviorHints: { filename: 'New.Film.2026.Hindi.HDTC.1080p.mkv' },
    };
    global.fetch = (url, opts) => {
      const u = String(url);
      if (u.includes('hdhub') || u.includes('pencarimovie')) {
        return Promise.resolve({
          status: 200,
          text: async () => JSON.stringify({ streams: [camStream] }),
        });
      }
      // Torrent sources hang until aborted.
      return new Promise((_, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
          });
        }
      });
    };
    try {
      const t0 = Date.now();
      const results = await fetchAllStreams('movie', 'tt0000001', {});
      const elapsed = Date.now() - t0;
      check(elapsed < 2000, `CAM-only fan-out returns early (${elapsed}ms, no deadline wait)`);
      const camRows = results.reduce((n, r) => n + (r.cam ? r.cam.length : 0), 0);
      check(camRows > 0, 'CAM rows collected from direct sources');
      check(!breakerState('torrentio') || breakerState('torrentio').failures === 0,
        'aborted torrent fetch not recorded as failure');
    } finally {
      global.fetch = realFetch;
    }
  }

  // --- C3: HEAD-refused host cache ---
  {
    clearHeadRefused();
    const methods = [];
    const fetchFn = async (url, opts) => {
      methods.push(opts.method);
      return { status: opts.method === 'HEAD' ? 405 : 206, body: null };
    };
    const row = () => ({
      source: 'hdhub', displayTitle: 'X', langs: new Set(['hindi']),
      raw: { url: 'https://headrefuse.test/file.mkv' },
    });
    await healthCheckDemote([row()], { fetchFn, budgetMs: 500 });
    await healthCheckDemote([row()], { fetchFn, budgetMs: 500 });
    eq(methods.filter((m) => m === 'HEAD').length, 1,
      'second probe skips HEAD for refused host');
    eq(methods.filter((m) => m === 'GET').length, 2, 'range GET used both times');
    clearHeadRefused();
  }

  console.log(fail === 0 ? '\nALL v1.9.9 TESTS PASSED' : `\n${fail} v1.9.9 TEST(S) FAILED`);
  process.exit(fail ? 1 : 0);
})();
