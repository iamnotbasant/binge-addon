// Binge Addon — stream fan-out (design §7.1).
// Sources: Torrentio + Torz + Meteor + TorrentsDB + Comet
// (torrents) + HdHub + PenguPlay (direct HTTP; v1.6.7, only when
// PENGUPLAY_URL is set — basant's personal account URL, env-only,
// never in the repo). Meteor/TorrentsDB added v1.7.4 (17 Dec 2026,
// live-probed: Meteor Dangal 235 rows/81 Hindi, TorrentsDB ~1.5 s).
// Torz added v1.7.8 (Reddit research: best free scraper; P2P store
// config in the path, no debrid key — live-probed Dangal 41 rows/
// 1.7 s). MediaFusion DROPPED (see DEPLOY.md).
// Per-source timeout 3.5 s, hard overall deadline ~7 s returning
// partials, plus v1.7.4 early-return once enough good streams are
// in (see earlyReturnReady). A failing source never fails the whole
// response; outcomes are logged server-side.

'use strict';

const { processSourceStreams, compareParsed, compareCam, dedupe, extractDisplayName, sizeBytes } = require('./parse');

const PER_SOURCE_TIMEOUT_MS = 3500;
const OVERALL_DEADLINE_MS = 7000;
const MAX_INPUT_PER_SOURCE = 150;
const CIRCUIT_BREAKER_MINUTES = 5;
const CIRCUIT_BREAKER_FAILURES = 3;

const HDHUB_CONFIG =
  'eyJ0b3Jib3giOiJ1bnNldCIsInF1YWxpdGllcyI6IjIxNjBwLDEwODBwLDcyMHAiLCJzb3J0IjoiZGVzYyJ9';

const SOURCES = [
  { name: 'torrentio', base: 'https://torrentio.strem.fun' },
  // Torz P2P config: base64({"stores":[{"c":"p2p","t":""}]}) — the
  // experimental P2P store, no debrid token (verified live v1.7.8).
  { name: 'torz', base: 'https://stremthru.13377001.xyz/stremio/torz/eyJzdG9yZXMiOlt7ImMiOiJwMnAiLCJ0IjoiIn1dfQ==' },
  { name: 'meteor', base: 'https://meteorfortheweebs.midnightignite.me' },
  { name: 'torrentsdb', base: 'https://torrentsdb.com' },
  { name: 'comet', base: 'https://comet.elfhosted.com' },
  { name: 'hdhub', base: `https://hdhub.thevolecitor.qzz.io/${HDHUB_CONFIG}` },
  // PencariMovie shared instance (v1.7.9): Telegram-hosted direct
  // HTTP links, no account/key. Cold first-hit can exceed the 3.5 s
  // timeout; warm ~1.2 s (probed 18 Dec 2026).
  { name: 'pencari', base: 'https://stream1.pencarimovie.com' },
];

// PenguPlay's base carries basant's personal auth token, so it comes
// from the environment (Vercel env var PENGUPLAY_URL, set to his
// manifest URL) and is read per request — rotating it needs no
// deploy, and the public repo never contains it. Unset = source off.
function allSources() {
  const raw = (process.env.PENGUPLAY_URL || '').trim();
  if (!raw) return SOURCES;
  const base = raw.replace(/\/manifest\.json$/, '').replace(/\/$/, '');
  return [...SOURCES, { name: 'penguplay', base }];
}

// In-memory circuit breaker (per instance; Vercel instances are short-lived,
// so this only protects a hot instance from burning 3.5 s per request).
const breaker = new Map(); // name -> { failures, blockedUntil }

