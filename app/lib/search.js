// Binge Addon — live catalog search (v1.1.7).
// Basant's report (19 Nov 2026, Nuvio Search screenshot): typing
// "reacher" showed "No searchable catalogs — Your enabled addons do
// not support catalog search." Cause, verified live: the manifest had
// 27 catalogs with NO `extra`, and `?search=reacher` returned the same
// unfiltered 20-row feed. Worse, Reacher is in NONE of our fixed rows,
// so filtering the rows would still return 0 — search MUST query TMDB
// live (search/movie + search/tv), then map results to IMDb ids via
// external_ids so the returned ids work with our meta/stream handlers.
// A result with no IMDb id is skipped — an id is never invented.
// Pure mapping is exported for offline tests; the TMDB key is read
// only from process.env.TMDB_API_KEY, never stored or printed.
'use strict';

const TMDB_IMG = 'https://image.tmdb.org/t/p';
const SEARCH_CAP = 20;

// v1.8.4 SEARCH TYPE FILTER (basant, 22 Dec 2026: Fool Night showed
// TWICE — Movies row + Series row). Root cause verified live: TMDB
// lists Fool Night as BOTH a movie entry and a tv entry sharing one
// IMDb id (tt43613803), so the old separate /search/movie +
// /search/tv each returned it under its own label. Fix: ONE
// /search/multi per query (pages 1-2, shared by both catalogs),
// strict media_type filter (person results dropped), dedupe by IMDb
// id within a list, and cross-type dedupe — an IMDb id that appears
// as a series is dropped from the movie list (a series entered as a
// movie duplicate is the reported bug; the series entry carries the
// episodes). Ordering stays TMDB's multi relevance order.
// every catalog declared `search`, so Nuvio fired the SAME live TMDB
// search once per catalog (20 requests, each = 1 search + up to 20
// external_ids calls) and waited on the slowest. Two fixes: the
// manifest now declares search on ONE movie + ONE series catalog
// (lib/manifest.js), and here identical in-flight searches collapse
// into one upstream run with a 10-min result cache, so even a client
// that asks every catalog pays for one TMDB search per type. Cache /
// dedupe apply only to the real fetch — stubbed test fetches always
// run fresh. Every TMDB call is time-bounded (4 s) so a hung upstream
// returns empty rows instead of an endless skeleton.
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 4000;
const EXTERNAL_IDS_TIMEOUT_MS = 2000; // v1.9.9: id resolution is best-effort per item
const SEARCH_PAGE2_MIN = 12; // v1.9.9: page 2 only when page 1 filtered < 12
const EXTERNAL_IDS_CAP = 20; // v1.9.9: resolve at most the top 20 items
const searchCache = new Map(); // q -> { at, byType: {movie, series} }
const searchInflight = new Map(); // q -> Promise<byType>
function clearSearchCache() { searchCache.clear(); searchInflight.clear(); }
function timedFetch(fetchFn, url, ms) {
  const opts = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? { signal: AbortSignal.timeout(ms || SEARCH_TIMEOUT_MS) }
    : undefined;
  return fetchFn(url, opts);
}

// v1.9.9: reuse the catalog bundle's tmdb->tt idmap before paying
// an external_ids call per result. The idmap key carries no type
// and TMDB ids are per-type namespaces (Fool Night lesson), so a
// hit is trusted only when that tt id actually sits in a bundle
// catalog row of the SAME type — a cross-type numeric collision
// then misses and falls through to external_ids. Returns
// { idmap, ttByType: { movie: Set, series: Set } } or null.
async function loadBundleIdLookup() {
  try {
    const { readBundle } = require('./bundle');
    const bundle = await readBundle();
    if (!bundle || !bundle.idmap || typeof bundle.idmap !== 'object') return null;
    const ttByType = { movie: new Set(), series: new Set() };
    for (const row of Object.values(bundle.rows || {})) {
      for (const m of (row && row.metas) || []) {
        if (m && typeof m.id === 'string' && ttByType[m.type]) ttByType[m.type].add(m.id);
      }
    }
    return { idmap: bundle.idmap, ttByType };
  } catch (e) {
    return null;
  }
}
function idmapHit(lookup, item) {
  if (!lookup) return null;
  const tt = lookup.idmap[`tmdb:${item.id}`];
  if (typeof tt !== 'string' || !tt) return null;
  const type = item.media_type === 'movie' ? 'movie' : 'series';
  return lookup.ttByType[type].has(tt) ? tt : null;
}

// TMDB search item -> Stremio meta preview. imdbId must already be
// resolved (external_ids); callers skip items without one.
function mapSearchResult(type, item, imdbId) {
  const year = ((item.release_date || item.first_air_date || '')).slice(0, 4);
  return {
    id: imdbId,
    type,
    name: item.title || item.name,
    poster: item.poster_path ? `${TMDB_IMG}/w342${item.poster_path}` : undefined,
    // v2.0.2 (agy): no w780 background / full overview in search
    // previews — up to 40 backdrop downloads per search on Jio.
    releaseInfo: year || undefined,
    year: year || undefined,
    description: item.overview ? item.overview.slice(0, 200) : undefined,
  };
}

