// Binge Addon — v1.7.4 speed batch (basant, 17 Dec 2026).
//
// "Karo bhai jo bi kar sakte ho" after the addon-research shortlist.
// Three changes (1.7.1 + 3 = 1.7.4): (1) early-return fetching —
// list returns once ≥2 sources settled, ≥1 torrent source in with
// kept streams, ≥8 clean Hindi streams (never on English/CAM-only);
// (2) Meteor torrent source (live probe: Dangal 235 rows, 81 Hindi);
// (3) TorrentsDB torrent source (live probe: Dangal 48 rows ~1.5 s).
// SOURCE_RANK: torrentio > meteor > torrentsdb > comet > hdhub >
// penguplay. Sample rows below are trimmed from the live probes.
//
// Covers: manifest 1.7.4; Meteor parse (res/tier/size/seeders/Hindi,
// subtitle flags NOT audio); TorrentsDB parse incl. Chinese-title
// 2160p 1-seeder row dropped by cap+floor and multi-res pack title;
// source order; earlyReturnReady conditions.
// Run: node tests/test-v174.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile, formatStream } = require('../app/lib/parse');
const { mergeStreamResults, earlyReturnReady, SOURCES } = require('../app/lib/sources');
const { defaultConfig } = require('../app/lib/config');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const opts = (id) => ({ maxRes: DEFAULT_PROFILES[id].maxRes, profileCfg: DEFAULT_PROFILES[id] });
const cmps = (id) => ({
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES[id]),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES[id]),
});

console.log('(0) manifest + wiring');
eq(MANIFEST.version, '1.9.9', 'manifest version 1.9.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');
eq(SOURCES.map((s) => s.name).join(','), 'torrentio,torz,meteor,torrentsdb,comet,hdhub,pencari',
  'static sources include meteor + torrentsdb (v1.7.8: torz at #2; v1.7.9: pencari appended)');
const cfg = defaultConfig();
check(cfg.streams.meteor === true && cfg.streams.torrentsdb === true,
  'dashboard config defaults meteor/torrentsdb on');

console.log('(1) Meteor parse — live sample rows');
const meteorHindi = {
  name: '[P2P] Meteor\n1080p',
  description: '📄 Dangal 2016 1080p Blu-ray Remux AVC TrueHD 7.1 - M2Tv ExCluSivE.mkv\n📺 1080p | remux | h264\n🔊 ac3 truehd atmos 7.1\n🌐 🇮🇳\n💬 🇬🇧\n💾 29.30 GiB   👥 16 seeders',
  infoHash: '13a2c4c21c05255c833b30cd514446f2629f67f6',
  fileIdx: 0,
  behaviorHints: { filename: 'Dangal 2016 1080p Blu-ray Remux AVC TrueHD 7.1 - M2Tv ExCluSivE.mkv', videoSize: 31455891468, seeders: 16 },
};
const meteorPack = {
  name: '[P2P] Meteor\n1080p',
  description: '📁 Dhindora.S02E05.Jiju.Please.1080p.NF.WEB-DL.DDP5.1.Atmos.H265-REL1VIN.mkv\n📺 1080p | webdl | h265\n🔊 eac3 atmos 5.1\n💾 475 MiB / 5.19 GiB   👥 18 seeders   ⚙️ REL1VIN',
  infoHash: 'ed071103fb17922be55d58dc7df7170ae15572e0',
  fileIdx: 8,
  behaviorHints: { filename: 'Dhindora.S02E05.Jiju.Please.1080p.NF.WEB-DL.DDP5.1.Atmos.H265-REL1VIN.mkv' },
};
{
  const { kept } = processSourceStreams('meteor', [meteorHindi, meteorPack], opts('desktop'));
  eq(kept.length, 2, 'both Meteor rows kept');
  const dangal = kept.find((p) => p.displayTitle.includes('Dangal'));
  eq(dangal.resolution, 1080, 'Meteor resolution 1080');
  check(dangal.langs.has('hindi'), 'Meteor 🌐 flag = Hindi audio');
  check(!dangal.audioLangs.has('english'), 'Meteor 💬 subtitle flag is NOT audio');
  eq(dangal.seeders, 16, 'Meteor seeders parsed');
  eq(dangal.size.value, 29.3, 'Meteor size value (GiB number)');
  eq(dangal.size.unit, 'GB', 'Meteor size unit GB');
  check(dangal.visual.includes('Remux'), 'Meteor spec remux = Remux tier tag');
  const ep = kept.find((p) => p.displayTitle.includes('Dhindora'));
  eq(ep.size.value, 475, 'Meteor pack row size = file size, not pack total');
  eq(ep.size.unit, 'MB', 'Meteor MiB = MB');
  check(ep.visual.includes('WEB-DL'), 'Meteor webdl spec = WEB-DL tag');
  eq(ep.seeders, 18, 'Meteor pack seeders from 👥 line');
}

