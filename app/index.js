// Binge Addon — addon server (design §4–§9).
// Node.js + stremio-addon-sdk, built fresh. Vercel entry point is
// api/index.js (re-exports the Express app below); local dev runs this
// file directly (npm start, PORT env, default 7000).
//
// v2.1.0: in-addon meta handler (fixes the Jailer 2 tap "No addon
// provides meta"), dynamic manifest from Blob config (admin dashboard
// enable/rename/reorder), stream toggles + max-quality knob from config.
// Display name is "Binge Addon" (final name, 18 Nov 2026 — earlier in
// v2.1.0 it was briefly "Basant Streams"; his name must not appear in
// it). Manifest id stays com.bharatstreams so the existing Nuvio
// install just updates on refresh — no reinstall needed.

'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');
const { MANIFEST } = require('./lib/manifest');
const { fetchAllStreams, mergeStreamResults, healthCheckDemote } = require('./lib/sources');
const { formatStream, compareWithProfile, compareCamWithProfile } = require('./lib/parse');
const { readCatalog, readCatalogMeta, readIdMap } = require('./lib/store');
const { resolveMeta } = require('./lib/meta-fetch');
const { searchCatalogs } = require('./lib/search');
const { readConfig, writeConfig, effectiveCatalogs, normalizeConfig } = require('./lib/config');
const { runWithRequest, getProfile, getRequestContext } = require('./lib/device');
const { readProfiles, writeProfiles, resolveProfile, createCustomProfile } = require('./lib/profiles');
const { cacheHeadersMiddleware } = require('./lib/http-cache');
const { createStreamCache } = require('./lib/stream-cache');
const { fetchSubtitles } = require('./lib/subtitles');
const { resizeMetaImages, resizeMetas } = require('./lib/images'); // v2.2.0

const STREAM_CAP = 40;
const ADDON_NAME = 'binge-addon';
const VERSION = '2.3.0';

const builder = new addonBuilder(MANIFEST);

// --- Catalog handler (§6.3): reads prebuilt rows from Vercel Blob.
// A catalog disabled in the dashboard serves { metas: [] }.
// v1.1.7: a search request (extra.search, the Stremio path-extra form
// `/catalog/<type>/<id>/search=<query>.json`) queries TMDB LIVE via
// lib/search.js — NOT the fixed rows, which may not contain the title
// at all (e.g. Reacher). Empty/unknown queries return empty metas,
// never the full row. The no-search path below is byte-identical to
// v1.1.6 behaviour.
builder.defineCatalogHandler(async ({ type, id, extra }) => {
  const q = extra && typeof extra.search === 'string' ? extra.search.trim() : '';
  // v1.9.9: config read runs IN PARALLEL with the catalog/search
  // work (was serial in front of it). The disabled check still
  // gates what is served; speculative work for a disabled catalog
  // is discarded (search results stay in the 10-min search cache).
  const [cfg, result] = await Promise.all([
    readConfig(),
    q ? searchCatalogs(type, q) : readCatalog(id),
  ]);
  if (cfg.catalogs && cfg.catalogs[id] && cfg.catalogs[id].enabled === false) {
    return { metas: [], cacheMaxAge: 300, staleRevalidate: 900, staleError: 900 };
  }
  if (q) {
    // v1.8.4: 300 s, not 3600 — a 1 h client cache kept showing
    // pre-fix duplicate search rows after v1.8.3 shipped.
    return { metas: resizeMetas(result.metas, getProfile()), cacheMaxAge: 300, staleRevalidate: 900, staleError: 900 };
  }
  if (!result) {
    return { metas: [], cacheMaxAge: 300, staleRevalidate: 900, staleError: 900 };
  }
  // v1.5.9 (20 Nov 2026): 5-min catalog TTL — the 24h cacheMaxAge kept
  // Nuvio showing yesterday's rows (reinstall was the only escape).
  return { metas: resizeMetas(result, getProfile()), cacheMaxAge: 300, staleRevalidate: 900, staleError: 900 };
});

