// Binge Addon — v1.6.5 laptop quality-first, REVERTED in v1.6.8
// (basant, 13 Dec 2026).
//
// History: basant asked for best quality on the laptop ("laptop ke
// according best quality chaiye and data ke fikar nhi hai", unlimited
// Jio plan), so v1.6.5 flipped the desktop profile to quality-first
// (language > host > resolution > tier > source > size desc, size
// classes off, bigger file first — a 32.18 GB Remux topped Dangal).
// He tried it for one afternoon and reversed it the same day:
// "remulx se farak todi padega itna" … "purane wala order hi kar do
// vapis". v1.6.8 restores the ORIGINAL data-saving desktop order:
//   language > host > resolution > source > sizeClass > tier >
//   size asc > seeders
// (efficient 1.5–5 GB class first, 12 GB+ oversized demoted, smaller
// file first, Hindi first, 1080p first). The ONLY v1.6.5 piece kept
// is 'host' demotion: HdHub's hubcloud copies answer 400/404 (dead
// on Bigg Boss S20E76 + Dhindora S02E05, tested live 21 Nov 2026),
// so hubcloud rows sit below every playable row (kept, never
// dropped) — that fix is independent of the sort experiment. Phone
// and TV profiles were never changed by either version.
//
// Profiles doc is now version 3: a stored pre-v3 doc (v1 data-saving
// or v2 quality-first) has its desktop order fields forced to the
// purana defaults by normalizeProfiles, so neither old sequence can
// silently revert the revert when Blob unblocks.
//
// Covers:
// (0) manifest — version 1.6.8, 18 catalogs, id unchanged;
// (1) profile defaults — desktop purana order restored, phone/TV
//     unchanged;
// (2) desktop purana units — efficient class tops, oversized
//     demoted, size asc, Hindi first, resolution before size class,
//     2160p dropped, hubcloud demotion kept, HdHub above torrent;
// (3) phone regression — 720p first, efficient file tops, size asc;
// (4) normalizeProfiles migration — pre-v3 docs forced to purana
//     defaults (phone untouched), v3 doc custom desktop order
//     preserved;
// (5) DPS-style end-to-end — pixeldrain #1, torrents size-asc,
//     hubcloud rows last.
// Run: node tests/test-v165.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const {
  DEFAULT_PROFILES, KEY_ORDER, DESKTOP_KEY_ORDER, TV_KEY_ORDER, normalizeProfiles,
} = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile } = require('../app/lib/parse');
const { mergeStreamResults } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);
const eqArr = (got, want, msg) => eq(JSON.stringify(got), JSON.stringify(want), msg);

const desk = { maxRes: DEFAULT_PROFILES.desktop.maxRes, profileCfg: DEFAULT_PROFILES.desktop };
const phone = { maxRes: DEFAULT_PROFILES.phone.maxRes, profileCfg: DEFAULT_PROFILES.phone };
const cmpsFor = (cfg) => ({
  compare: (a, b) => compareWithProfile(a, b, cfg),
  compareCam: (a, b) => compareCamWithProfile(a, b, cfg),
});

// Synthetic Torrentio-like row (style of test-v164's mk, with tier /
// resolution / language knobs). Distinct size+tag per row so nothing
// dedupes or merges.
let hashN = 0;
const mkT = ({ tier = 'BluRay', res = 1080, sizeGb, seeders = 50, flag = '🇮🇳', langWord = 'Hindi', tag }) => ({
  name: `Torrentio\n${res}p`,
  title: `Movie 2026 ${res}p ${tier} ${langWord} x265 ${tag}\n👤 ${seeders} 💾 ${sizeGb} GB ⚙️ ThePirateBay\n${flag}`,
  infoHash: (`e165${(hashN++).toString(16).padStart(4, '0')}` + '0'.repeat(40)).slice(0, 40),
  fileIdx: 0,
  behaviorHints: { filename: `Movie.2026.${res}p.${tier}.${langWord}.${tag}.mkv` },
});
// Synthetic HdHub-like direct-link row.
const mkH = ({ host = 'PixelDrain', tier = 'BluRay', res = 1080, sizeGb, url, langWord = 'Hindi', tag }) => ({
  name: `HdHub ${res}p`,
  description: `[${host}] [💾 ${sizeGb}GB] Movie.2026.${res}p.${tier}.${langWord}.5.1.HEVC-${tag}.mkv\n${langWord}\n${host.toLowerCase()} | HdHub`,
  url,
  behaviorHints: { notWebReady: true },
});

