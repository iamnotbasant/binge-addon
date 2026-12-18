// Binge Addon — v1.6.7 PenguPlay source (basant, 13 Dec 2026).
//
// Basant sent his personal PenguPlay addon URL (auth token, tied to
// his Google account). It lives ONLY in the Vercel env var
// PENGUPLAY_URL — never in this repo (public) or in fixtures. Code
// reads it per request; unset = source off.
//
// PenguPlay rows (probed live 13 Dec, shapes below): direct HTTP
// links, emoji-line descriptions (🍿 title / 🎞️ spec / 🛰️ source /
// 💾 size / 🎧 audio when known), first row a donate placeholder
// with no url. The 🎞️ spec line describes the rendition served;
// behaviorHints.filename names the source file and can lie (a 1080p
// HLS rendition of a 4K multi-lang file) — parser trusts the spec
// line for resolution/tier/size/languages, filename only for CAM
// detection (PreDVD) and display-year fallback.
//
// Covers:
// (0) manifest — version 1.6.7, 18 catalogs, id unchanged;
// (1) parser units — donate row dropped; unknown-audio BluRay kept
//     as unknown-lang; 🎧 Hindi row is Hindi with filename-year
//     display name; PreDVD filename lands in CAM pool; 4K-filename
//     1080p rendition kept clean on desktop (spec truth);
//     Dhindora episode display name;
// (2) source rank — Torrentio < HdHub < PenguPlay since v1.7.0 in a
//     merged same-language/tier/resolution list;
// (3) format — "Stream N · PenguPlay" line, proxyHeaders passed
//     through, filename "|^|" padding stripped;
// (4) allSources — env unset = 3 sources; env set = PenguPlay
//     appended with /manifest.json stripped.
// Run: node tests/test-v167.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile, formatStream } = require('../app/lib/parse');
const { mergeStreamResults, allSources } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const desk = { maxRes: DEFAULT_PROFILES.desktop.maxRes, profileCfg: DEFAULT_PROFILES.desktop };
const deskCmps = {
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES.desktop),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES.desktop),
};

// Sanitized fixtures: real PenguPlay shapes from the 13 Dec probe,
// fake URLs/hosts, no token anywhere.
const DONATE = {
  name: '✨ | support the project!',
  description: 'donate at pengu.uk/donate (donating removes this message)',
};
const DANGAL_BLURAY_UNKNOWN = {
  name: '🐧 PenguPlay 🧊 1080p • 2Peckle',
  description: '🍿 Dangal (2016)\n🎞️ 1080p • HLS • BluRay • x264 • ~3.0 Mbps\n🛰️ Source: 2Peckle\n💾 3.41 GB',
  url: 'https://pengu.uk/proxy/fake-dangal-hls',
  behaviorHints: {
    notWebReady: true, videoSize: 3410000000,
    filename: 'Dangal.2016.1080p.BluRay.x264-[YTS.AM].mp4|^|1080pHLSBluRayx264~3.0Mbps.pad-2Peckle',
  },
};
const DANGAL_HINDI = {
  name: '🐧 PenguPlay 🧊 1080p • MovieBox',
  description: '🍿 Dangal [Hindi]\n🎞️ 1080p • H.265 • DASH • Hindi dub audio • ~0.4 Mbps\n🛰️ Source: MovieBox\n💾 494 MB\n🎧 Audio: Hindi',
  url: 'https://cdn.example.com/fake-dangal.mpd',
  behaviorHints: {
    notWebReady: true, videoSize: 494000000,
    proxyHeaders: { request: { Referer: 'https://example.com/' } },
    filename: 'Dangal.2016.Hindi.1080p.mpd|^|1080pH.265DASHHindidubaudio.pad-MovieBox',
  },
};
const JAILER_PREDVD = {
  name: '🐧 PenguPlay 🧊 1080p • 2Peckle',
  description: '🍿 Jailer 2 (2026)\n🎞️ 1080p • HLS • x264 • ~2.9 Mbps\n🛰️ Source: 2Peckle\n💾 3.38 GB',
  url: 'https://pengu.uk/proxy/fake-jailer-predvd',
  behaviorHints: {
    notWebReady: true, videoSize: 3380000000,
    filename: 'Jailer 2 2026 Tamil HQ PreDVD - 1080p - x264 - HQ Clean - AAC - 6.5GB.mkv|^|1080pHLSx264.pad-2Peckle',
  },
};
const JAILER_WEBDL_HINDI = {
  name: '🐧 PenguPlay 🧊 1080p • 2Peckle',
  description: '🍿 Jailer 2 (2026)\n🎞️ 1080p • HLS • WEB-DL • HEVC • ~2.9 Mbps\n🛰️ Source: 2Peckle\n💾 3.39 GB\n🎧 Audio: Hindi',
  url: 'https://pengu.uk/proxy/fake-jailer-webdl',
  behaviorHints: {
    notWebReady: true, videoSize: 3390000000,
    filename: 'Jailer 2 2026 4K TRUE WEB-DL - HEVC - DD+5.1 - 640Kbps & AAC [Tel + Tam + Hin + Mal + Kan] - 21GB - ESub.mkv|^|1080pHLSWEB-DL.pad-2Peckle',
  },
};
const DHINDORA_HINDI = {
  name: '🐧 PenguPlay 🧊 1080p • MovieBox',
  description: '📡 Dhindora S1-S2 • S02E05\n🎞️ 1080p • H.265 • DASH • Hindi dub audio • ~0.7 Mbps\n🛰️ Source: MovieBox\n💾 116 MB\n🎧 Audio: Hindi',
  url: 'https://cdn.example.com/fake-dhindora.mpd',
  behaviorHints: {
    notWebReady: true, videoSize: 116000000,
    proxyHeaders: { request: { Referer: 'https://example.com/' } },
    filename: 'Dhindora.S1-S2.2021.S02.E05.Hindi.1080p.mpd|^|1080pH.265DASH.pad-MovieBox',
  },
};

