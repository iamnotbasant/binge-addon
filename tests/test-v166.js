// Binge Addon — v1.6.6 stream number + source line (basant, 13 Dec 2026).
//
// Basant asked for a number in the stream details ("stream - hdhub
// whatever") and approved the exact shape: the LAST description line
// becomes "Stream 1 · HdHub" — the row's position in the final merged
// list plus which source gave the stream. The locked format above it
// (name + year, Quality/Audio/Size lines) is untouched.
//
// formatStream(p, index) appends the line only when the caller passes
// the row's index (production path in app/index.js maps the final
// merged list with its index, so numbering always matches what basant
// sees). Without an index the pre-v1.6.6 shape is unchanged, so unit
// callers and older format tests keep their exact expectations.
//
// Covers:
// (0) manifest — version 1.6.6, 18 catalogs, id unchanged;
// (1) formatStream units — HdHub/Torrentio/Comet rows get
//     'Stream 1 · HdHub' / 'Stream 2 · Torrentio' / 'Stream 3 · Comet'
//     as the last line, Quality/Audio/Size above unchanged and in
//     order; no index → no Stream line;
// (2) end-to-end — merged desktop list formatted with index:
//     numbering sequential 1..n in final order, label matches each
//     row's source;
// (3) CAM pool — CAM-only merge is numbered too, CAM still marked in
//     the Quality line.
// Run: node tests/test-v166.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile, formatStream } = require('../app/lib/parse');
const { mergeStreamResults } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const desk = { maxRes: DEFAULT_PROFILES.desktop.maxRes, profileCfg: DEFAULT_PROFILES.desktop };
const deskCmps = {
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES.desktop),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES.desktop),
};
const lastLine = (desc) => desc.split('\n').pop();

// Synthetic rows, one per source. Hindi+English so the language
// verdict keeps them; distinct sizes so nothing dedupes/merges.
const HDHUB_ROW = {
  name: 'HdHub 1080p',
  description: '[PixelDrain] [💾 5.62GB] Movie.2026.1080p.BluRay.Hindi.English.HEVC.x265-HDHub4u.Tv.mkv\nHindi\npixeldrain | HdHub',
  url: 'https://pixeldrain.dev/api/file/AbCdEfGh?download',
  behaviorHints: { notWebReady: true, videoSize: 6030000000 },
};
const TORRENTIO_ROW = {
  name: 'Torrentio\n1080p',
  title: 'Movie 2026 1080p BluRay x265\n👤 50 💾 3.10 GB ⚙️ ThePirateBay\n🇬🇧 / 🇮🇳',
  infoHash: 'dd11111111111111111111111111111111111111',
  fileIdx: 0,
  behaviorHints: { bingeGroup: 'torrentio|1080p|BluRay', filename: 'Movie.2026.1080p.BluRay.mkv' },
};
const COMET_ROW = {
  name: 'Comet\n1080p',
  title: 'Movie 2026 1080p WEB-DL x265\n👤 30 💾 2.40 GB ⚙️ Comet\n🇬🇧 / 🇮🇳',
  infoHash: 'ee22222222222222222222222222222222222222',
  fileIdx: 0,
  behaviorHints: { bingeGroup: 'comet|1080p|WEB-DL', filename: 'Movie.2026.1080p.WEB-DL.mkv' },
};
const mkCam = (seeders, sizeGb, tag) => ({
  name: 'Torrentio\nCAM',
  title: `Movie 2026 CAM 1080p ${tag}\n👤 ${seeders} 💾 ${sizeGb} GB ⚙️ EXT\n🇬🇧 / 🇮🇳`,
  infoHash: `ff${String(seeders).padStart(2, '0')}${tag.replace(/\W/g, '').slice(0, 6)}0000000000000000000000000000`.slice(0, 40),
  fileIdx: 0,
  behaviorHints: { bingeGroup: 'torrentio|CAM', filename: `Movie.2026.CAM.${tag}.mkv` },
});

// --- (0) manifest ---
console.log('(0) manifest');
eq(MANIFEST.version, '1.8.1', 'manifest version 1.8.0');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