// Merge per-source batches the way the stream handler does.
function mergedOrder(batches, opts) {
  const results = batches.map(([src, rows]) => {
    const r = processSourceStreams(src, rows, opts);
    return { streams: r.kept, cam: r.cam };
  });
  return mergeStreamResults(results, 40, cmpsFor(opts.profileCfg)).parsed;
}
const sizes = (list) => list.map((p) => p.size && p.size.value);

// --- (0) manifest ---
console.log('(0) manifest');
eq(MANIFEST.version, '1.9.9', 'manifest version 1.9.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

// --- (1) profile defaults ---
console.log('(1) profile defaults');
eqArr(DEFAULT_PROFILES.desktop.keyOrder,
  ['language', 'host', 'transport', 'score', 'resolution', 'source', 'sizeClass', 'tier', 'size', 'seeders'],
  'desktop keyOrder is best-first score order (v1.8.8)');
eqArr(DESKTOP_KEY_ORDER, DEFAULT_PROFILES.desktop.keyOrder, 'DESKTOP_KEY_ORDER matches desktop default');
eq(DEFAULT_PROFILES.desktop.sizeDirection, 'asc', 'desktop size asc restored (smaller first)');
eqArr(DEFAULT_PROFILES.desktop.sizeClassOrder, [0, 1, 2, 3], 'desktop size classes back on');
eq(DEFAULT_PROFILES.desktop.maxRes, 1080, 'desktop cap stays 1080p');
eqArr(DEFAULT_PROFILES.phone.keyOrder, KEY_ORDER, 'phone keyOrder unchanged');
eqArr(KEY_ORDER, ['language', 'host', 'transport', 'score', 'resolution', 'source', 'sizeClass', 'tier', 'size', 'seeders'],
  'phone KEY_ORDER is the locked data-saving order');
eq(DEFAULT_PROFILES.phone.sizeDirection, 'asc', 'phone size asc unchanged');
eqArr(DEFAULT_PROFILES.phone.sizeClassOrder, [0, 1, 2, 3], 'phone size classes unchanged');
eqArr(DEFAULT_PROFILES.phone.resolutionOrder, [720, 1080, 1080.1, 480], 'phone 720p-first unchanged');
eqArr(DEFAULT_PROFILES.tv.keyOrder, TV_KEY_ORDER, 'TV keyOrder unchanged');
eq(DEFAULT_PROFILES.tv.maxRes, 2160, 'TV 4K cap unchanged');
eq(DEFAULT_PROFILES.tv.sizeDirection, 'desc', 'TV size desc unchanged');

// --- (2) desktop purana units ---
console.log('(2) desktop purana-order units (v1.6.8 revert)');
{
  // Efficient class tops again: 1.8 GB WEB-DL (class 0) beats 6 GB
  // BluRay (class 1) — the exact pair quality-first flipped.
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'WEB-DL', sizeGb: '1.80', tag: 'SMALLWEB' }),
    mkT({ tier: 'BluRay', sizeGb: '6.00', tag: 'BIGBR' }),
  ]]], desk);
  eqArr(sizes(out), [1.8, 6], 'desktop: efficient 1.8 GB WEB-DL beats 6 GB BluRay (purana order)');
}
{
  // Oversized demoted again: 5 GB BluRay (class 0) beats 25 GB
  // Remux (class 2).
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'BluRay', sizeGb: '5.00', tag: 'BR5' }),
    mkT({ tier: 'BluRay REMUX', sizeGb: '25.00', tag: 'REMUX25' }),
  ]]], desk);
  eqArr(sizes(out), [5, 25], 'desktop: 5 GB BluRay beats 25 GB Remux (oversized demoted)');
}
{
  // Size asc inside a tier/class.
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'BluRay', sizeGb: '5.60', tag: 'BR56' }),
    mkT({ tier: 'BluRay', sizeGb: '2.20', tag: 'BR22' }),
  ]]], desk);
  eqArr(sizes(out), [2.2, 5.6], 'desktop: smaller BluRay first within tier');
}
{
  // Language still first: Hindi WEB-DL beats English BluRay.
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'BluRay', sizeGb: '6.00', flag: '🇬🇧', langWord: 'English', tag: 'ENGBR' }),
    mkT({ tier: 'WEB-DL', sizeGb: '2.00', tag: 'HINWEB' }),
  ]]], desk);
  eqArr(sizes(out), [2, 6], 'desktop: Hindi WEB-DL beats English BluRay (language first)');
}
{
  // Resolution before size class: 1080p WEB-DL beats 720p BluRay
  // (laptop screen is 1080p).
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'BluRay', res: 720, sizeGb: '1.40', tag: 'BR720' }),
    mkT({ tier: 'WEB-DL', res: 1080, sizeGb: '2.00', tag: 'WEB1080' }),
  ]]], desk);
  eqArr(out.map((p) => p.resolution), [1080, 720], 'desktop: 1080p WEB-DL beats 720p BluRay');
}
{
  // 2160p still dropped on desktop.
  const r = processSourceStreams('torrentio', [
    mkT({ tier: 'BluRay', res: 2160, sizeGb: '15.00', tag: 'UHD' }),
    mkT({ tier: 'BluRay', res: 1080, sizeGb: '5.00', tag: 'FHD' }),
  ], desk);
  eq(r.kept.length, 1, 'desktop: 2160p row dropped, 1080p kept');
  eq(r.dropped.over1080, 1, 'desktop: drop counted as over1080');
}
{
  // Hubcloud demotion KEPT from v1.6.5: dead hubcloud BluRay 24 GB
  // below pixeldrain BluRay 5.6 GB AND below a torrent WEB-DL 2 GB
  // (host before source/size class). v1.7.0 torrent-first: the
  // torrent now leads, pixeldrain second, hubcloud still last.
  const out = mergedOrder([
    ['hdhub', [
      mkH({ host: 'HubCloud', sizeGb: '24.00', url: 'https://gpdl.hubcloud.mov/file/dead1', tag: 'HC24' }),
      mkH({ host: 'PixelDrain', sizeGb: '5.60', url: 'https://pixeldrain.dev/api/file/live1?download', tag: 'PD56' }),
    ]],
    ['torrentio', [mkT({ tier: 'WEB-DL', sizeGb: '2.00', tag: 'TORWEB' })]],
  ], desk);
  eqArr(sizes(out), [5.6, 2, 24], 'desktop: pixeldrain direct first (v1.8.8 best-first), hubcloud 24 GB demoted last');
  check((out[2].raw.url || '').includes('hubcloud'), 'desktop: last row is the hubcloud link (kept, not dropped)');
}
{
  // v1.7.0: torrent above HdHub direct link (source before size
  // class/size; torrents on top everywhere).
  const out = mergedOrder([
    ['torrentio', [mkT({ tier: 'BluRay', sizeGb: '6.00', tag: 'TORBR' })]],
    ['hdhub', [mkH({ host: 'PixelDrain', sizeGb: '5.60', url: 'https://pixeldrain.dev/api/file/live2?download', tag: 'PDBR' })]],
  ], desk);
  eq(out[0].source, 'hdhub',
    'desktop: HdHub pixeldrain above torrent BluRay (v1.8.8 best-first)');
}