// Live TMDB search for one type. Returns { metas } — empty on any
// failure (no key, bad query, TMDB error), never the full catalog.
// fetchFn is injectable so tests can stub TMDB offline.
async function searchCatalogs(type, query, fetchFn = fetch, opts = {}) {
  const q0 = typeof query === 'string' ? query.trim() : '';
  if (!q0 || (type !== 'movie' && type !== 'series')) return { metas: [] };
  if (fetchFn === fetch) {
    const cacheKey = q0.toLowerCase();
    const hit = searchCache.get(cacheKey);
    if (hit && Date.now() - hit.at < SEARCH_CACHE_TTL_MS) return { metas: hit.byType[type] };
    if (!searchInflight.has(cacheKey)) {
      const run = searchMultiLive(q0, fetchFn, opts).then((byType) => {
        searchCache.set(cacheKey, { at: Date.now(), byType });
        searchInflight.delete(cacheKey);
        return byType;
      }, (e) => { searchInflight.delete(cacheKey); throw e; });
      searchInflight.set(cacheKey, run);
    }
    const byType = await searchInflight.get(cacheKey);
    return { metas: byType[type] };
  }
  const byType = await searchMultiLive(q0, fetchFn, opts);
  return { metas: byType[type] };
}

// One /search/multi run -> { movie: [...], series: [...] }.
async function searchMultiLive(q, fetchFn = fetch, opts = {}) {
  const empty = { movie: [], series: [] };
  const key = process.env.TMDB_API_KEY;
  if (!key) {
    console.log('[binge-addon] search: no TMDB_API_KEY, returning empty');
    return empty;
  }
  try {
    const pageUrl = (p) => `https://api.themoviedb.org/3/search/multi?api_key=${key}`
      + `&query=${encodeURIComponent(q)}&include_adult=false&language=en-US&page=${p}`;
    const fetchPage = async (p) => {
      try {
        const res = await timedFetch(fetchFn, pageUrl(p));
        if (!res.ok) {
          if (p === 1) console.log(`[binge-addon] search ${q}: TMDB HTTP ${res.status}`);
          return [];
        }
        const data = await res.json();
        return Array.isArray(data.results) ? data.results : [];
      } catch (e) { return []; }
    };
    const filterItems = (list) => list.filter((it) => it
      && (it.media_type === 'movie' || it.media_type === 'tv')
      && (it.title || it.name));
    // v1.9.9: bundle idmap loads in parallel with page 1 (both
    // cached upstream); stubbed tests inject opts.idLookup instead
    // of touching the network, and no lookup loads for them.
    const lookupP = opts.idLookup !== undefined
      ? Promise.resolve(opts.idLookup)
      : (fetchFn === fetch ? loadBundleIdLookup() : Promise.resolve(null));
    // v1.9.9: page 1 first; page 2 only when page 1's filtered
    // results are thin (< 12) — most queries never pay for page 2.
    let items = filterItems(await fetchPage(1));
    if (items.length < SEARCH_PAGE2_MIN) {
      items = items.concat(filterItems(await fetchPage(2)));
    }
    items = items.slice(0, EXTERNAL_IDS_CAP);
    // v2.0.2 (agy diagnosis): never let bundle idmap gate search —
    // race it 500ms, external_ids fallback covers misses.
    const lookup = await Promise.race([lookupP,
      new Promise((r) => setTimeout(() => r(null), 500))]);
    // Resolve each TMDB id to its IMDb id: bundle idmap first
    // (type-verified, see idmapHit), external_ids (2 s) otherwise.
    // One failure skips that item only — the rest still return.
    const resolved = (await Promise.all(items.map(async (item) => {
      const type = item.media_type === 'movie' ? 'movie' : 'series';
      const hit = idmapHit(lookup, item);
      if (hit) return mapSearchResult(type, item, hit);
      try {
        const base = item.media_type === 'movie' ? 'movie' : 'tv';
        const idRes = await timedFetch(fetchFn,
          `https://api.themoviedb.org/3/${base}/${item.id}/external_ids?api_key=${key}`,
          EXTERNAL_IDS_TIMEOUT_MS);
        if (!idRes.ok) return null;
        const ids = await idRes.json();
        if (!ids || typeof ids.imdb_id !== 'string' || !ids.imdb_id) return null;
        return mapSearchResult(type, item, ids.imdb_id);
      } catch (e) {
        return null;
      }
    }))).filter(Boolean);
    const byType = { movie: [], series: [] };
    const seen = { movie: new Set(), series: new Set() };
    for (const m of resolved) {
      if (seen[m.type].has(m.id)) continue;
      seen[m.type].add(m.id);
      byType[m.type].push(m);
    }
    // Cross-type dedupe: same IMDb id as series + movie (TMDB
    // duplicate entry, e.g. Fool Night tt43613803) -> series wins,
    // movie copy dropped so it never shows in both rows.
    byType.movie = byType.movie.filter((m) => !seen.series.has(m.id));
    byType.movie = byType.movie.slice(0, SEARCH_CAP);
    byType.series = byType.series.slice(0, SEARCH_CAP);
    return byType;
  } catch (e) {
    console.log(`[binge-addon] search ${q} failed: ${e.message}`);
    return empty;
  }
}

module.exports = { searchCatalogs, mapSearchResult, SEARCH_CAP, clearSearchCache, idmapHit, SEARCH_PAGE2_MIN, EXTERNAL_IDS_CAP, EXTERNAL_IDS_TIMEOUT_MS };
