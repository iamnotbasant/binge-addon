// Binge Addon — meta resolution + fetch (v1.1.9, v1.2.2).
// The meta handler's TMDB calls, factored out so tests can stub them.
// Flow: id-map fast path (tmdbIdForImdb) -> TMDB /find fallback ->
// detail + credits + images -> buildMetaFromTmdb (+ series videos).
//
// v1.2.2: series videos are enriched with REAL episode names +
// still thumbnails from TMDB season details
// (/tv/{id}/season/{n}), fetched in parallel after the detail call.
// A season fetch that fails or times out falls back to the generic
// "Episode N" videos for that season — meta NEVER fails because of
// this. Season results are cached in-memory (6 h TTL); no Blob writes.
//
// Why the /find fallback exists: the id map only holds titles currently
// in our catalogs, but Nuvio can ask for meta for ANY title a user taps
// (e.g. Preacher tt5016504, sitting in a Trending row via another
// addon's catalog, or any title we never built a row for). Without the
// fallback the handler answered {meta: null} and — with no Cinemeta
// installed — Nuvio reported "Could not load details from any addon."
// (basant's report, 19 Nov 2026). /find resolves any IMDb id TMDB knows.
// v1.2.0 adds the Cinemeta fallback (basant: "ye apne addon me add nahi
// ho sakta kya") — if TMDB has no answer either, Cinemeta's free,
// keyless meta endpoint is the last resort before {meta: null}.
'use strict';

const { buildMetaFromTmdb } = require('./meta');

// v1.8.3: every meta-path fetch is time-bounded. Before this, a hung
// TMDB/Cinemeta call hung the meta request indefinitely (basant's
// 22 Dec 2026 recording: ~43 s black spinner before the detail page).
// 4 s per hop; the whole chain stays bounded (~12 s worst case, in
// practice the first hop answers in ~1-2 s).
// v1.9.9: 4000 -> 2500 ms per hop (Antigravity speed review); a
// TMDB hop that has not answered in 2.5 s falls through to the
// next candidate / Cinemeta instead of holding the detail page.
const META_TIMEOUT_MS = 1800;
function timedFetch(fetchFn, url) {
  const opts = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? { signal: AbortSignal.timeout(META_TIMEOUT_MS) }
    : undefined;
  return fetchFn(url, opts);
}

// TMDB /find/{imdb_id}?external_source=imdb_id — resolves an IMDb id to a
// TMDB id. Only the result list matching the requested type is used: a
// series id asked as a movie (or vice versa) resolves to null rather
// than a mismatched meta.
async function findTmdbId(imdbId, type, key, fetchFn) {
  const url = `https://api.themoviedb.org/3/find/${imdbId}?api_key=${key}&external_source=imdb_id`;
  const res = await timedFetch(fetchFn, url);
  if (!res.ok) return null;
  const d = await res.json();
  const list = type === 'movie' ? d.movie_results : d.tv_results;
  if (!Array.isArray(list) || !list.length) return null;
  const hit = list[0];
  return typeof hit.id === 'number' ? hit.id : null;
}

// TMDB detail (+ credits + images) -> Stremio meta. Series get `videos`
// synthesized from d.seasons (tt:S:E ids), same as the v2.1.0 handler,
// then enriched (v1.2.2) with real episode names + still thumbnails +
// overview + air date from TMDB season details (see below).
async function fetchMetaForTmdbId(imdbId, type, tmdbId, key, fetchFn) {
  const base = type === 'movie' ? 'movie' : 'tv';
  // include_image_language (v1.6.9): without it TMDB may not return
  // Hindi logos at all; pickLogo wants English > Hindi > any.
  // v1.9.9: aggregate_credits only for series (it is a TV-only
  // append; movies paid payload/latency for a field meta.js only
  // reads for series creators/cast fallback).
  const append = type === 'series'
    ? 'credits,aggregate_credits,images,external_ids'
    : 'credits,images,external_ids';
  const url = `https://api.themoviedb.org/3/${base}/${tmdbId}?api_key=${key}&append_to_response=${append}&include_image_language=en,hi,null`;
  const res = await timedFetch(fetchFn, url);
  if (!res.ok) return null;
  const d = await res.json();
  // v1.8.3 TYPE-MISMATCH GUARD (basant, 22 Dec 2026): TMDB ids are
  // per-type namespaces — movie 326247 is "The House on Pine Street"
  // (2015), tv 326247 is "Fool Night" (2026). The bundle id-map stores
  // tmdb:<id> -> tt... WITHOUT the type, so a movie meta request for a
  // series title (Fool Night tt43613803, tapped from the movie search
  // row) fetched movie/326247 and served the WRONG film. Verify the
  // detail's own IMDb id (movie: d.imdb_id; tv: external_ids.imdb_id)
  // against the requested tt id; a present-but-different id means this
  // candidate is a different title — reject it so resolveMeta falls
  // through to /find (type-respecting) and then Cinemeta. An absent
  // IMDb id (brand-new titles) is not proof of mismatch — accept.
  const detailImdb = type === 'movie'
    ? d.imdb_id
    : (d.external_ids && d.external_ids.imdb_id);
  if (typeof detailImdb === 'string' && detailImdb && detailImdb !== imdbId) {
    console.log(`[binge-addon] meta ${type}/${imdbId}: tmdb:${tmdbId} is actually ${detailImdb} ("${d.title || d.name || '?'}") — type-mismatch candidate rejected`);
    return null;
  }
  const meta = buildMetaFromTmdb(imdbId, type, d);
  if (type === 'series' && Array.isArray(d.seasons)) {
    const videos = [];
    for (const s of d.seasons) {
      if (!s.episode_count || s.episode_count < 1) continue;
      for (let e = 1; e <= s.episode_count; e++) {
        videos.push({
          id: `${imdbId}:${s.season_number}:${e}`,
          title: `Episode ${e}`,
          season: s.season_number,
          episode: e,
        });
      }
    }
    if (videos.length) {
      // v2.0.6: season enrichment budget 900ms — episode names
      // must never hold the detail page (generic titles stand).
      await Promise.race([
        enrichSeriesVideos(videos, tmdbId, key, fetchFn),
        new Promise((r) => setTimeout(r, 900)),
      ]);
      meta.videos = videos;
    }
  }
  return meta;
}