// --- Stream handler (§7): tt… ids only, parallel fan-out, 7 s deadline.
// Source on/off come from the dashboard config; the resolution ceiling
// and the sort order come from the request's device profile (v1.2.7).
// v1.9.9: bounded in-memory stream cache (lib/stream-cache.js) in
// front of the fan-out — fresh 240 s, stale-serve + background
// refresh to 840 s, empty fresh-only 60 s, max 100 keys. The
// compute path below is the old handler body, factored out so the
// meta prewarm and stale refresh can run it without a request.
const streamCache = createStreamCache();
async function computeStreams(type, id, requestedProfileId) {
  // v1.9.6: config + profiles in parallel (were sequential Blob
  // reads in front of the fan-out; blocked store made each ~1.3 s).
  // v1.9.9 note: fan-out does NOT start before config/profiles —
  // disabled sources, maxRes and the profile resolution order are
  // applied inside processSourceStreams, and post-filtering would
  // let soon-dropped rows satisfy the early-return Hindi quota.
  // With the 10-min config/profiles cache + blob broken-flag
  // short-circuit the serial cost is ~0 on a hot instance and
  // <=700 ms cold, so correctness wins.
  const [cfg, profiles] = await Promise.all([readConfig(), readProfiles()]);
  let profileId = requestedProfileId;
  let prof = resolveProfile(profiles, profileId);
  if (!prof) {
    // Unknown custom slug (profile deleted after install): fall back
    // to desktop rather than failing the request.
    console.log(`[binge-addon] stream ${type}/${id}: unknown profile ${profileId}, falling back to desktop`);
    profileId = 'desktop';
    prof = resolveProfile(profiles, 'desktop');
  }
  const disabled = new Set();
  if (cfg.streams) {
    if (cfg.streams.torrentio === false) disabled.add('torrentio');
    if (cfg.streams.torz === false) disabled.add('torz');
    if (cfg.streams.meteor === false) disabled.add('meteor');
    if (cfg.streams.torrentsdb === false) disabled.add('torrentsdb');
    if (cfg.streams.comet === false) disabled.add('comet');
    if (cfg.streams.hdhub === false) disabled.add('hdhub');
    if (cfg.streams.pencari === false) disabled.add('pencari');
    if (cfg.streams.penguplay === false) disabled.add('penguplay');
  }
  // v1.2.7: per-profile ceiling from profiles.json. The legacy
  // dashboard maxQuality knob (720p) caps the DESKTOP profile only —
  // phone/TV are governed by their own profile maxRes.
  let maxRes = prof.maxRes;
  if (profileId === 'desktop' && cfg.streams && cfg.streams.maxQuality === '720p') maxRes = 720;
  const results = await fetchAllStreams(type, id, { disabled, maxRes, profileCfg: prof });
  // v1.9.2: CAM/HDTC rows always show (clean above CAM within the
  // language, latest print first within CAM — mergeStreamResults).
  const { parsed: mergedParsed, usedCam } = mergeStreamResults(results, STREAM_CAP, {
    compare: (a, b) => compareWithProfile(a, b, prof),
    compareCam: (a, b) => compareCamWithProfile(a, b, prof),
  });
  // v1.7.8 health-check: probe the top direct-HTTP rows (800 ms
  // budget, fail-open) and demote definitively dead links below
  // every playable row — "working stream sabse upper".
  const health = await healthCheckDemote(mergedParsed);
  // v1.8.8 fastest-first: re-sort with probe latency in the score.
  // v2.1.0: sort ALL rows through the comparator — its health
  // class puts probed-dead/slowStart direct below alive direct
  // but above torrent (torrent last, dead hubcloud lowest),
  // instead of appending dead rows at the very end.
  const parsed = [...health.parsed]
    .sort((a, b) => compareWithProfile(a, b, prof));
  const demoted = health.demoted;
  if (demoted) console.log(`[binge-addon] stream ${type}/${id}: health-check demoted ${demoted} dead row(s)`);
  // v1.2.1: the display format is the locked v1.1.3 Telegram shape
  // (name line + Quality/Audio/Size), plus the v1.6.6 last line
  // "Stream N · Source" — the index is the row's position in the
  // final merged list, so numbering always matches what basant sees.
  const streams = parsed.map((p, i) => formatStream(p, i));
  console.log(`[binge-addon] stream ${type}/${id} profile=${profileId}: returning ${streams.length} ${usedCam ? 'CAM-only' : 'clean+CAM'} streams`);
  return streams;
}