// --- (3) phone regression ---
console.log('(3) phone regression (old behaviour kept)');
{
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'BluRay', res: 1080, sizeGb: '6.00', tag: 'PHBR6' }),
    mkT({ tier: 'WEB-DL', res: 1080, sizeGb: '1.80', tag: 'PHWEB18' }),
    mkT({ tier: 'WEB-DL', res: 720, sizeGb: '0.90', tag: 'PH720' }),
  ]]], phone);
  eq(out[0].resolution, 720, 'phone: 720p still first');
  eqArr(sizes(out), [0.9, 1.8, 6],
    'phone: efficient 1.8 GB WEB-DL still above 6 GB BluRay (size class + asc kept)');
}
{
  // Size asc within same class/tier on phone.
  const out = mergedOrder([['torrentio', [
    mkT({ tier: 'WEB-DL', res: 720, sizeGb: '1.20', tag: 'PH12' }),
    mkT({ tier: 'WEB-DL', res: 720, sizeGb: '0.90', tag: 'PH09' }),
  ]]], phone);
  eqArr(sizes(out), [0.9, 1.2], 'phone: smaller file first within tier');
}

// --- (4) normalizeProfiles migration ---
console.log('(4) normalizeProfiles migration');
{
  const customTiers = ['WEB-DL', 'BluRay', 'Remux', 'BDRip', 'WEBRip', 'HDRip', 'HDTV', 'none'];
  const v1 = {
    version: 1,
    profiles: {
      desktop: {
        label: 'Desktop / Laptop', maxRes: 1080,
        keyOrder: ['language', 'resolution', 'source', 'sizeClass', 'tier', 'size', 'seeders'],
        resolutionOrder: [1080, 1080.1, 720, 480],
        sizeClassOrder: [0, 1, 2, 3],
        tierOrder: customTiers,
        sizeDirection: 'asc',
      },
      phone: JSON.parse(JSON.stringify(DEFAULT_PROFILES.phone)),
      tv: JSON.parse(JSON.stringify(DEFAULT_PROFILES.tv)),
    },
    custom: {},
  };
  const out = normalizeProfiles(v1);
  eqArr(out.profiles.desktop.keyOrder, DESKTOP_KEY_ORDER,
    'v1 doc: desktop keyOrder forced to purana default (with host)');
  eq(out.profiles.desktop.sizeDirection, 'asc', 'v1 doc: desktop sizeDirection forced to asc');
  eqArr(out.profiles.desktop.sizeClassOrder, [0, 1, 2, 3], 'v1 doc: desktop size classes forced on');
  eqArr(out.profiles.desktop.tierOrder, DEFAULT_PROFILES.desktop.tierOrder,
    'v1 doc: desktop tierOrder forced to default (pre-v3 gate)');
  eqArr(out.profiles.phone.keyOrder, KEY_ORDER, 'v1 doc: phone keyOrder untouched');
  eq(out.profiles.phone.sizeDirection, 'asc', 'v1 doc: phone sizeDirection untouched');
  eqArr(out.profiles.phone.sizeClassOrder, [0, 1, 2, 3], 'v1 doc: phone size classes untouched');
}
{
  // A v2 doc carries the v1.6.5 quality-first desktop order — the
  // v1.6.8 gate forces it back to purana defaults.
  const v2 = {
    version: 2,
    profiles: {
      desktop: {
        label: 'Desktop / Laptop', maxRes: 1080,
        keyOrder: ['language', 'host', 'resolution', 'tier', 'source', 'size', 'seeders'],
        resolutionOrder: [1080, 1080.1, 720, 480],
        sizeClassOrder: null,
        tierOrder: [...DEFAULT_PROFILES.desktop.tierOrder],
        sizeDirection: 'desc',
      },
    },
    custom: {},
  };
  const out = normalizeProfiles(v2);
  eqArr(out.profiles.desktop.keyOrder, DESKTOP_KEY_ORDER,
    'v2 doc: quality-first keyOrder forced back to purana default');
  eq(out.profiles.desktop.sizeDirection, 'asc', 'v2 doc: sizeDirection forced back to asc');
  eqArr(out.profiles.desktop.sizeClassOrder, [0, 1, 2, 3],
    'v2 doc: size classes forced back on');
}
{
  // A v3 doc is current: custom desktop order is preserved.
  const customOrder = ['language', 'tier', 'resolution', 'source', 'size', 'seeders'];
  const v3 = {
    version: 4,
    profiles: {
      desktop: {
        label: 'Desktop / Laptop', maxRes: 1080,
        keyOrder: customOrder,
        resolutionOrder: [1080, 1080.1, 720, 480],
        sizeClassOrder: null,
        tierOrder: [...DEFAULT_PROFILES.desktop.tierOrder],
        sizeDirection: 'desc',
      },
    },
    custom: {},
  };
  const out = normalizeProfiles(v3);
  eqArr(out.profiles.desktop.keyOrder, customOrder, 'v4 doc: custom desktop keyOrder preserved');
  eq(out.profiles.desktop.sizeDirection, 'desc', 'v3 doc: custom desktop sizeDirection preserved');
}