// --- v1.2.2: episode enrichment ------------------------------------------
// TMDB season detail: /tv/{tmdbId}/season/{n} -> { episodes: [
//   { episode_number, name, still_path, overview, air_date } ] }.
// One request per season, all in parallel, 2.5 s per-request timeout
// (bounded total budget: the slowest season, not the sum). Results are
// cached in-memory for 6 h — episode data is effectively static.
// Fields added are all in the Stremio Video object type
// (stremio-addon-sdk 1.6.10, docs/api/responses/meta.md):
//   title (required), thumbnail (optional), overview (optional),
//   released (ISO 8601 air date). Nothing invented: no name ->
//   generic title kept; no still_path -> thumbnail omitted (never a
//   placeholder); no overview/air_date -> field omitted. Video ids are
//   never touched (streams depend on tt:S:E).
const SEASON_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const seasonCache = new Map(); // `${tmdbId}:${season}` -> { at, episodes: Map<number, ep> }
function clearSeasonCache() { seasonCache.clear(); }

async function fetchSeasonEpisodes(tmdbId, seasonNumber, key, fetchFn) {
  const cacheKey = `${tmdbId}:${seasonNumber}`;
  const cached = seasonCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEASON_CACHE_TTL_MS) return cached.episodes;
  try {
    const url = `https://api.themoviedb.org/3/tv/${tmdbId}/season/${seasonNumber}?api_key=${key}`;
    const opts = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? { signal: AbortSignal.timeout(2500) }
      : undefined;
    const res = await fetchFn(url, opts);
    if (!res.ok) return null;
    const d = await res.json();
    const map = new Map();
    for (const ep of d.episodes || []) {
      if (ep && typeof ep.episode_number === 'number') map.set(ep.episode_number, ep);
    }
    seasonCache.set(cacheKey, { at: Date.now(), episodes: map });
    return map;
  } catch (e) {
    return null;
  }
}

async function enrichSeriesVideos(videos, tmdbId, key, fetchFn) {
  try {
    const seasons = [...new Set(videos.map((v) => v.season))];
    const results = await Promise.allSettled(
      seasons.map((s) => fetchSeasonEpisodes(tmdbId, s, key, fetchFn))
    );
    const bySeason = new Map();
    seasons.forEach((s, i) => {
      if (results[i].status === 'fulfilled' && results[i].value) bySeason.set(s, results[i].value);
    });
    for (const v of videos) {
      const ep = bySeason.get(v.season) && bySeason.get(v.season).get(v.episode);
      if (!ep) continue;
      if (typeof ep.name === 'string' && ep.name.trim()) v.title = ep.name;
      if (typeof ep.still_path === 'string' && ep.still_path) {
        v.thumbnail = `https://image.tmdb.org/t/p/w300${ep.still_path}`;
      }
      if (typeof ep.overview === 'string' && ep.overview.trim()) v.overview = ep.overview;
      if (typeof ep.air_date === 'string' && ep.air_date) v.released = `${ep.air_date}T00:00:00.000Z`;
    }
  } catch (e) {
    // Enrichment must never break meta: generic videos stand.
  }
}