function getStreamsCached(type, id, profileId) {
  return streamCache.get(`${profileId}:${type}:${id}`,
    () => computeStreams(type, id, profileId));
}

builder.defineStreamHandler(async ({ type, id }) => {
  if (!/^tt\d+(:\d+:\d+)?$/.test(id)) {
    console.log(`[binge-addon] stream ${type}/${id}: non-tt id, returning empty`);
    return { streams: [], cacheMaxAge: 60, staleRevalidate: 120, staleError: 120 };
  }
  const { streams, cache } = await getStreamsCached(type, id, getProfile());
  if (cache !== 'miss') {
    console.log(`[binge-addon] stream ${type}/${id}: in-memory cache ${cache} (${streams.length} streams)`);
  }
  // v1.7.1 (basant, 17 Dec 2026: detail page "bahut load le raha
  // hai"): stream lists are edge-cached 4 min per title+profile, so
  // reopening a title (or Play after browsing) is instant instead of
  // re-running the ~4 s four-source fan-out. Links stay valid for
  // hours (expired ones are dropped at fetch time); the only lag is
  // dashboard toggles taking up to 4 min to show. Empty lists cache
  // 1 min so a fresh release's streams appear quickly.
  // v1.9.9: explicit Cache-Control (incl. s-maxage) is set by
  // lib/http-cache.js middleware; these fields stay aligned.
  return streams.length
    ? { streams, cacheMaxAge: 240, staleRevalidate: 600, staleError: 600 }
    : { streams, cacheMaxAge: 60, staleRevalidate: 120, staleError: 120 };
});

// --- Meta handler (v2.1.0, fallbacks v1.1.9 + v1.2.0): resolves tt id
// -> TMDB id via the persisted Blob id map (catalogs/_idmap.json)
// FIRST; when the map has no entry (title not in our catalogs — e.g.
// Preacher tt5016504), falls back to TMDB /find
// (external_source=imdb_id), respecting the requested type, then TMDB
// detail + credits + images; if TMDB has no answer either, falls back
// to Cinemeta's free keyless meta endpoint (v1.2.0, basant's ask).
// Only when all three miss — or without the TMDB key — returns an
// empty meta; Nuvio then falls back to any other installed meta addon.
let reverseIdMapCache = null; // { at, map: { tt...: tmdbId } }
async function tmdbIdForImdb(imdbId) {
  if (!reverseIdMapCache || Date.now() - reverseIdMapCache.at > 5 * 60 * 1000) {
    const idMap = await readIdMap();
    const rev = {};
    for (const [k, v] of Object.entries(idMap)) {
      if (typeof k === 'string' && k.startsWith('tmdb:') && typeof v === 'string') rev[v] = k.slice(5);
    }
    reverseIdMapCache = { at: Date.now(), map: rev };
  }
  return reverseIdMapCache.map[imdbId] || null;
}


// v1.8.8 STREAM PREWARM (basant: "dadadam" instant opening): when a
// movie meta page is requested, fire a background self-request to
// the stream endpoint (same profile prefix + UA) so the 240 s edge
// cache is warm before Play. Fire-and-forget: meta response never
// waits; dedupe map (4 min, matching stream cache) stops storms;
// the self-request is a separate invocation, so it completes and
// edge-caches even after this response returns. Series skipped —
// episode id is unknown at meta time.
const prewarmSeen = new Map(); // key -> at
function prewarmStreams(type, id) {
  try {
    if (type !== 'movie' || !/^tt\d+$/.test(id)) return;
    const ctx = getRequestContext();
    const profileId = getProfile();
    if (!ctx.host) {
      // v1.9.9: no origin to self-request (local dev) — populate
      // the in-memory cache in-process instead. On Vercel the
      // self-request below both edge-caches AND populates the
      // in-memory cache of the instance that serves it;
      // @vercel/functions waitUntil was not added (new dependency)
      // because the self-request already completes independently.
      getStreamsCached(type, id, profileId).catch(() => {});
      return;
    }
    const key = `${profileId}:${type}:${id}`;
    const now = Date.now();
    if (prewarmSeen.has(key) && now - prewarmSeen.get(key) < 240 * 1000) return;
    prewarmSeen.set(key, now);
    if (prewarmSeen.size > 200) {
      for (const [k, at] of prewarmSeen) if (now - at >= 240 * 1000) prewarmSeen.delete(k);
    }
    let prefix = '';
    if (profileId === 'phone' || profileId === 'tv') prefix = `/${profileId}`;
    else if (typeof profileId === 'string' && profileId.startsWith('custom:')) prefix = `/p/${profileId.slice(7)}`;
    // v2.0.2 (agy): also warm in-process memory cache — self-request
    // alone can be frozen after res.end / land on another instance.
    getStreamsCached(type, id, profileId).catch(() => {});
    const url = `${ctx.proto || 'https'}://${ctx.host}${prefix}/stream/${type}/${id}.json`;
    fetch(url, { headers: { 'User-Agent': ctx.userAgent || 'BingeAddon-Prewarm' } })
      .then((r) => { if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); })
      .catch(() => {});
  } catch (e) { /* prewarm must never break meta */ }
}

