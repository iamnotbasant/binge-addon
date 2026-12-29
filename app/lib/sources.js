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

const PER_SOURCE_TIMEOUT_MS = 3000;
const OVERALL_DEADLINE_MS = 5500;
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
  // v1.9.9: fan-out abort (early-return / deadline) cancels losing
  // source fetches instead of leaving them running against the
  // instance. An externally-aborted fetch is NOT a source failure:
  // no circuit-breaker record (see catch below).
  let externallyAborted = false;
  const onExternalAbort = () => { externallyAborted = true; controller.abort(); };
  if (opts.signal) {
    if (opts.signal.aborted) onExternalAbort();
    else opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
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
    const { kept, cam, dropped } = processSourceStreams(source.name, input, { ...opts, type });
    console.log(`[binge-addon] source=${source.name} status=200 raw=${json.streams.length} kept=${kept.length} cam=${cam.length} dropped=${JSON.stringify(dropped)} latencyMs=${latency}`);
    recordOutcome(source.name, true);
    return { name: source.name, ok: true, streams: kept, cam, status: 200, latencyMs: latency };
  } catch (e) {
    const latency = Date.now() - started;
    if (externallyAborted) {
      return { name: source.name, ok: false, aborted: true, streams: [], cam: [], status: 'aborted', latencyMs: latency };
    }
    const reason = e.name === 'AbortError' ? 'timeout' : String(e.message || e);
    console.log(`[binge-addon] source=${source.name} status=error count=0 latencyMs=${latency} error=${reason}`);
    recordOutcome(source.name, false);
    return { name: source.name, ok: false, streams: [], cam: [], status: 'error', latencyMs: latency };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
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
const HDHUB_WAIT_MS = 2200;
function earlyReturnReady(collected, activeNames, elapsedMs) {
  if (!collected || !collected.length) return false;
  // (EARLY_MIN_SETTLED is enforced on the clean-quota path below;
  // the v1.9.9 CAM-only path has its own direct-settled conditions.)
  const torrentIn = collected.some((r) => TORRENT_SOURCES.has(r.name) && r.streams && r.streams.length > 0);
  const active = activeNames || [...TORRENT_SOURCES, ...DIRECT_SOURCES];
  // v1.9.6 (basant video 22 Dec 2026, "Finding streams" 16 s):
  // v1.9.2's all-direct-settled wait let the slowest direct source
  // (cold PencariMovie/PenguPlay) gate every list. Now ≥2 direct
  // settled + Hindi quota fires; HdHub specifically is awaited
  // only up to HDHUB_WAIT_MS (its CAM rows must show, basant
  // order — HdHub normally answers ~1 s, so this rarely binds).
  const directNeeded = Math.min(2, active.filter((n) => DIRECT_SOURCES.has(n)).length);
  const directSettled = collected.filter((r) => DIRECT_SOURCES.has(r.name)).length;
  if (directSettled < directNeeded) return false;
  if (active.includes('hdhub') && !collected.some((r) => r.name === 'hdhub')
    && (elapsedMs === undefined || elapsedMs < HDHUB_WAIT_MS)) return false;
  let hindi = 0;
  let hindiDirect = 0;
  let hindiCam = 0;
  for (const r of collected) {
    for (const p of r.streams || []) {
      if (p.langs && p.langs.has('hindi')) {
        hindi++;
        if (DIRECT_SOURCES.has(r.name)) hindiDirect++;
      }
    }
    for (const p of r.cam || []) {
      if (p.langs && p.langs.has('hindi')) hindiCam++;
    }
  }
  // v1.9.9 CAM-only early exit: a brand-new title whose only Hindi
  // offering is CAM/HDTC used to wait for every torrent source (or
  // the deadline) because the clean-Hindi quota can never fire.
  // Once the direct sources have spoken — ALL enabled direct
  // settled, or HdHub settled + >=2 direct settled (HdHub CAM
  // visibility stays locked, HDHUB_WAIT_MS unchanged) — and a
  // Hindi CAM row exists with NO clean Hindi row yet, return now;
  // pending torrents would only add last-ranked depth. If clean
  // Hindi exists the normal quota path below decides.
  const directEnabled = active.filter((n) => DIRECT_SOURCES.has(n)).length;
  const hdhubSettled = collected.some((r) => r.name === 'hdhub');
  if (hindi === 0 && hindiCam > 0 && directEnabled > 0
    && (directSettled >= directEnabled || (hdhubSettled && directSettled >= 2))) {
    return true;
  }
  if (collected.length < EARLY_MIN_SETTLED) return false;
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
  const startedAt = Date.now();
  let early = false;
  let wake;
  const earlySignal = new Promise((resolve) => { wake = resolve; });
  const checkEarly = () => {
    if (!early && collected.length < active.length
      && earlyReturnReady(collected, activeNames, Date.now() - startedAt)) {
      early = true;
      wake();
    }
  };
  // v1.9.9: one AbortController for the whole fan-out — on
  // early-return or deadline the losing source fetches are
  // cancelled (not recorded as failures, see fetchSource).
  const fanout = new AbortController();
  const pending = active.map((s) =>
    fetchSource(s, type, id, { ...opts, signal: fanout.signal }).then((r) => {
      if (!r.aborted) collected.push(r);
      checkEarly();
    })
  );
  // v1.9.6: HdHub-wait expiry must re-check even if no source
  // settles at that moment (quota met, only HdHub pending).
  const hdhubTimer = setTimeout(checkEarly, HDHUB_WAIT_MS + 50);
  let deadlineTimer = null;
  const deadline = new Promise((resolve) => {
    deadlineTimer = setTimeout(resolve, OVERALL_DEADLINE_MS);
  });
  await Promise.race([Promise.allSettled(pending), deadline, earlySignal]);
  clearTimeout(hdhubTimer);
  clearTimeout(deadlineTimer); // v1.9.9: no stray 5.5 s timer per request
  fanout.abort();
  const total = collected.reduce((n, r) => n + r.streams.length, 0);
  if (collected.length === 0) {
    console.log(`[binge-addon] stream ${type}/${id}: ALL sources failed or timed out`);
  } else {
    console.log(`[binge-addon] stream ${type}/${id}: ${collected.length}/${sources.length} sources answered${early ? ' (early-return)' : ''}, ${total} streams before merge`);
  }
  return collected;
}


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
  // v1.9.2: name normalised (punctuation/case stripped) — HdHub
  // "Avengers Doomsday" and PencariMovie "Avengers: Doomsday" are
  // the same title; one stream list serves one title, so this
  // cannot merge different movies.
  const name = (extractDisplayName(p.displayTitle) || p.displayTitle || '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '');
  const bytes = sizeBytes(p.size);
  if (!bytes) return null;
  const langs = [...(p.audioLangs || p.langs || [])].sort().join('+');
  // v1.9.2: print identity in the key — a clean WEB-DL, a V2 HDTC
  // and a V3 HDTC of the same size are DIFFERENT prints and must
  // never collapse into one row.
  const print = p.isCam ? `cam:${p.camKind || 'CAM'}:v${p.printVersion || 0}` : 'clean';
  return `${name}|${p.resolution}|${bytes}|${langs}|${print}`;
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
    if (isPixeldrain(p) && existing.source === 'hdhub' && !isPixeldrain(existing)
      && !!p.isCam === !!existing.isCam) {
      out[out.indexOf(existing)] = p;
      seen.set(key, p);
    } else if (p.isCam && p.source === 'hdhub' && existing.source === 'pencari') {
      // v1.9.2: same CAM print on HdHub + PencariMovie collapses
      // to the HdHub copy (basant: HdHub rows dikhne chahiye;
      // pixeldrain host is the stable one).
      out[out.indexOf(existing)] = p;
      seen.set(key, p);
    }
  }
  return { list: out, merged };
}