// Full resolution for one tt id. Fallback order:
//   (1) id-map fast path -> (2) TMDB /find -> (3) Cinemeta.
// Returns { meta, tmdbId, via } where via is 'map' | 'find' |
// 'cinemeta' | null (null = unresolved). Never throws: any failure
// resolves to { meta: null, ... } so the handler can answer
// {meta: null} and Nuvio falls back to another meta addon.
// v2.0.6: in-memory meta cache (6h) — repeat page opens on a warm
// instance skip TMDB entirely; edge cache already covers cross-PoP.
const metaCacheByFetch = new WeakMap();
async function resolveMeta(imdbId, type, opts) {
  let metaCache = metaCacheByFetch.get(opts.fetchFn);
  if (!metaCache) { metaCache = new Map(); metaCacheByFetch.set(opts.fetchFn, metaCache); }
  const ck = `${type}:${imdbId}`;
  const hit = metaCache.get(ck);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.value;
  const value = await resolveMetaUncached(imdbId, type, opts);
  if (value && value.meta) {
    if (metaCache.size > 300) metaCache.clear();
    metaCache.set(ck, { at: Date.now(), value });
  }
  return value;
}
async function resolveMetaUncached(imdbId, type, { key, fetchFn, tmdbIdForImdb }) {
  try {
    // Candidate TMDB ids in order: (1) id-map fast path, (2) /find.
    // v1.8.3: a candidate whose detail fails the IMDb-id verification
    // in fetchMetaForTmdbId (per-type id collision, see there) no
    // longer ends the chain — the next candidate is tried, then
    // Cinemeta. Before this, the map hit was trusted blindly and a
    // wrong-type tap served a different title entirely.
    const candidates = [];
    if (typeof tmdbIdForImdb === 'function') {
      const mapped = await tmdbIdForImdb(imdbId);
      if (mapped) candidates.push({ tmdbId: mapped, via: 'map' });
    }
    // Try the map candidate first; /find is only paid for when there
    // is no map hit or the map candidate was rejected (mismatch).
    for (const { tmdbId, via } of candidates) {
      const meta = await fetchMetaForTmdbId(imdbId, type, tmdbId, key, fetchFn);
      if (meta) return { meta, tmdbId, via };
    }
    const found = await findTmdbId(imdbId, type, key, fetchFn);
    if (found && !candidates.some((c) => String(c.tmdbId) === String(found))) {
      candidates.push({ tmdbId: found, via: 'find' });
      const meta = await fetchMetaForTmdbId(imdbId, type, found, key, fetchFn);
      if (meta) return { meta, tmdbId: found, via: 'find' };
    }
    const cinemeta = await fetchMetaFromCinemeta(imdbId, type, fetchFn);
    if (cinemeta) return { meta: cinemeta, tmdbId: null, via: 'cinemeta' };
    return {
      meta: null,
      tmdbId: candidates.length ? candidates[0].tmdbId : null,
      via: candidates.length ? candidates[0].via : null,
    };
  } catch (e) {
    return { meta: null, tmdbId: null, via: null, error: e.message };
  }
}

