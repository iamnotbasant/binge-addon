// Binge Addon v1.9.2 — CAM/HDTC always visible + print Version
// label (basant 22 Dec 2026 15:13: "jo recent me latest ho wo
// upper rakh sakte ho, HDTC etc jo bhi hai sab kuch" + HdHub-style
// "Doomsday V3" -> hamare yahan "Version 3" dikhe). Reverses
// v1.1.2 CAM-hidden last-resort: clean above CAM within language,
// latest print first within CAM, CAM-only best CAM #1.
'use strict';

const { parsePrintVersion, processSourceStreams, formatStream, compareWithProfile } = require('../app/lib/parse');
const { mergeStreamResults, mergeDuplicates } = require('../app/lib/sources');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { MANIFEST } = require('../app/lib/manifest');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

eq(MANIFEST.version, '2.1.0', 'manifest version 1.9.9');
eq(MANIFEST.catalogs.length, 20, '20 catalogs');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');

// --- parsePrintVersion: real tags, no codec false positives ---
eq(parsePrintVersion('Avengers-Doomsday.2026.HQ.1080p.V3-HDTC.Multi.CLEAN'), 3, 'V3-HDTC -> 3');
eq(parsePrintVersion('Movie 2026 1080p HDTC V2 Hindi'), 2, 'V2 -> 2');
eq(parsePrintVersion('Movie.2026.v2.WEB-DL.Hindi'), 2, 'lowercase v2 -> 2');
eq(parsePrintVersion('Doomsday Version 3 HDTC'), 3, '"Version 3" -> 3');
eq(parsePrintVersion('Movie 2026 1080p WEB-DL x265 HEVC Hindi'), null, 'x265/HEVC no false version');
eq(parsePrintVersion('Movie 2026 1080p x264 AVC Hindi'), null, 'x264/AVC no false version');
eq(parsePrintVersion('Movie 2026 Dolby Vision AV1 Hindi'), null, 'Dolby Vision/AV1 no false version');
eq(parsePrintVersion('Movie 2026 1080p HDTC Hindi'), null, 'no tag -> null');

// --- Synthetic rows through the real pipeline ---
let n = 0;
const tor = (filename, seeders = 100) => ({
  infoHash: `bb${(++n).toString(16).padStart(8, '0')}`,
  behaviorHints: { filename },
  title: `${filename}\n👤 ${seeders} 💾 2.0 GB\n🇮🇳`,
});
const clean = tor('Doomsday.2026.1080p.WEB-DL.Hindi.x265');
const camV2 = tor('Doomsday.2026.1080p.V2-HDTC.Hindi.x264');
const camV3 = tor('Doomsday.2026.1080p.V3-HDTC.Hindi.x264');
const camNone = tor('Doomsday.2026.1080p.HDTC.Hindi.x264');
const res = processSourceStreams('torrentio', [camV2, clean, camNone, camV3]);
eq(res.kept.length, 1, '1 clean kept');
eq(res.cam.length, 3, '3 CAM retained');
eq(res.cam[0].printVersion, 3, 'cam pool: V3 first (latest print)');
eq(res.cam[1].printVersion, 2, 'cam pool: V2 second');
eq(res.cam[2].printVersion, null, 'cam pool: untagged last');

// CAM visible when clean exists; clean above CAM; V3 above V2
const merged = mergeStreamResults([{ name: 'torrentio', streams: res.kept, cam: res.cam }], 40);
eq(merged.parsed.length, 4, 'merge: clean + CAM all visible (4 rows)');
eq(merged.usedCam, false, 'usedCam false when clean present');
check(!merged.parsed[0].isCam, 'clean row #1 (above CAM)');
eq(merged.parsed[1].printVersion, 3, 'V3 CAM right below clean');
eq(merged.parsed[2].printVersion, 2, 'V2 CAM below V3');
eq(merged.parsed[3].printVersion, null, 'untagged CAM last');

// Quality line: HDTC word + Version label; name stays Title (Year)
const out = merged.parsed.map((p, i) => formatStream(p, i));
eq(out[1].name, 'Doomsday (2026)', 'CAM name is Title (Year)');
check(out[1].description.split('\n')[0] === 'Quality: 1080p CAM HDTC · Version 3',
  `V3 Quality line exact (got: ${out[1].description.split('\n')[0]})`);
check(out[3].description.split('\n')[0] === 'Quality: 1080p CAM HDTC',
  `untagged Quality line has HDTC, no Version (got: ${out[3].description.split('\n')[0]})`);
check(!/Version/.test(out[0].description), 'clean untagged row: no Version label');

// CAM-only title: best CAM (V3) is #1 for autoplay
const camOnly = mergeStreamResults([{ name: 'torrentio', streams: [], cam: res.cam }], 40);
eq(camOnly.usedCam, true, 'CAM-only: usedCam true');
eq(camOnly.parsed[0].printVersion, 3, 'CAM-only: V3 CAM #1');

// Hindi CAM above English clean (language absolute), English CAM last
const desk = DEFAULT_PROFILES.desktop;
const mk = (o) => ({ langs: new Set(['hindi']), visual: [], resolution: 1080,
  size: { value: 2, unit: 'GB' }, seeders: null, displayTitle: 'Doomsday (2026)',
  source: 'hdhub', raw: { url: 'https://x/y' }, ...o });
const hindiCam = mk({ isCam: true, camKind: 'HDTC', camRank: 1, printVersion: 3 });
const engClean = mk({ langs: new Set(['english']) });
check(compareWithProfile(hindiCam, engClean, desk) < 0, 'Hindi CAM above English clean (language absolute)');
const hindiCleanTorrent = mk({ source: 'torrentio', seeders: 50, raw: { infoHash: 'a' } });
check(compareWithProfile(hindiCam, hindiCleanTorrent, desk) < 0, 'Hindi CAM direct above Hindi clean torrent (v2.0.6 torrent last)');

// Same CAM print on PencariMovie + HdHub collapses to HdHub copy
const dupBase = { isCam: true, camKind: 'HDTC', printVersion: 3, resolution: 1080,
  size: { value: 3.3, unit: 'GB' }, displayTitle: 'Doomsday (2026)',
  langs: new Set(['hindi']), audioLangs: new Set(['hindi']) };
const dup = mergeDuplicates([
  { ...dupBase, source: 'pencari', raw: { url: 'https://t.me/x' } },
  { ...dupBase, source: 'hdhub', raw: { url: 'https://pixeldrain.dev/u/x' } },
]);
eq(dup.list.length, 1, 'same CAM print dedupes to one row');
eq(dup.list[0].source, 'hdhub', 'HdHub copy kept over PencariMovie (v1.9.2)');

console.log(fail === 0 ? '\nALL v1.9.2 TESTS PASSED' : `\n${fail} v1.9.2 TEST(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