builder.defineMetaHandler(async ({ type, id }) => {
  prewarmStreams(type, id);
  if (!/^tt\d+$/.test(id)) return { meta: null };
  const key = process.env.TMDB_API_KEY;
  if (!key) {
    console.log('[binge-addon] meta: no TMDB_API_KEY');
    return { meta: null };
  }
  const { meta, tmdbId, via, error } = await resolveMeta(id, type, {
    key,
    fetchFn: fetch,
    tmdbIdForImdb,
  });
  if (!meta) {
    console.log(`[binge-addon] meta ${type}/${id}: unresolved (no id-map entry, TMDB /find + Cinemeta both missed)${error ? ` — ${error}` : ''}`);
    return { meta: null };
  }
  // v1.1.9: cache a find-resolved mapping in-memory so the next tap on
  // the same title skips the /find call. Deliberately NOT written back
  // to Blob _idmap.json — the daily rebuild regenerates that map from
  // catalog titles only, so a write-back would be overwritten anyway,
  // and a bad write could corrupt the map for every title.
  // (A Cinemeta-resolved title has no TMDB id to cache — nothing to do.)
  if (via === 'find' && reverseIdMapCache) {
    reverseIdMapCache.map[id] = String(tmdbId);
    console.log(`[binge-addon] meta ${type}/${id}: resolved via TMDB /find -> tmdb:${tmdbId}`);
  } else if (via === 'cinemeta') {
    console.log(`[binge-addon] meta ${type}/${id}: resolved via Cinemeta fallback`);
  }
  return { meta: resizeMetaImages(meta, getProfile()), cacheMaxAge: 86400, staleRevalidate: 86400, staleError: 86400 };
});

// v2.0.0 subtitles: Hindi + English via OpenSubtitles v3 public
// endpoint (free, no key), Hindi first — see lib/subtitles.js.
builder.defineSubtitlesHandler(async ({ type, id }) => {
  if (!/^tt\d+(:\d+:\d+)?$/.test(id)) return { subtitles: [] };
  const subtitles = await fetchSubtitles(type, id);
  return { subtitles, cacheMaxAge: 21600, staleRevalidate: 21600, staleError: 21600 };
});

const app = express();
app.use(express.json({ limit: '200kb' }));

// --- Device profiles (v1.2.7): one smart addon. A /phone/..., /tv/...
// or /p/<slug>/... prefix forces that profile for the whole request;
// otherwise the client's User-Agent decides (unknown/missing UA ->
// desktop). The prefix is stripped before routing so the SDK router
// sees the plain paths; the forced profile rides in AsyncLocalStorage
// (the v1.1.8 pattern — the SDK router never passes the raw request
// to a handler). Stremio resolves addon URLs relative to the manifest
// URL, so an install from /phone/manifest.json sends every later
// request (streams, catalogs, meta) under /phone/ automatically.
app.use((req, res, next) => {
  let forced = null;
  const url = req.url || '';
  const m = url.match(/^\/(phone|tv)(?=\/|$)/);
  const pm = url.match(/^\/p\/([a-z0-9][a-z0-9-]{0,40})(?=\/|$)/);
  if (m) {
    forced = m[1];
    req.url = url.replace(/^\/(phone|tv)(?=\/|$)/, '') || '/';
  } else if (pm) {
    forced = `custom:${pm[1]}`;
    req.url = url.replace(/^\/p\/[a-z0-9][a-z0-9-]{0,40}(?=\/|$)/, '') || '/';
  }
  runWithRequest(req, forced, () => next());
});

