// Binge Addon — v1.6.8 desktop order revert (basant, 13 Dec 2026).
//
// Quality-first (v1.6.5) lasted one afternoon. Basant, after seeing
// a 32 GB Remux on top of Dangal: "remux se farak thodi padega itna"
// then "purane wala order hi kar do vapis". Desktop is back to the
// original data-saving sequence (Hindi > 1080p > HdHub/PenguPlay >
// efficient size class > tier > smaller file first). The one v1.6.5
// piece kept is host demotion: dead hubcloud links stay below every
// playable row (dead-link fix, not part of the rejected order).
// Phone/TV untouched.
//
// Covers:
// (0) manifest — version 1.6.8, 18 catalogs, id unchanged;
// (1) desktop defaults = purana order (+host), phone/TV unchanged;
// (2) desktop units — efficient BluRay above 32 GB Remux, smaller
//     first inside a class, Hindi first, hubcloud still demoted;
// (3) migration gate — a stored v2 (quality-first) doc's desktop
//     order fields are forced back to purana defaults; a v3 doc's
//     customization survives.
// Run: node tests/test-v168.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES, defaultProfiles, normalizeProfiles, DESKTOP_KEY_ORDER } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile } = require('../app/lib/parse');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const desk = { maxRes: DEFAULT_PROFILES.desktop.maxRes, profileCfg: DEFAULT_PROFILES.desktop };
const cmp = (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES.desktop);

// --- (0) manifest ---
console.log('(0) manifest');
eq(MANIFEST.version, '2.0.3', 'manifest version 1.9.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

// --- (1) defaults ---
console.log('(1) defaults');
eq(DEFAULT_PROFILES.desktop.keyOrder.join(','),
  'language,host,transport,score,resolution,source,sizeClass,tier,size,seeders',
  'desktop keyOrder = purana order + host demotion');
eq(DESKTOP_KEY_ORDER.join(','), DEFAULT_PROFILES.desktop.keyOrder.join(','),
  'DESKTOP_KEY_ORDER matches default');
eq(JSON.stringify(DEFAULT_PROFILES.desktop.sizeClassOrder), '[0,1,2,3]',
  'desktop size classes back on');
eq(DEFAULT_PROFILES.desktop.sizeDirection, 'asc', 'desktop smaller file first again');
eq(DEFAULT_PROFILES.desktop.tierOrder[0], 'Remux',
  'tier order back to original (size class does the Remux demotion)');
eq(DEFAULT_PROFILES.phone.keyOrder.join(','),
  'language,host,transport,score,resolution,source,sizeClass,tier,size,seeders',
  'phone order untouched');
eq(DEFAULT_PROFILES.tv.keyOrder.join(','),
  'language,host,transport,score,tier,resolution,source,size,seeders',
  'TV order untouched');
eq(defaultProfiles().version, 4, 'profiles doc version 4 (v1.8.8 score migration)');

// --- (2) desktop units ---
console.log('(2) desktop units');
{
  const rows = processSourceStreams('torrentio', [
    { // 32 GB Remux, Hindi — quality-first put this #1; purana order demotes it
      name: 'Torrentio\n1080p',
      title: 'Dangal 2016 1080p Remux Hindi x264\n👤 50 💾 32.18 GB ⚙️ EXT\n🇮🇳',
      infoHash: 'aa00000000000000000000000000000000000000'.slice(0, 40),
      behaviorHints: { filename: 'Dangal.2016.1080p.Remux.Hindi.mkv' },
    },
    { // 2.7 GB BluRay Hindi — efficient band, purana #1 material
      name: 'Torrentio\n1080p',
      title: 'Dangal 2016 1080p BluRay Hindi x264\n👤 50 💾 2.70 GB ⚙️ EXT\n🇮🇳',
      infoHash: 'bb00000000000000000000000000000000000000'.slice(0, 40),
      behaviorHints: { filename: 'Dangal.2016.1080p.BluRay.Hindi.mkv' },
    },
    { // 4.5 GB BluRay Hindi — same class/tier, bigger = later (asc)
      name: 'Torrentio\n1080p',
      title: 'Dangal 2016 1080p BluRay Hindi x265\n👤 50 💾 4.50 GB ⚙️ EXT\n🇮🇳',
      infoHash: 'cc00000000000000000000000000000000000000'.slice(0, 40),
      behaviorHints: { filename: 'Dangal.2016.1080p.BluRay.Hindi.x265.mkv' },
    },
  ], desk).kept;
  const sorted = [...rows].sort(cmp);
  eq(sorted.map((p) => p.size.value).join(','), '2.7,4.5,32.18',
    'efficient BluRay first (smaller first), 32 GB Remux last of the Hindi 1080p group');
}
{
  // Hubcloud demotion kept: a dead hubcloud HdHub row stays below a
  // playable torrent even though HdHub outranks torrents.
  const hub = processSourceStreams('hdhub', [{
    name: 'HdHub 1080p',
    description: '[HubCloud] [💾 2.00GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\nhubcloud | HdHub',
    url: 'https://pixel.hubcloud.mov/fake-dead',
    behaviorHints: { notWebReady: true },
  }], desk).kept;
  const tor = processSourceStreams('torrentio', [{
    name: 'Torrentio\n1080p',
    title: 'Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 2.10 GB ⚙️ EXT\n🇮🇳',
    infoHash: 'dd00000000000000000000000000000000000000'.slice(0, 40),
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv' },
  }], desk).kept;
  const sorted = [...hub, ...tor].sort(cmp);
  eq(sorted[0].source, 'torrentio', 'playable torrent above dead hubcloud row');
  eq(sorted[1].source, 'hdhub', 'hubcloud row demoted, not dropped');
}

// --- (3) migration gate ---
console.log('(3) migration gate');
{
  const qualityFirstDoc = {
    version: 2,
    profiles: {
      desktop: {
        keyOrder: ['language', 'host', 'resolution', 'tier', 'source', 'size', 'seeders'],
        sizeClassOrder: null, sizeDirection: 'desc',
        tierOrder: ['Remux', 'BluRay', 'WEB-DL', 'BDRip', 'WEBRip', 'HDRip', 'HDTV', 'none'],
        resolutionOrder: [1080, 720, 480], maxRes: 1080,
      },
    },
  };
  const out = normalizeProfiles(qualityFirstDoc);
  eq(out.profiles.desktop.keyOrder.join(','),
    DEFAULT_PROFILES.desktop.keyOrder.join(','),
    'stored v2 quality-first desktop keyOrder forced back to purana');
  eq(JSON.stringify(out.profiles.desktop.sizeClassOrder), '[0,1,2,3]',
    'stored v2 sizeClassOrder null forced back on');
  eq(out.profiles.desktop.sizeDirection, 'asc', 'stored v2 desc forced back to asc');
  eq(out.profiles.desktop.resolutionOrder.join(','), '1080,720,480',
    'his other desktop choices (resolution order) survive');
}
{
  const v3Doc = {
    version: 3,
    profiles: {
      desktop: {
        keyOrder: ['language', 'host', 'resolution', 'tier', 'source', 'size', 'seeders'],
        sizeClassOrder: null, sizeDirection: 'desc',
      },
    },
  };
  const out = normalizeProfiles(v3Doc);
  eq(out.profiles.desktop.sizeDirection, 'desc',
    'v3 doc customization survives (dashboard can re-enable quality-first)');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