console.log('(2) TorrentsDB parse — live sample rows');
const tdbHindi = {
  name: 'TorrentsDB\n1080p',
  title: 'Dangal.2016.Hindi.1080p.BluRay.x264.AC3-LOKI-M2Tv\n👤 16 💾 2.68 GB ⚙️ ThePirateBay',
  infoHash: '010b7c3a3e961a8dcee86e5a9cf28ec34c226733',
  fileIdx: 0,
  behaviorHints: { filename: 'Dangal.2016.Hindi.1080p.BluRay.x264.AC3-LOKI-M2Tv.mkv' },
};
const tdbChinese4k = {
  name: 'TorrentsDB\n2160p',
  title: '摔跤吧！爸爸\n👤 1 💾 14.89 GB ⚙️ 1lou',
  infoHash: '126704567269912d8752a5547c80eda65ce2d32b',
  fileIdx: 3,
  behaviorHints: { filename: '摔跤吧！爸爸.Dangal.2016.2160p.EDR.WEB-DL.DDP2.0.H265.2Audio-ParkHD.mkv' },
};
const tdbPackTitle = {
  name: 'TorrentsDB\n720p',
  title: 'Dhindora S02 720p 10bit DS4K NF WEBRip x265 HEVC Hindi DDP 5.1 ESub - Immortal\nDhindora S02E05 720p 10bit DS4K NF WEBRip x265 HEVC Hindi DDP 5.1 ESub - Immortal.mkv\n📅 S02E05 👤 11 💾 251.20 MB ⚙️ 1337x',
  infoHash: 'e41038b44d9f37595b84f829cc578fae7ec4b0cb',
  fileIdx: 4,
  behaviorHints: { filename: 'Dhindora S02E05 720p 10bit DS4K NF WEBRip x265 HEVC Hindi DDP 5.1 ESub - Immortal.mkv' },
};
{
  const { kept, dropped } = processSourceStreams('torrentsdb',
    [tdbChinese4k, tdbHindi, tdbPackTitle], opts('desktop'));
  eq(kept.length, 2, 'Chinese-title 2160p 1-seeder row dropped (cap), Hindi rows kept');
  check(dropped.over1080 >= 1, 'drop reason = over-cap resolution');
  const dangal = kept.find((p) => p.displayTitle.includes('Dangal'));
  check(dangal.langs.has('hindi'), 'TorrentsDB Hindi word detected');
  eq(dangal.seeders, 16, 'TorrentsDB seeders parsed');
  eq(dangal.size.value, 2.68, 'TorrentsDB size parsed');
  const ep = kept.find((p) => p.displayTitle.includes('Dhindora'));
  eq(ep.resolution, 720, 'TorrentsDB pack-title row resolution 720 (not pack-inflated)');
  check(ep.langs.has('hindi'), 'TorrentsDB pack-title Hindi detected');
}