// v1.9.9: explicit Cache-Control per route (lib/http-cache.js).
// Runs after the profile-prefix strip above so req.url is the
// plain SDK path; wraps res.end so the final header wins over
// the SDK router's own Cache-Control.
app.use(cacheHeadersMiddleware);

// --- Dynamic manifest (v2.1.0): the SDK router would serve the static
// manifest; this route runs first and applies the dashboard config
// (disabled catalogs hidden, renames, reorder). Stays < 8 KB.
// v1.2.7: a forced profile renames the manifest so installs are
// distinguishable in Nuvio ("Binge Addon — Phone" / "— TV" / custom
// name). The manifest id stays com.bharatstreams on every profile —
// the URL is what makes an install distinct. The main /manifest.json
// keeps the plain name regardless of the detected device.
app.get('/manifest.json', async (req, res) => {
  try {
    const profileId = getProfile();
    // v1.9.9: config + (custom-profile) profiles in parallel.
    const [cfg, profiles] = await Promise.all([
      readConfig(),
      (typeof profileId === 'string' && profileId.startsWith('custom:'))
        ? readProfiles() : Promise.resolve(null),
    ]);
    const manifest = { ...MANIFEST, catalogs: effectiveCatalogs(cfg) };
    if (profileId === 'phone') manifest.name = 'Binge Addon — Phone';
    else if (profileId === 'tv') manifest.name = 'Binge Addon — TV';
    else if (typeof profileId === 'string' && profileId.startsWith('custom:')) {
      const prof = resolveProfile(profiles, profileId);
      if (!prof) return res.status(404).json({ ok: false, error: 'unknown profile' });
      manifest.name = prof.name || 'Binge Addon';
    }
    res.json(manifest);
  } catch (e) {
    res.json(MANIFEST);
  }
});

// --- Badge pack (v1.0.4): Nuvio/Fusion badges served as static JSON.
// v1.0.7: Onyx restyle — same 23 badges, fill #15171C, hairline
// white-14% border, tagStyle "filled"; 720p/480p PNGs use frosted fills
// (see scripts/render-badges-v107.py). Language patterns gained
// native-script alternations; every other pattern is v1.0.6-identical.
// /badges/:id.png route below (PNGs rendered in-app, served by us).
// Nuvio snapshots the file on import, so later edits need a re-import.
app.get('/badges.json', (req, res) => {
  res.sendFile(path.join(__dirname, 'lib', 'badges.json'));
});

// --- Badge images (v1.0.5+): GET /badges/:id.png serves the rendered PNG
// for one badge. SECURITY: only ids listed in lib/badges.json are ever
// served (allowlist built at startup); anything else is a 404. The id
// is validated against the allowlist BEFORE any path is built, and the
// served path is fixed (lib/badge-images/<id>.png) — raw user input is
// never joined into a filesystem path, so no traversal is possible.
let BADGE_IDS = new Set();
try {
  const pack = JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'badges.json'), 'utf8'));
  for (const f of pack.filters || []) if (f && typeof f.id === 'string') BADGE_IDS.add(f.id);
} catch (e) {
  console.log(`[binge-addon] badge allowlist failed to load: ${e.message}`);
}
app.get('/badges/:id.png', (req, res) => {
  const id = req.params.id;
  if (!BADGE_IDS.has(id)) return res.status(404).json({ ok: false, error: 'badge not found' });
  res.type('image/png');
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'lib', 'badge-images', `${id}.png`));
});

// --- Admin dashboard (v2.1.0): same project, no new hosting.
// Password gate via ADMIN_PASSWORD env var; the password is sent as the
// X-Admin-Password header and never logged, stored, or displayed.
function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return res.status(503).json({ ok: false, error: 'admin password not configured' });
  if (req.headers['x-admin-password'] !== expected) {
    return res.status(401).json({ ok: false, error: 'wrong password' });
  }
  next();
}

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'lib', 'admin.html'));
});

app.get('/admin/api/config', requireAdmin, async (req, res) => {
  const cfg = await readConfig();
  res.json({ ok: true, config: cfg });
});