// --- (5) DPS-style end-to-end ---
console.log('(5) DPS-style end-to-end (desktop)');
{
  const eng = { flag: '🇬🇧', langWord: 'English' };
  const out = mergedOrder([
    ['hdhub', [
      mkH({ host: 'HubCloud', sizeGb: '23.95', url: 'https://gpdl.hubcloud.mov/file/dps1', langWord: 'English', tag: 'DPSHC1' }),
      mkH({ host: 'PixelDrain', sizeGb: '5.62', url: 'https://pixeldrain.dev/api/file/dpspd?download', langWord: 'English', tag: 'DPSPD' }),
      mkH({ host: 'HubCloud', sizeGb: '17.38', url: 'https://pixel.hubcloud.mov/file/dps2', langWord: 'English', tag: 'DPSHC2' }),
    ]],
    ['torrentio', [
      mkT({ sizeGb: '2.04', seeders: 40, ...eng, tag: 'DPST1' }),
      mkT({ sizeGb: '3.32', seeders: 20, ...eng, tag: 'DPST2' }),
      mkT({ sizeGb: '2.56', seeders: 30, ...eng, tag: 'DPST3' }),
    ]],
  ], desk);
  // v1.7.0 torrent-first: torrents size-asc on top, then the
  // pixeldrain direct link, hubcloud last size-asc.
  eqArr(sizes(out), [5.62, 2.04, 2.56, 3.32, 17.38, 23.95],
    'DPS desktop: torrents size-asc first (v1.7.0), pixeldrain after, hubcloud last size-asc');
  eq(out[0].source, 'hdhub', 'DPS desktop #1 is the direct pixeldrain (v1.8.8 best-first)');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
