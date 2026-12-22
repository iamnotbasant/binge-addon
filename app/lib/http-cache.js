// Binge Addon — explicit Cache-Control per route (v1.9.9).
//
// Why middleware wrapping res.end: the stremio-addon-sdk router
// sets Cache-Control itself from the handler's cacheMaxAge /
// staleRevalidate / staleError fields (max-age + stale-* + public,
// NO s-maxage) and overwrites any header set earlier. It finishes
// with res.end(JSON.stringify(resp)), so wrapping res.end and
// setting the final header just before the original end runs is
// the one place that reliably wins — for SDK routes AND the plain
// Express routes (manifest, ?search=), whose res.json also ends
// through res.end. Verified locally with curl -I (DEPLOY.md v1.9.9).
//
// Policy (Antigravity speed review, 22 Dec 2026):
//   stream non-empty  max-age=240 s-maxage=300 SWR=600 SIE=600
//   stream empty      max-age=60  s-maxage=60  SWR=120 SIE=120
//   meta              max-age=86400 s-maxage=86400 SWR=86400 SIE=86400
//   meta null         short (60/60/120) — an unresolved title must
//                     not stay unresolved at the edge for a day
//   catalog + search  max-age=300 s-maxage=300 SWR=900 SIE=900
//   manifest          max-age=0 s-maxage=300 SWR=600 SIE=600
//                     (clients always revalidate the manifest so a new
//                     version/catalog set shows immediately; the edge
//                     may still serve it stale-while-revalidate)
// Anything else (admin, badges, health, errors) is left untouched.
'use strict';

const CC = {
  stream: 'public, max-age=240, s-maxage=300, stale-while-revalidate=600, stale-if-error=600',
  streamEmpty: 'public, max-age=60, s-maxage=60, stale-while-revalidate=120, stale-if-error=120',
  meta: 'public, max-age=300, s-maxage=86400, stale-while-revalidate=86400, stale-if-error=86400', // v2.0.2 client revalidates so prewarm fires on repeat opens; edge still 1d
  metaNull: 'public, max-age=60, s-maxage=60, stale-while-revalidate=120, stale-if-error=120',
  catalog: 'public, max-age=300, s-maxage=300, stale-while-revalidate=900, stale-if-error=900',
  manifest: 'public, max-age=0, s-maxage=300, stale-while-revalidate=600, stale-if-error=600',
  subtitles: 'public, max-age=21600, s-maxage=21600, stale-while-revalidate=21600, stale-if-error=21600',
};

// urlPath: pathname only (no query). body: parsed JSON object or null.
// Returns the Cache-Control value, or null to leave the response alone.
function cacheControlFor(urlPath, body) {
  if (typeof urlPath !== 'string') return null;
  if (urlPath === '/manifest.json') return CC.manifest;
  if (/^\/stream\/[^/]+\/[^/]+\.json$/.test(urlPath)) {
    const n = body && Array.isArray(body.streams) ? body.streams.length : 0;
    return n > 0 ? CC.stream : CC.streamEmpty;
  }
  if (/^\/meta\/[^/]+\/[^/]+\.json$/.test(urlPath)) {
    return body && body.meta ? CC.meta : CC.metaNull;
  }
  if (/^\/subtitles\/[^/]+\/[^/]+\.json$/.test(urlPath)) return CC.subtitles;
  if (/^\/catalog\/[^/]+\/.+\.json$/.test(urlPath)) return CC.catalog;
  return null;
}

function cacheHeadersMiddleware(req, res, next) {
  const origEnd = res.end;
  res.end = function (chunk, encoding, cb) {
    try {
      // Only successful JSON-ish responses get the policy; errors
      // (404 unknown profile, 500) keep whatever they already have.
      if (res.statusCode === 200 && !res.headersSent) {
        const urlPath = String(req.url || '').split('?')[0];
        let body = null;
        const text = typeof chunk === 'string' ? chunk
          : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null;
        if (text) {
          try { body = JSON.parse(text); } catch (e) { body = null; }
        }
        const cc = cacheControlFor(urlPath, body);
        if (cc) res.setHeader('Cache-Control', cc);
      }
    } catch (e) { /* cache headers must never break a response */ }
    return origEnd.call(this, chunk, encoding, cb);
  };
  next();
}

module.exports = { CC, cacheControlFor, cacheHeadersMiddleware };