// --- (0) manifest ---
console.log('(0) manifest');
eq(MANIFEST.version, '1.7.9', 'manifest version 1.7.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

// --- (1) parser units ---
console.log('(1) parser units');
{
  const r = processSourceStreams('penguplay',
    [DONATE, DANGAL_BLURAY_UNKNOWN, DANGAL_HINDI], desk);
  eq(r.kept.length, 2, 'donate placeholder dropped, 2 real rows kept');
  eq(r.dropped.noPlayable, 1, 'donate row counted as noPlayable');
  const hindi = r.kept.find((p) => p.langs.has('hindi'));
  check(!!hindi, '🎧 Audio: Hindi row parsed as Hindi');
  eq(hindi && hindi.displayTitle, 'Dangal 2016 Hindi 1080p',
    'Hindi row displayTitle falls back to filename (year) when desc title has none');
  const unknown = r.kept.find((p) => p.unknownLang);
  check(!!unknown, 'no-audio-line BluRay kept as unknown-lang (never invented)');
  eq(unknown && unknown.resolution, 1080, 'resolution from spec line');
  check(unknown && unknown.visual.includes('BluRay'), 'tier from spec line');
  eq(unknown && unknown.size && unknown.size.value, 3.41, 'size from 💾 line');
  eq(r.kept[0] && r.kept[0].langs.has('hindi'), true, 'Hindi row ranks above unknown-lang row');
}
{
  const r = processSourceStreams('penguplay', [JAILER_PREDVD, JAILER_WEBDL_HINDI], desk);
  eq(r.kept.length, 1, 'PreDVD row kept out of clean pool');
  eq(r.cam.length, 1, 'PreDVD filename lands in CAM pool');
  eq(r.cam[0] && r.cam[0].camKind, 'PreDVD', 'CAM kind PreDVD');
  eq(r.kept[0] && r.kept[0].resolution, 1080,
    '4K-filename rendition parsed as 1080p (spec truth, not dropped by cap)');
  check(r.kept[0] && r.kept[0].langs.has('hindi') && !r.kept[0].langs.has('tamil'),
    'languages from 🎧 line, not the multi-lang filename');
}
{
  const r = processSourceStreams('penguplay', [DHINDORA_HINDI], desk);
  eq(r.kept.length, 1, 'Dhindora Hindi row kept');
  eq(r.kept[0] && r.kept[0].displayTitle, 'Dhindora S02E05',
    'episode displayTitle strips S1-S2 range noise');
}

// --- (2) source rank ---
console.log('(2) source rank');
{
  const mkHindi = (source, extra) => processSourceStreams(source, [extra], desk);
  const hdhub = mkHindi('hdhub', {
    name: 'HdHub 1080p',
    description: '[PixelDrain] [💾 2.00GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\npixeldrain | HdHub',
    url: 'https://pixeldrain.dev/api/file/fake?download',
    behaviorHints: { notWebReady: true },
  });
  const pengu = mkHindi('penguplay', {
    name: '🐧 PenguPlay 🧊 1080p • MovieBox',
    description: '🍿 Movie (2026)\n🎞️ 1080p • WEB-DL • x264 • ~2.0 Mbps\n🛰️ Source: MovieBox\n💾 2.10 GB\n🎧 Audio: Hindi',
    url: 'https://cdn.example.com/fake-movie.mp4',
    behaviorHints: { notWebReady: true, filename: 'Movie.2026.1080p.WEB-DL.Hindi.mp4|^|pad' },
  });
  const torrent = mkHindi('torrentio', {
    name: 'Torrentio\n1080p',
    title: 'Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 2.20 GB ⚙️ EXT\n🇮🇳',
    infoHash: 'dd00000000000000000000000000000000000000'.slice(0, 40),
    fileIdx: 0,
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv' },
  });
  const merged = mergeStreamResults(
    [{ streams: torrent.kept, cam: [] }, { streams: pengu.kept, cam: [] }, { streams: hdhub.kept, cam: [] }],
    40, deskCmps,
  );
  // v1.7.0: torrents on top everywhere — Torrentio first, then
  // HdHub, then PenguPlay (direct links below torrents).
  eq(merged.parsed.map((p) => p.source).join(','),
    'torrentio,hdhub,penguplay',
    'same Hindi/1080p/WEB-DL, sizes ascending 2.00/2.10/2.20: source decides, torrent first (v1.7.0)');
}

// --- (3) format ---
console.log('(3) format');
{
  const r = processSourceStreams('penguplay', [DANGAL_HINDI], desk);
  const out = formatStream(r.kept[0], 1);
  const lines = out.description.split('\n');
  eq(lines[lines.length - 1], 'Stream 2 · PenguPlay', 'last line is Stream N · PenguPlay');
  check(out.behaviorHints.proxyHeaders
    && out.behaviorHints.proxyHeaders.request.Referer === 'https://example.com/',
    'proxyHeaders passed through to the player');
  eq(out.behaviorHints.filename, 'Dangal.2016.Hindi.1080p.mpd',
    'filename "|^|" padding stripped');
}

// --- (4) allSources env gate ---
console.log('(4) allSources env gate');
{
  const saved = process.env.PENGUPLAY_URL;
  delete process.env.PENGUPLAY_URL;
  // v1.7.4: static list grew to 5 (meteor + torrentsdb added);
  // v1.7.8: torz inserted at #2 → 6 static; v1.7.9: pencari
  // appended → 7 static. PenguPlay still env-gated, appended last.
  eq(allSources().map((s) => s.name).join(','), 'torrentio,torz,meteor,torrentsdb,comet,hdhub,pencari',
    'env unset: PenguPlay off, 7 static sources');
  process.env.PENGUPLAY_URL = 'https://pengu.uk/FAKE-TOKEN-FOR-TEST/manifest.json';
  const withPengu = allSources();
  eq(withPengu.length, 8, 'env set: 8 sources');
  eq(withPengu[7].name, 'penguplay', 'PenguPlay appended');
  eq(withPengu[7].base, 'https://pengu.uk/FAKE-TOKEN-FOR-TEST',
    'base strips /manifest.json');
  if (saved === undefined) delete process.env.PENGUPLAY_URL;
  else process.env.PENGUPLAY_URL = saved;
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