// Cinemeta fallback (v1.2.0): free, no key, no auth.
// https://v3-cinemeta.strem.io/meta/{type}/{imdb_id}.json
// Maps Cinemeta's meta into OUR shape — same field set the TMDB path
// produces, so Nuvio sees no difference. Only whitelisted fields are
// copied (Cinemeta also sends credits_cast/credits_crew/trailers/etc. —
// those stay out, same as the TMDB path). Nothing is invented: a
// missing field is omitted, and no meta at all -> null.
//   year: first year of `released` (ISO), else first 4 chars of
//     Cinemeta's `year`/`releaseInfo` (a series range like '2016–2019'
//     becomes '2016').
//   releaseInfo: Cinemeta's own string kept as-is ('2016–2019').
//   director: Cinemeta sends an ARRAY (movie) or null (series) —
//     first element, else omitted.
//   videos (series): Cinemeta's episode list mapped to Stremio video
//     shape (id/title/season/episode/released/thumbnail/overview);
//     season-0 specials ride along, exactly as Cinemeta lists them.
async function fetchMetaFromCinemeta(imdbId, type, fetchFn) {
  const url = `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`;
  const res = await timedFetch(fetchFn, url);
  if (!res.ok) return null;
  const data = await res.json();
  const c = data && data.meta;
  if (!c || typeof c !== 'object' || !c.name) return null;
  const year =
    (typeof c.released === 'string' && c.released.slice(0, 4)) ||
    (typeof c.year === 'string' && c.year.slice(0, 4)) ||
    (typeof c.releaseInfo === 'string' && c.releaseInfo.slice(0, 4)) ||
    undefined;
  // v1.8.8: keep ALL director names (joined), not just the first;
  // writer rides along when Cinemeta sends it.
  const director = Array.isArray(c.director)
    ? (c.director.filter((n) => typeof n === 'string' && n).join(', ') || undefined)
    : typeof c.director === 'string'
      ? c.director
      : undefined;
  const writer = Array.isArray(c.writer)
    ? (c.writer.filter((n) => typeof n === 'string' && n).join(', ') || undefined)
    : typeof c.writer === 'string' ? c.writer : undefined;
  const meta = {
    id: imdbId,
    type,
    name: c.name,
    poster: typeof c.poster === 'string' ? c.poster : undefined,
    background: typeof c.background === 'string' ? c.background : undefined,
    logo: typeof c.logo === 'string' ? c.logo : undefined,
    description: typeof c.description === 'string' ? c.description : undefined,
    releaseInfo: typeof c.releaseInfo === 'string' ? c.releaseInfo : year,
    year,
    genres: Array.isArray(c.genres) ? c.genres : Array.isArray(c.genre) ? c.genre : [],
    cast: Array.isArray(c.cast) ? c.cast.slice(0, 10).filter((n) => typeof n === 'string') : [],
    // v1.8.8: Cinemeta carries moviedb_id — pass it through with a
    // TMDB link so enrichment can match fallback titles too.
    moviedb_id: typeof c.moviedb_id === 'number' ? c.moviedb_id : undefined,
    links: [
      ...(typeof c.moviedb_id === 'number' ? [{
        name: 'TMDB', category: 'tmdb',
        url: `https://www.themoviedb.org/${type === 'series' ? 'tv' : 'movie'}/${c.moviedb_id}`,
      }] : []),
      { name: 'IMDb', category: 'imdb', url: `https://www.imdb.com/title/${imdbId}` },
    ],
    director,
    writer,
    // v1.8.9: app_extras from Cinemeta credits too (same Nuvio
    // protocol field as TMDB path) so fallback titles get photos.
    app_extras: {
      cast: (Array.isArray(c.credits_cast) ? c.credits_cast : []).slice(0, 15)
        .filter((p) => p && typeof p.name === 'string' && p.name)
        .map((p) => ({
          name: p.name,
          character: typeof p.character === 'string' ? p.character : undefined,
          ...(typeof p.profile_path === 'string' && p.profile_path
            ? { photo: p.profile_path.startsWith('http') ? p.profile_path : `https://image.tmdb.org/t/p/w185${p.profile_path}` }
            : {}),
        })),
      directors: (Array.isArray(c.credits_crew) ? c.credits_crew : [])
        .filter((p) => p && p.job === 'Director' && typeof p.name === 'string')
        .map((p) => ({
          name: p.name,
          ...(typeof p.profile_path === 'string' && p.profile_path
            ? { photo: p.profile_path.startsWith('http') ? p.profile_path : `https://image.tmdb.org/t/p/w185${p.profile_path}` }
            : {}),
        })),
      writers: (Array.isArray(c.credits_crew) ? c.credits_crew : [])
        .filter((p) => p && ['Writer', 'Screenplay', 'Story', 'Teleplay'].includes(p.job) && typeof p.name === 'string')
        .map((p) => ({
          name: p.name,
          ...(typeof p.profile_path === 'string' && p.profile_path
            ? { photo: p.profile_path.startsWith('http') ? p.profile_path : `https://image.tmdb.org/t/p/w185${p.profile_path}` }
            : {}),
        })),
    },
  };
  if (typeof c.runtime === 'string' && c.runtime) meta.runtime = c.runtime;
  else if (typeof c.runtime === 'number' && c.runtime > 0) meta.runtime = `${c.runtime} min`;
  if (typeof c.imdbRating === 'string' && c.imdbRating) meta.imdbRating = c.imdbRating;
  if (type === 'series' && Array.isArray(c.videos)) {
    const videos = [];
    for (const v of c.videos) {
      if (!v || typeof v.id !== 'string') continue;
      videos.push({
        id: v.id,
        title: typeof v.name === 'string' ? v.name : `Episode ${v.episode ?? ''}`.trim(),
        season: typeof v.season === 'number' ? v.season : undefined,
        episode: typeof v.episode === 'number' ? v.episode : undefined,
        released: typeof v.released === 'string' ? v.released : typeof v.firstAired === 'string' ? v.firstAired : undefined,
        thumbnail: typeof v.thumbnail === 'string' ? v.thumbnail : undefined,
        overview: typeof v.overview === 'string' ? v.overview : undefined,
      });
    }
    if (videos.length) meta.videos = videos;
  }
  return meta;
}

module.exports = { findTmdbId, fetchMetaForTmdbId, fetchMetaFromCinemeta, resolveMeta, fetchSeasonEpisodes, enrichSeriesVideos, clearSeasonCache, META_TIMEOUT_MS };
