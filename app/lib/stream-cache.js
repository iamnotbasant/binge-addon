// Binge Addon — bounded in-memory stream cache (v1.9.9).
//
// The 240 s edge cache (lib/http-cache.js) only helps when the
// request lands on a POP that already holds the response; repeat
// opens from another POP re-ran the whole source fan-out. This
// per-instance cache covers the hot-instance case: key
// profile:type:id, max 100 entries (oldest evicted), fresh 240 s
// (matching the edge max-age), then stale-while-revalidate for a
// further 600 s — serve the stale list instantly and refresh in
// the background (deduped per key). On Vercel the background
// refresh may be frozen after the response; that is safe, the
// stale list was already served and the next request retries.
// Empty lists are cached fresh-only for 60 s (a fresh release's
// streams must appear quickly, same rule as the edge policy).
// Concurrent misses for one key share a single computation.
'use strict';

function createStreamCache(opts = {}) {
  const max = opts.max || 100;
  const freshMs = opts.freshMs || 240 * 1000;
  const staleMs = opts.staleMs || 600 * 1000;
  const emptyFreshMs = opts.emptyFreshMs || 60 * 1000;
  const now = opts.now || Date.now;
  const entries = new Map(); // key -> { at, streams }
  const inflight = new Map(); // key -> Promise<streams>

  function store(key, streams) {
    entries.delete(key);
    entries.set(key, { at: now(), streams });
    while (entries.size > max) {
      entries.delete(entries.keys().next().value); // oldest first
    }
  }

  function compute(key, computeFn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve()
      .then(computeFn)
      .then((streams) => {
        inflight.delete(key);
        store(key, streams);
        return streams;
      }, (e) => {
        inflight.delete(key);
        throw e;
      });
    inflight.set(key, p);
    return p;
  }

  // Returns { streams, cache: 'hit' | 'stale' | 'miss' }.
  async function get(key, computeFn) {
    const hit = entries.get(key);
    if (hit) {
      const age = now() - hit.at;
      const freshFor = hit.streams.length ? freshMs : emptyFreshMs;
      if (age < freshFor) {
        entries.delete(key); // LRU touch
        entries.set(key, hit);
        return { streams: hit.streams, cache: 'hit' };
      }
      if (hit.streams.length && age < freshMs + staleMs) {
        // Serve stale now, refresh behind it (errors keep stale).
        compute(key, computeFn).catch(() => {});
        return { streams: hit.streams, cache: 'stale' };
      }
      entries.delete(key);
    }
    const streams = await compute(key, computeFn);
    return { streams, cache: 'miss' };
  }

  return {
    get,
    size: () => entries.size,
    has: (key) => entries.has(key),
    clear: () => { entries.clear(); inflight.clear(); },
  };
}

module.exports = { createStreamCache };