// Merge per-source results into the final stream list. v1.9.2
// (basant 22 Dec 2026: "HDTC etc jo bhi hai sab kuch" dikhao,
// latest upar): CAM/HDTC rows are NO LONGER hidden when clean
// rows exist (reverses v1.1.2 last-resort hiding). Clean + CAM
// merge into ONE list; the comparator orders transport first
// (v2.3.0 direct before torrent), then language, clean above
// CAM within the language, latest print (Version)
// first within CAM — CAM rows stay visible below clean rows of
// the same language, clearly marked in the Quality line, and a
// CAM-only title's best CAM is #1. Returns { parsed, usedCam }
// where usedCam means every returned row is CAM (log label only).
// v1.2.7: `cmps` carries the profile comparators ({ compare,
// compareCam }); without it the desktop comparators are used.
// The sort runs on the FULL merged list BEFORE the cap slice.
function mergeStreamResults(results, cap, cmps) {
  const compare = (cmps && cmps.compare) || compareParsed;
  const all = [];
  for (const r of results || []) {
    if (r.streams) all.push(...r.streams);
    if (r.cam) all.push(...r.cam);
  }
  all.sort(compare);
  const deduped = dedupe(all);
  const merged = mergeDuplicates(deduped);
  if (merged.merged) console.log(`[binge-addon] mergeStreamResults: merged ${merged.merged} duplicate rows`);
  // v1.8.8: per-source cap 12 with backfill — PencariMovie alone
  // returned 36/40 rows on Dangal, flooding out other sources.
  // Best 12 per source first (list pre-sorted), overflow backfills
  // remaining slots so single-source titles still reach the cap.
  // v1.9.2: cap counts clean+CAM together per source; clean rows
  // sort above same-source CAM, so a source's CAM rows only take
  // cap slots its clean rows did not use — and first-pass CAM
  // rows (e.g. HdHub HDTC on Doomsday) survive ahead of other
  // sources' overflow.
  const perSource = new Map();
  const firstPass = [];
  const overflow = [];
  for (const p of merged.list) {
    const n = (perSource.get(p.source) || 0) + 1;
    perSource.set(p.source, n);
    (n <= 12 ? firstPass : overflow).push(p);
  }
  const parsed = [...firstPass, ...overflow].slice(0, cap);
  return { parsed, usedCam: parsed.length > 0 && parsed.every((p) => p.isCam) };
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
const HEALTH_TOP_N = 20; // v2.0.9: 6 -> 8; v2.1.0: 8 -> 20 (29 Dec laptop log: dead PencariMovie rows at Stream 29-32 were never probed — only the first 8 direct rows were, and the 12 GB HdHub + Hindi torrent ate those slots. Probes run in parallel under the same 1800 ms deadline, so wall time is unchanged; the list cap is 40, so 20 covers every direct row a user plausibly reaches.)
// v1.9.9: hosts that refuse HEAD (403/405) are remembered for
// 30 min per instance — next probe goes straight to the range
// GET instead of paying a doomed HEAD round-trip first.
const HEAD_REFUSED_TTL_MS = 30 * 60 * 1000;
const headRefusedHosts = new Map(); // hostname -> at
function headRefused(url) {
  try {
    const at = headRefusedHosts.get(new URL(url).hostname);
    return !!at && Date.now() - at < HEAD_REFUSED_TTL_MS;
  } catch (e) { return false; }
}
function markHeadRefused(url) {
  try {
    if (headRefusedHosts.size > 200) headRefusedHosts.clear();
    headRefusedHosts.set(new URL(url).hostname, Date.now());
  } catch (e) { /* unparseable URL: nothing to remember */ }
}
// v2.0.9: 900 -> 1800 ms. Pixeldrain HEAD TTFB measured 1.0-2.4 s
// (VM, 27 Dec 2026); at 900 ms healthy Hindi rows randomly got
// slowStart and fell below torrents (Beast Games phone list:
// Hindi direct at #17/#18). Probes run in parallel and return as
// soon as all answer, so the budget only binds on silent hosts.
const HEALTH_BUDGET_MS = 1800;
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
      let contentType = '';
      try { contentType = (res.headers && res.headers.get && res.headers.get('content-type')) || ''; } catch (e) { /* mock */ }
      return { status: res.status, contentType, viaGet: method === 'GET' };
    } catch (e) {
      return null; // timeout / network — fail-open
    } finally {
      clearTimeout(timer);
    }
  };
  if (headRefused(url)) return attempt('GET', { Range: 'bytes=0-0' });
  let probe = await attempt('HEAD', {});
  if (probe && (probe.status === 405 || probe.status === 403)) {
    markHeadRefused(url);
    const getProbe = await attempt('GET', { Range: 'bytes=0-0' });
    if (getProbe !== null) probe = getProbe;
  }
  return probe;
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
    const probe = await probeUrl(p.raw.url, proxyHeaders, fetchFn, deadlineMs);
    const status = probe ? probe.status : null;
    p.healthMs = Date.now() - t0; // v1.8.8 fastest-first latency
    // v1.9.6 SLOW-START DEMOTION (basant video 22 Dec 2026: #1
    // PenguPlay row took 8 s to answer then HTTP 428 — "Starting
    // stream..." black screen 20 s+; HdHub row answered 206 video
    // in 1.3 s). 428/429 join the dead set; a probe that gets NO
    // answer inside the budget marks slowStart — score penalty in
    // parse.js drops it below responsive direct rows.
    // v2.0.9 (Beast Games): a range GET answering 401/403 is a
    // dead/blocked file (pixeldrain 403 JSON at S2E1 #3, HEAD and
    // GET both) — demote. HEAD-only 403 with GET alive still
    // keeps rank. A 200/206 serving HTML/JSON is not a video.
    const ct = (probe && probe.contentType) || '';
    // v2.1.0: 429 is NOT dead — with 20 parallel probes our own
    // burst can rate-limit a healthy host; it marks slowStart
    // (below alive direct, above torrent) instead of healthDead.
    const dead = status === 404 || status === 410 || status === 428
      || (status !== null && status >= 500)
      || (!!probe && probe.viaGet && (status === 401 || status === 403))
      || ((status === 200 || status === 206) && /text\/html|application\/json/i.test(ct));
    if (dead) p.healthDead = true;
    else if (status === null || status === 429) p.slowStart = true;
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

module.exports = { fetchAllStreams, mergeStreamResults, mergeDuplicates, healthCheckDemote, SOURCES, allSources, PER_SOURCE_TIMEOUT_MS, OVERALL_DEADLINE_MS, earlyReturnReady, EARLY_MIN_HINDI_CLEAN, HDHUB_WAIT_MS, HEALTH_TOP_N, HEALTH_BUDGET_MS, breakerState: (name) => breaker.get(name) || null, headRefusedHosts: () => headRefusedHosts, clearHeadRefused: () => headRefusedHosts.clear() };