function disabledSources() {
  const raw = process.env.DISABLE_SOURCES || '';
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

function isBlocked(name) {
  const b = breaker.get(name);
  if (!b) return false;
  if (b.blockedUntil && Date.now() < b.blockedUntil) return true;
  if (b.blockedUntil && Date.now() >= b.blockedUntil) {
    breaker.set(name, { failures: 0, blockedUntil: 0 });
  }
  return false;
}

function recordOutcome(name, ok) {
  const b = breaker.get(name) || { failures: 0, blockedUntil: 0 };
  if (ok) {
    breaker.set(name, { failures: 0, blockedUntil: 0 });
  } else {
    b.failures += 1;
    if (b.failures >= CIRCUIT_BREAKER_FAILURES) {
      b.blockedUntil = Date.now() + CIRCUIT_BREAKER_MINUTES * 60 * 1000;
      console.log(`[binge-addon] circuit-breaker: ${name} blocked for ${CIRCUIT_BREAKER_MINUTES} min after ${b.failures} consecutive failures`);
    }
    breaker.set(name, b);
  }
}

async function fetchSource(source, type, id, opts = {}) {
  const started = Date.now();
  const url = `${source.base}/stream/${type}/${id}.json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PER_SOURCE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'BingeAddon/1.0.1 (Stremio addon)' },
    });
    const latency = Date.now() - started;
    if (res.status !== 200) {
      console.log(`[binge-addon] source=${source.name} status=${res.status} count=0 latencyMs=${latency}`);
      recordOutcome(source.name, false);
      return { name: source.name, ok: false, streams: [], cam: [], status: res.status, latencyMs: latency };
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      console.log(`[binge-addon] source=${source.name} status=200 count=0 latencyMs=${latency} error=bad-json`);
      recordOutcome(source.name, false);
      return { name: source.name, ok: false, streams: [], cam: [], status: 200, latencyMs: latency };
    }
    if (!json || !Array.isArray(json.streams)) {
      console.log(`[binge-addon] source=${source.name} status=200 count=0 latencyMs=${latency} error=bad-shape`);
      recordOutcome(source.name, false);
      return { name: source.name, ok: false, streams: [], cam: [], status: 200, latencyMs: latency };
    }
    const input = json.streams.slice(0, MAX_INPUT_PER_SOURCE);
    const { kept, cam, dropped } = processSourceStreams(source.name, input, opts);
    console.log(`[binge-addon] source=${source.name} status=200 raw=${json.streams.length} kept=${kept.length} cam=${cam.length} dropped=${JSON.stringify(dropped)} latencyMs=${latency}`);
    recordOutcome(source.name, true);
    return { name: source.name, ok: true, streams: kept, cam, status: 200, latencyMs: latency };
  } catch (e) {
    const latency = Date.now() - started;
    const reason = e.name === 'AbortError' ? 'timeout' : String(e.message || e);
    console.log(`[binge-addon] source=${source.name} status=error count=0 latencyMs=${latency} error=${reason}`);
    recordOutcome(source.name, false);
    return { name: source.name, ok: false, streams: [], cam: [], status: 'error', latencyMs: latency };
  } finally {
    clearTimeout(timer);
  }
}

// Early-return (v1.7.4, basant 17 Dec 2026: detail page "bahut load
// le raha hai" — AIOStreams-style dynamic fetching): the list no
// longer waits for every source once enough good streams are in.
// ALL must hold: (a) ≥2 enabled sources settled, (b) ≥1 torrent
// source settled WITH kept streams (torrent-top order needs a real
// torrent block), (c) ≥8 kept clean Hindi streams across settled
// sources, (d) v1.8.0: ≥2 direct-HTTP sources settled (see below).
// Never early-returns on English-only/CAM-only lists —
// those wait for all sources or the 7 s deadline, so a slow source
// carrying the only Hindi rows is never cut off.
//
// (d) Direct-HTTP condition (v1.8.0, basant 18 Dec 2026 "Karo add"):
// PencariMovie (v1.7.9) probed 53 Hindi rows on Dangal yet never
// appeared live — fast torrents met the quota before any direct
// source settled. Basant wants direct-link rows (PencariMovie /
// HdHub / PenguPlay) visible in the list, not just torrent backup
// depth, and accepted a slightly slower list for it. So early-
// return also waits until ≥2 enabled direct sources have SETTLED
// (answered, failed, or timed out — kept streams not required, so
// a dead direct source can only delay the list to its own 3.5 s
// timeout, never hang it). Two, not one: live check 18 Dec showed
// HdHub (~0.9 s) always settles first and satisfied a ≥1 rule
// before PencariMovie (~1.4–1.9 s) answered — its rows still never
// appeared. Waived down to however many direct sources are
// enabled (0 enabled = condition off). Cost when direct sources
// are slow: ~0.5–1.5 s extra, still far under the old ~4 s
// wait-for-all.
const TORRENT_SOURCES = new Set(['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet']);
const DIRECT_SOURCES = new Set(['hdhub', 'pencari', 'penguplay']);
const EARLY_MIN_SETTLED = 2;
const EARLY_MIN_HINDI_CLEAN = 8;
function earlyReturnReady(collected, activeNames) {
  if (!collected || collected.length < EARLY_MIN_SETTLED) return false;
  const torrentIn = collected.some((r) => TORRENT_SOURCES.has(r.name) && r.streams && r.streams.length > 0);
  // v1.8.8 direct-first: torrent rows sit last, so once direct
  // sources alone carry the Hindi quota, don't wait on slow torrent
  // sources (checked below after counting).
  // Default (no active list supplied): assume direct sources are
  // enabled, so the v1.8.0 condition applies — production always
  // passes the real active list.
  const active = activeNames || [...TORRENT_SOURCES, ...DIRECT_SOURCES];
  const directNeeded = Math.min(2, active.filter((n) => DIRECT_SOURCES.has(n)).length);
  const directSettled = collected.filter((r) => DIRECT_SOURCES.has(r.name)).length;
  if (directSettled < directNeeded) return false;
  // v1.8.8: PenguPlay is the top direct preference — if enabled,
  // wait for it to settle (its own 3.5 s timeout bounds the wait),
  // else HdHub+PencariMovie meet the quota first and PenguPlay
  // rows never appear (live Dangal: 0 PenguPlay rows).
  if (active.includes('penguplay') && !collected.some((r) => r.name === 'penguplay')) return false;
  let hindi = 0;
  let hindiDirect = 0;
  for (const r of collected) {
    for (const p of r.streams || []) {
      if (p.langs && p.langs.has('hindi')) {
        hindi++;
        if (DIRECT_SOURCES.has(r.name)) hindiDirect++;
      }
    }
  }
  if (hindiDirect >= EARLY_MIN_HINDI_CLEAN) return true;
  if (!torrentIn) return false;
  return hindi >= EARLY_MIN_HINDI_CLEAN;
}

// Fan-out with early-return + a hard overall deadline: at ~7 s,
// return partials collected so far regardless of pending sources
// (§7.1); earlier when earlyReturnReady fires.
async function fetchAllStreams(type, id, opts = {}) {
  // v2.1.0: opts.disabled (Set of source names from the dashboard config)
  // adds to DISABLE_SOURCES; opts.maxRes caps resolution (profile
  // ceiling). v1.2.7: opts.profileCfg (resolved profile cfg) flows
  // through to processSourceStreams for the profile sort.
  const disabled = new Set(disabledSources());
  for (const n of (opts.disabled || [])) disabled.add(n);
  const sources = allSources();
  const active = sources.filter((s) => !disabled.has(s.name) && !isBlocked(s.name));
  for (const s of sources) {
    if (disabled.has(s.name)) console.log(`[binge-addon] source=${s.name} skipped (DISABLE_SOURCES)`);
    else if (isBlocked(s.name)) console.log(`[binge-addon] source=${s.name} skipped (circuit-breaker)`);
  }
  const collected = [];
  const activeNames = active.map((s) => s.name);
  let early = false;
  let wake;
  const earlySignal = new Promise((resolve) => { wake = resolve; });
  const pending = active.map((s) =>
    fetchSource(s, type, id, opts).then((r) => {
      collected.push(r);
      if (!early && collected.length < active.length && earlyReturnReady(collected, activeNames)) {
        early = true;
        wake();
      }
    })
  );
  const deadline = new Promise((resolve) => setTimeout(resolve, OVERALL_DEADLINE_MS));
  await Promise.race([Promise.allSettled(pending), deadline, earlySignal]);
  const total = collected.reduce((n, r) => n + r.streams.length, 0);
  if (collected.length === 0) {
    console.log(`[binge-addon] stream ${type}/${id}: ALL sources failed or timed out`);
  } else {
    console.log(`[binge-addon] stream ${type}/${id}: ${collected.length}/${sources.length} sources answered${early ? ' (early-return)' : ''}, ${total} streams before merge`);
  }
  return collected;
}

module.exports = { fetchAllStreams, mergeStreamResults, mergeDuplicates, healthCheckDemote, SOURCES, allSources, PER_SOURCE_TIMEOUT_MS, OVERALL_DEADLINE_MS, earlyReturnReady, EARLY_MIN_HINDI_CLEAN };

// Merge duplicate rows (v1.6.3): the same file on several hosts
// (HdHub serves one file on 4 hosts; Torrentio re-uploads the same
// file) shows as 4 identical rows. Rows sharing the locked display
// name + resolution + exact size + audio languages collapse to ONE.
// The kept copy is the best-ranked one (list is pre-sorted); the one
// override is host choice WITHIN HdHub: a pixeldrain copy (links
// never expire) replaces another HdHub host copy. It never replaces
// a torrent copy — since v1.7.0 torrents rank first and basant
// wants the torrent row on top. Only rows with a KNOWN size
// and resolution merge — a row with no size/res (e.g. the HubCDN
// blanks) is never merged, because two different files could share
// its key. Runs AFTER the sort, so the kept copy is the best-ranked
// one; the cap then counts unique rows, not duplicates.
function duplicateKey(p) {
  if (!p.resolution || !p.size) return null;
  const name = extractDisplayName(p.displayTitle) || p.displayTitle || '';
  const bytes = sizeBytes(p.size);
  if (!bytes) return null;
  const langs = [...(p.audioLangs || p.langs || [])].sort().join('+');
  return `${name}|${p.resolution}|${bytes}|${langs}`;
}
function isPixeldrain(p) {
  const u = (p.raw && p.raw.url) || '';
  return typeof u === 'string' && u.includes('pixeldrain.dev');
}
function mergeDuplicates(list) {
  const seen = new Map();
  const out = [];
  let merged = 0;
  for (const p of list) {
    const key = duplicateKey(p);
    if (!key) { out.push(p); continue; }
    const existing = seen.get(key);
    if (!existing) { seen.set(key, p); out.push(p); continue; }
    merged++;
    if (isPixeldrain(p) && existing.source === 'hdhub' && !isPixeldrain(existing)) {
      out[out.indexOf(existing)] = p;
      seen.set(key, p);
    }
  }
  return { list: out, merged };
}

// Merge per-source results into the final stream list (v1.1.2 CAM rule):
// clean streams from ALL sources first; the CAM pool is used ONLY when
// the merged clean list is empty AFTER dedupe. Returns
// { parsed: [parsed], usedCam: bool } — callers format + log the path.
// v1.2.7: `cmps` carries the profile comparators ({ compare,
// compareCam }); without it the desktop comparators are used, so
// existing callers (and tests) are unchanged. The sort runs on the
// FULL merged list BEFORE the cap slice — a Remux/CAM-heavy tail can
// never eat the top slots (the 1.2.4-era invariant, kept for all
// profiles).
function mergeStreamResults(results, cap, cmps) {
  const compare = (cmps && cmps.compare) || compareParsed;
  const compareCamFn = (cmps && cmps.compareCam) || compareCam;
  const clean = [];
  const cam = [];
  for (const r of results || []) {
    if (r.streams) clean.push(...r.streams);
    if (r.cam) cam.push(...r.cam);
  }
  clean.sort(compare);
  const dedupedClean = dedupe(clean);
  const mergedClean = mergeDuplicates(dedupedClean);
  if (mergedClean.merged) console.log(`[binge-addon] mergeStreamResults: merged ${mergedClean.merged} duplicate rows`);
  // v1.8.8: per-source cap 12 with backfill — PencariMovie alone
  // returned 36/40 rows on Dangal, flooding out other sources.
  // Best 12 per source first (list pre-sorted), overflow backfills
  // remaining slots so single-source titles still reach the cap.
  const perSource = new Map();
  const firstPass = [];
  const overflow = [];
  for (const p of mergedClean.list) {
    const n = (perSource.get(p.source) || 0) + 1;
    perSource.set(p.source, n);
    (n <= 12 ? firstPass : overflow).push(p);
  }
  const parsedClean = [...firstPass, ...overflow].slice(0, cap);
  if (parsedClean.length) return { parsed: parsedClean, usedCam: false };
  cam.sort(compareCamFn);
  const dedupedCam = dedupe(cam);
  const mergedCam = mergeDuplicates(dedupedCam);
  if (mergedCam.merged) console.log(`[binge-addon] mergeStreamResults: merged ${mergedCam.merged} duplicate CAM rows`);
  return { parsed: mergedCam.list.slice(0, cap), usedCam: true };
}

// Top-stream health-check (v1.7.8, basant's standing ask since
// 13 Dec 2026: "working stream sabse upper jaye or not working
// nhi"; Reddit research 17 Dec: health-check before the list
// populates). After merge+sort, the top HEALTH_TOP_N direct-HTTP
// rows (HdHub/PenguPlay — torrents carry no URL to probe) are
// probed in parallel: HEAD first, range GET (bytes=0-0) fallback
// when HEAD answers 405/403 (some hosts refuse HEAD but serve the
// file). FAIL-OPEN: only a definitive 404/410/5xx demotes; timeouts,
// 403s and network errors keep rank (a host blocking probes is not
// a dead link). Demoted rows move below every non-demoted row,
// relative order kept — demoted, never dropped (hubcloud precedent).
// Whole check is budget-capped (HEALTH_BUDGET_MS) so it cannot undo
// the v1.7.4 early-return speed; the 240 s stream edge-cache caches
// the result with the list. opts.fetchFn is injectable for tests.
const HEALTH_TOP_N = 12; // v1.8.8: probe more direct rows for latency ranking
const HEALTH_BUDGET_MS = 800;
const HEALTH_SOURCES = new Set(['hdhub', 'pencari', 'penguplay']);
async function probeUrl(url, headers, fetchFn, deadlineMs) {
  const attempt = async (method, extraHeaders) => {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const res = await fetchFn(url, {
        method,
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'User-Agent': 'BingeAddon/1.0.1 (Stremio addon)', ...headers, ...extraHeaders },
      });
      // Drain/cancel the body so the socket frees immediately — a
      // range GET that ignores Range would otherwise stream the file.
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      return res.status;
    } catch (e) {
      return null; // timeout / network — fail-open
    } finally {
      clearTimeout(timer);
    }
  };
  let status = await attempt('HEAD', {});
  if (status === 405 || status === 403) {
    const getStatus = await attempt('GET', { Range: 'bytes=0-0' });
    if (getStatus !== null) status = getStatus;
  }
  return status;
}
async function healthCheckDemote(parsed, opts = {}) {
  const fetchFn = opts.fetchFn || fetch;
  const budgetMs = typeof opts.budgetMs === 'number' ? opts.budgetMs : HEALTH_BUDGET_MS;
  const topN = typeof opts.topN === 'number' ? opts.topN : HEALTH_TOP_N;
  const candidates = [];
  for (const p of parsed || []) {
    if (candidates.length >= topN) break;
    if (HEALTH_SOURCES.has(p.source) && p.raw && typeof p.raw.url === 'string' && p.raw.url) {
      candidates.push(p);
    }
  }
  if (!candidates.length) return { parsed, demoted: 0 };
  const deadlineMs = Date.now() + budgetMs;
  const verdicts = await Promise.all(candidates.map(async (p) => {
    const proxyHeaders = (p.raw.behaviorHints && p.raw.behaviorHints.proxyHeaders
      && p.raw.behaviorHints.proxyHeaders.request) || {};
    const t0 = Date.now();
    const status = await probeUrl(p.raw.url, proxyHeaders, fetchFn, deadlineMs);
    p.healthMs = Date.now() - t0; // v1.8.8 fastest-first latency
    const dead = status === 404 || status === 410 || (status !== null && status >= 500);
    if (dead) p.healthDead = true;
    return { p, status, dead };
  }));
  const deadSet = new Set(verdicts.filter((v) => v.dead).map((v) => v.p));
  if (!deadSet.size) return { parsed, demoted: 0, probed: verdicts.length };
  for (const v of verdicts) {
    if (v.dead) console.log(`[binge-addon] health-check: demoting ${v.p.source} row (HTTP ${v.status}) "${v.p.displayTitle || ''}"`);
  }
  const alive = parsed.filter((p) => !deadSet.has(p));
  const dead = parsed.filter((p) => deadSet.has(p));
  return { parsed: [...alive, ...dead], demoted: dead.length, probed: verdicts.length };
}
