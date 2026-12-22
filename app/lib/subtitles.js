// Binge Addon — subtitles (v2.0.0, basant 22 Dec 2026).
//
// Research (Reddit r/StremioAddons + 2026 guides): free finders are
// OpenSubtitles v3 (official, no key needed on the public addon
// endpoint, deepest database), SubDL/SubSource/Wyzie (free API key
// required — Wyzie probed 401 without key), SubSense/Community
// (aggregators, own hosting/account). Best free no-key route that
// can live INSIDE Binge: proxy OpenSubtitles v3's public subtitles
// endpoint by IMDb id, keep Hindi + English only (basant's
// languages; the raw list is 100+ rows in 30+ languages), Hindi
// first. Probed 22 Dec 2026: Dangal 144 rows (hin 1, eng 17),
// The Creator 97 (eng 10), Dhindora S2E5 7 (eng 1), ~0.9-1.3 s.
'use strict';

const OS_BASE = 'https://opensubtitles-v3.strem.io';
const LANG_ORDER = { hin: 0, eng: 1 };
const CAP = 30;
const cache = new Map(); // key -> {at, subtitles}
const TTL_MS = 6 * 60 * 60 * 1000;

function shapeSubtitles(raw) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    if (!s || !s.url || !(s.lang in LANG_ORDER)) continue;
    const key = `${s.lang}|${s.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `binge-${s.id || out.length}`,
      url: s.url,
      lang: s.lang,
      // Release name helps Nuvio/users pick the sync-matching file.
      ...(s.movieReleaseName ? { releaseName: s.movieReleaseName } : {}),
    });
  }
  out.sort((a, b) => LANG_ORDER[a.lang] - LANG_ORDER[b.lang]);
  return out.slice(0, CAP);
}

async function fetchSubtitles(type, id, fetchFn = fetch) {
  const key = `${type}/${id}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.subtitles;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetchFn(`${OS_BASE}/subtitles/${type}/${encodeURIComponent(id)}.json`, {
      headers: { 'User-Agent': 'BingeAddon/2.0.0' },
      signal: ctrl.signal,
    });
    if (!res.ok) return [];
    const data = await res.json();
    const subtitles = shapeSubtitles(data && data.subtitles);
    if (cache.size > 200) cache.clear();
    cache.set(key, { at: Date.now(), subtitles });
    return subtitles;
  } catch (e) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchSubtitles, shapeSubtitles, OS_BASE };