app.post('/admin/api/config', requireAdmin, async (req, res) => {
  try {
    const saved = await writeConfig(req.body || {});
    res.json({ ok: true, config: saved });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// --- Device profiles API (v1.2.7): the dashboard sequence editor and
// link generator. profiles.json is a SEPARATE Blob file — config.json
// is never touched here, so its shape cannot break. The server picks
// up a saved profiles.json within its 60 s cache.
app.get('/admin/api/profiles', requireAdmin, async (req, res) => {
  const profiles = await readProfiles();
  res.json({ ok: true, profiles });
});

app.post('/admin/api/profiles', requireAdmin, async (req, res) => {
  try {
    const saved = await writeProfiles(req.body || {});
    res.json({ ok: true, profiles: saved });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// Link generator: create a custom profile (a copy of a built-in
// profile's sequence, editable in the dashboard afterwards) and return
// its install link. The URL is built from the request host (the
// dashboard runs on the same origin).
app.post('/admin/api/profiles/link', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const profiles = await readProfiles();
    const { slug, entry } = createCustomProfile(profiles, { name: body.name, base: body.base });
    profiles.custom = profiles.custom || {};
    profiles.custom[slug] = entry;
    const saved = await writeProfiles(profiles);
    const host = req.get('host') || 'binge-addon-httpbasant2-9067s-projects.vercel.app';
    res.json({
      ok: true, slug, name: entry.name, base: entry.base,
      path: `/p/${slug}/manifest.json`,
      url: `https://${host}/p/${slug}/manifest.json`,
      profiles: saved,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// v1.0.9: in-memory cache for the _summary.json manifest (60s TTL).
let summaryCache = { at: 0, data: null };

app.get('/admin/api/status', requireAdmin, async (req, res) => {
  try {
    const cfg = await readConfig();
    const catalogs = [];
    let lastBuiltAt = null;

    // Primary: the bundle's embedded summary (v1.2.9 — the rebuild
    // writes _summary.json no more; it lives inside _bundle.json).
    // Then the legacy _summary.json (frozen since the v1.2.9 rebuild),
    // then the per-row fallback below. All reads are SIMPLE requests.
    let summary = null;
    if (summaryCache.data && Date.now() - summaryCache.at < 60 * 1000) {
      summary = summaryCache.data;
    } else {
      try {
        const { readBundle } = require('./lib/bundle');
        const bundle = await readBundle();
        if (bundle && bundle.summary && bundle.summary.catalogs) {
          summary = bundle.summary;
          summaryCache = { at: Date.now(), data: summary };
        }
      } catch (err) {
        console.log(`[binge-addon] bundle summary read error: ${err.message}`);
      }
      if (!summary) {
        try {
          const { readBlobJson } = require('./lib/blob');
          const json = await readBlobJson('catalogs/_summary.json');
          if (json) {
            summary = json;
            summaryCache = { at: Date.now(), data: summary };
          }
        } catch (err) {
          console.log(`[binge-addon] summary manifest read error: ${err.message}`);
        }
      }
    }

    if (summary && summary.catalogs) {
      lastBuiltAt = summary.builtAt || null;
      const allIds = Object.keys(cfg.catalogs || {});
      for (const id of allIds) {
        const c = cfg.catalogs[id] || {};
        const type = id.endsWith('-series') ? 'series' : 'movie';
        const name = c.name || id;
        const s = summary.catalogs[id];
        if (s && c.enabled !== false) {
          catalogs.push({
            id,
            type,
            name,
            count: typeof s.count === 'number' ? s.count : 0,
            top: Array.isArray(s.top) ? s.top : [],
            builtAt: s.builtAt || summary.builtAt || null,
          });
        } else {
          catalogs.push({
            id,
            type,
            name,
            count: 0,
            top: [],
            builtAt: null,
            disabled: true,
          });
        }
      }
    } else {
      // Fallback: read each catalog row directly by public URL via the
      // store's 5-min cache (readCatalogMeta), no prefix list().
      // v1.2.8: the old list('catalogs/') + fetch-all fallback is gone —
      // the row ids come from config, and each read is a SIMPLE request
      // with list() fallback inside readBlobJson.
      const blobMap = new Map();
      await Promise.allSettled(
        Object.keys(cfg.catalogs || {}).map(async (id) => {
          try {
            const file = await readCatalogMeta(id);
            if (file) blobMap.set(id, { metas: file.metas, builtAt: file.builtAt || null });
          } catch (e) {}
        })
      );

      const allIds = Object.keys(cfg.catalogs || {});
      for (const id of allIds) {
        const c = cfg.catalogs[id] || {};
        const type = id.endsWith('-series') ? 'series' : 'movie';
        const name = c.name || id;
        const file = blobMap.get(id);
        if (file && c.enabled !== false) {
          const metas = file.metas;
          if (file.builtAt && (!lastBuiltAt || file.builtAt > lastBuiltAt)) {
            lastBuiltAt = file.builtAt;
          }
          catalogs.push({
            id,
            type,
            name,
            count: metas.length,
            top: metas.slice(0, 3).map((m) => m.name),
            builtAt: file.builtAt,
          });
        } else {
          catalogs.push({
            id,
            type,
            name,
            count: 0,
            top: [],
            builtAt: null,
            disabled: true,
          });
        }
      }
    }

    catalogs.sort((a, b) => (cfg.catalogs[a.id]?.order ?? 999) - (cfg.catalogs[b.id]?.order ?? 999));

    res.json({
      ok: true,
      version: VERSION,
      addon: ADDON_NAME,
      project: 'binge-addon',
      projectUrl: 'https://vercel.com/httpbasant2-9067s-projects/binge-addon',
      liveUrl: 'https://binge-addon-httpbasant2-9067s-projects.vercel.app',
      tmdbKeySet: !!process.env.TMDB_API_KEY,
      blobSet: !!process.env.BLOB_READ_WRITE_TOKEN,
      lastBuiltAt,
      nextCron: 'Daily 05:00 UTC = 10:30 IST',
      catalogs,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// --- Cron rebuild endpoint: GET/POST /api/cron/rebuild (daily Vercel Cron).
// Enforces Bearer CRON_SECRET authentication strictly; no unverified headers.
app.all('/api/cron/rebuild', async (req, res) => {
  const auth = req.headers['authorization'];
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || auth !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ ok: false, error: 'unauthorized cron trigger' });
  }
  try {
    const { main } = require('./scripts/build-catalogs');
    const result = await main();
    return res.status(200).json({ ok: true, ...result });
  } catch (e) {
    console.error(`[cron/rebuild] FAILED: ${e.message}`);
    return res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// --- Admin rebuild endpoint: POST /api/admin/rebuild (manual dashboard rebuild).
// Uses dedicated rebuild handler with X-Admin-Password gate and 300s budget.
// v1.9.9: lazy-require — the rebuild module pulls in the whole
// catalog builder; it must not load on the stream/meta cold path.
// Local dev is unaffected (first rebuild request loads it).
app.all('/api/admin/rebuild', (req, res) => require('./api/admin/rebuild')(req, res));

// --- Catalog search, `?search=` query form (v1.1.7).
// The SDK router only parses search from the path-extra segment
// (`/catalog/<type>/<id>/search=<query>.json`); a plain query string
// (`/catalog/<type>/<id>.json?search=<query>`) would otherwise reach
// the handler as a feed request and return the unfiltered row —
// exactly the bug basant reported. This route runs BEFORE the SDK
// router, handles only requests carrying a non-empty `search` param
// (disabled catalogs still serve empty), and passes everything else
// through with next() so the feed path is untouched.
app.get('/catalog/:type/:id.json', async (req, res, next) => {
  const q = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  if (!q) return next();
  try {
    // v1.9.9: config + search in parallel (disabled check still gates).
    const [cfg, { metas }] = await Promise.all([
      readConfig(),
      searchCatalogs(req.params.type, q),
    ]);
    if (cfg.catalogs && cfg.catalogs[req.params.id] && cfg.catalogs[req.params.id].enabled === false) {
      return res.json({ metas: [] });
    }
    res.json({ metas });
  } catch (e) {
    console.log(`[binge-addon] catalog ?search= failed: ${e.message}`);
    res.json({ metas: [] });
  }
});

app.use(getRouter(builder.getInterface()));

// Health endpoint (not part of the Stremio protocol).
app.get('/health', (req, res) => res.json({ ok: true, addon: ADDON_NAME, version: VERSION }));

module.exports = app;

if (require.main === module) {
  const port = process.env.PORT || 7000;
  app.listen(port, () => console.log(`[binge-addon] listening on :${port}`));
}