console.log('(3) source order inside torrent block');
{
  const mk = (src, hash) => processSourceStreams(src, [{
    name: 'X\n1080p',
    title: 'Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 2.00 GB ⚙️ EXT\n🇮🇳',
    description: '📄 Movie.2026.1080p.WEB-DL.Hindi.mkv\n📺 1080p | webdl | h264\n🌐 🇮🇳\n💾 2.00 GiB   👥 50 seeders',
    infoHash: hash,
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv', seeders: 50 },
  }], opts('desktop')).kept;
  const hdhub = processSourceStreams('hdhub', [{
    name: 'HdHub 1080p',
    description: '[PixelDrain] [💾 2.00GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\npixeldrain | HdHub',
    url: 'https://pixeldrain.dev/api/file/fake?download',
    behaviorHints: { notWebReady: true },
  }], opts('desktop')).kept;
  const pengu = processSourceStreams('penguplay', [{
    name: '🐧 PenguPlay 🧊 1080p • MovieBox',
    description: '🍿 Movie (2026)\n🎞️ 1080p • WEB-DL • x264\n💾 2.00 GB\n🎧 Audio: Hindi',
    url: 'https://cdn.example.com/fake.mp4',
    behaviorHints: { notWebReady: true, filename: 'Movie.2026.1080p.WEB-DL.Hindi.mp4' },
  }], opts('desktop')).kept;
  const merged = mergeStreamResults([
    { streams: pengu, cam: [] },
    { streams: hdhub, cam: [] },
    { streams: mk('torrentsdb', 'cc00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
    { streams: mk('meteor', 'bb00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
    { streams: mk('torrentio', 'aa00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
  ], 40, cmps('desktop'));
  // Identical name+res+size+langs rows merge to one copy (best-ranked
  // = torrentio) — so vary sizes to keep all five visible.
  check(merged.parsed.length >= 1, 'merged list non-empty');
  eq(merged.parsed[0].source, 'hdhub', 'v1.9.0: identical-file merge keeps best-score copy on top (no PenguPlay block)');
  check(formatStream(merged.parsed[0], 0).description.includes('Stream 1 · HdHub'),
    'label line HdHub');
  const meteorRow = processSourceStreams('meteor', [meteorHindi], opts('desktop')).kept[0];
  check(formatStream(meteorRow, 1).description.includes('Stream 2 · Meteor'),
    'label line Meteor');
  const tdbRow = processSourceStreams('torrentsdb', [tdbHindi], opts('desktop')).kept[0];
  check(formatStream(tdbRow, 2).description.includes('Stream 3 · TorrentsDB'),
    'label line TorrentsDB');
}
{
  // Distinct sizes → all five rows survive; order must follow rank.
  const row = (src, size, hash) => processSourceStreams(src, [{
    name: 'X\n1080p',
    title: `Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 ${size} GB ⚙️ EXT\n🇮🇳`,
    description: `📄 Movie.2026.1080p.WEB-DL.Hindi.mkv\n📺 1080p | webdl | h264\n🌐 🇮🇳\n💾 ${size} GiB   👥 50 seeders`,
    infoHash: hash,
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv', seeders: 50 },
  }], opts('desktop')).kept;
  const hdhub = processSourceStreams('hdhub', [{
    name: 'HdHub 1080p',
    description: '[PixelDrain] [💾 2.40GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\npixeldrain | HdHub',
    url: 'https://pixeldrain.dev/api/file/fake?download',
    behaviorHints: { notWebReady: true },
  }], opts('desktop')).kept;
  const pengu = processSourceStreams('penguplay', [{
    name: '🐧 PenguPlay 🧊 1080p • MovieBox',
    description: '🍿 Movie (2026)\n🎞️ 1080p • WEB-DL • x264\n💾 2.50 GB\n🎧 Audio: Hindi',
    url: 'https://cdn.example.com/fake.mp4',
    behaviorHints: { notWebReady: true, filename: 'Movie.2026.1080p.WEB-DL.Hindi.mp4' },
  }], opts('desktop')).kept;
  const merged = mergeStreamResults([
    { streams: pengu, cam: [] },
    { streams: hdhub, cam: [] },
    { streams: row('torrentsdb', '2.20', 'cc00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
    { streams: row('meteor', '2.10', 'bb00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
    { streams: row('torrentio', '2.00', 'aa00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
  ], 40, cmps('desktop'));
  eq(merged.parsed.map((p) => p.source).join(','),
    'hdhub,penguplay,torrentio,meteor,torrentsdb',
    'v1.9.0: direct by score, torrent last');
}

console.log('(4) early-return conditions');
{
  const hindiRow = () => ({ langs: new Set(['hindi']) });
  const engRow = () => ({ langs: new Set(['english']) });
  const res = (name, rows) => ({ name, streams: rows, cam: [] });
  eq(earlyReturnReady([]), false, 'nothing settled → wait');
  eq(earlyReturnReady([res('torrentsdb', Array.from({ length: 20 }, hindiRow))]),
    false, 'only 1 source settled → wait');
  // v1.8.0: direct-HTTP condition — torrent-only quota no longer
  // early-returns while direct sources are pending (see
  // test-v180.js); the two cases below now pass an active list
  // with direct sources disabled to keep testing the v1.7.4
  // conditions in isolation.
  const torrentOnlyActive = ['torrentio', 'torz', 'meteor', 'torrentsdb', 'comet'];
  eq(earlyReturnReady([
    res('torrentsdb', Array.from({ length: 5 }, hindiRow)),
    res('meteor', Array.from({ length: 5 }, hindiRow)),
  ], torrentOnlyActive), true, '2 torrent sources + 10 Hindi clean → early-return (direct disabled, v1.8.0)');
  eq(earlyReturnReady([
    res('torrentsdb', Array.from({ length: 3 }, hindiRow)),
    res('hdhub', Array.from({ length: 3 }, hindiRow)),
  ]), false, 'Hindi clean < 8 → wait');
  // v1.9.2: all direct must settle (CAM visibility) — pencari
  // pending blocks; once it settles, quota fires without torrents.
  eq(earlyReturnReady([
    res('hdhub', Array.from({ length: 10 }, hindiRow)),
    res('penguplay', Array.from({ length: 10 }, hindiRow)),
  ]), true, 'v1.9.6: >=2 direct settled + quota fires, slowest direct no longer gates');
  eq(earlyReturnReady([
    res('hdhub', Array.from({ length: 10 }, hindiRow)),
    res('penguplay', Array.from({ length: 10 }, hindiRow)),
    res('pencari', []),
  ]), true, 'v1.9.2: all direct settled + quota → return without waiting on torrents');
  eq(earlyReturnReady([
    res('torrentio', Array.from({ length: 20 }, engRow)),
    res('meteor', Array.from({ length: 20 }, engRow)),
  ]), false, 'English-only → wait full (Hindi may still be coming)');
  eq(earlyReturnReady([
    res('comet', []),
    res('meteor', Array.from({ length: 9 }, hindiRow)),
  ], torrentOnlyActive), true, 'comet empty + meteor 9 Hindi → early-return (direct disabled, v1.8.0)');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