// --- (1) formatStream units ---
console.log('(1) formatStream units');
{
  const h = processSourceStreams('hdhub', [HDHUB_ROW], desk).kept[0];
  const t = processSourceStreams('torrentio', [TORRENTIO_ROW], desk).kept[0];
  const c = processSourceStreams('comet', [COMET_ROW], desk).kept[0];
  check(!!h && !!t && !!c, 'all three synthetic rows survive the pipeline');

  eq(lastLine(formatStream(h, 0).description), 'Stream 1 · HdHub', 'HdHub row at index 0 → Stream 1 · HdHub');
  eq(lastLine(formatStream(t, 1).description), 'Stream 2 · Torrentio', 'Torrentio row at index 1 → Stream 2 · Torrentio');
  eq(lastLine(formatStream(c, 2).description), 'Stream 3 · Comet', 'Comet row at index 2 → Stream 3 · Comet');

  // Lines above the Stream line are the locked shape, in order.
  const lines = formatStream(h, 0).description.split('\n');
  eq(lines.length, 4, 'HdHub description has Quality/Audio/Size/Stream (4 lines)');
  check(lines[0].startsWith('Quality: 1080p BluRay'), `line 1 is Quality (got: ${lines[0]})`);
  check(lines[1].startsWith('Audio: Hindi'), `line 2 is Audio Hindi-first (got: ${lines[1]})`);
  check(lines[2].startsWith('Size: '), `line 3 is Size (got: ${lines[2]})`);
  eq(lines[3], 'Stream 1 · HdHub', 'line 4 (last) is the Stream line');

  // No index → pre-v1.6.6 shape, byte-identical minus the last line.
  const noIdx = formatStream(h).description;
  check(!noIdx.includes('Stream '), 'formatStream(p) without index has NO Stream line');
  eq(noIdx, lines.slice(0, 3).join('\n'), 'no-index description = indexed description minus last line');
}

// --- (2) end-to-end merged numbering ---
console.log('(2) end-to-end merged numbering');
{
  const h = processSourceStreams('hdhub', [HDHUB_ROW], desk);
  const t = processSourceStreams('torrentio', [TORRENTIO_ROW], desk);
  const c = processSourceStreams('comet', [COMET_ROW], desk);
  const merged = mergeStreamResults(
    [{ streams: h.kept, cam: h.cam }, { streams: t.kept, cam: t.cam }, { streams: c.kept, cam: c.cam }],
    40, deskCmps,
  );
  eq(merged.parsed.length, 3, 'merged list has all 3 rows');
  const LABEL = { hdhub: 'HdHub', torrentio: 'Torrentio', comet: 'Comet' };
  const streams = merged.parsed.map((p, i) => formatStream(p, i));
  streams.forEach((s, i) => {
    eq(lastLine(s.description), `Stream ${i + 1} · ${LABEL[merged.parsed[i].source]}`,
      `row ${i + 1} numbered sequentially with its own source label`);
  });
  // v1.7.0 torrent-first: the torrent row tops the merged list.
  eq(lastLine(streams[0].description), 'Stream 1 · Torrentio', 'merged #1 is the torrent row, numbered Stream 1');
}

// --- (3) CAM pool numbering ---
console.log('(3) CAM pool numbering');
{
  const t = processSourceStreams('torrentio', [mkCam(50, '2.00', 'A'), mkCam(30, '1.50', 'B')], desk);
  eq(t.kept.length, 0, 'CAM rows never land in the clean pool');
  const merged = mergeStreamResults([{ streams: t.kept, cam: t.cam }], 40, deskCmps);
  eq(merged.usedCam, true, 'CAM-only title uses the CAM pool');
  eq(merged.parsed.length, 2, 'both CAM rows served');
  const streams = merged.parsed.map((p, i) => formatStream(p, i));
  eq(lastLine(streams[0].description), 'Stream 1 · Torrentio', 'CAM #1 numbered Stream 1 · Torrentio');
  eq(lastLine(streams[1].description), 'Stream 2 · Torrentio', 'CAM #2 numbered Stream 2 · Torrentio');
  check(streams[0].description.split('\n')[0].includes('CAM'),
    `CAM still marked in the Quality line (got: ${streams[0].description.split('\n')[0]})`);
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
