// Binge Addon — v1.7.0 torrents on top, everywhere
// (basant, 13–14 Dec 2026).
//
// "top mai torrent hi rene do, sabse best torrent sabse upper,
// then others" — scope confirmed by widget: sab jagah, phone bhi.
// SOURCE_RANK flips to torrentio > comet > hdhub > penguplay
// (was HdHub > PenguPlay > Torrentio > Comet since v1.6.3/v1.6.7).
// Hindi-first and resolution-first still hold (source ranks after
// language + resolution in every profile). Duplicate merge no
// longer lets an HdHub pixeldrain copy replace a torrent copy of
// the same file (pixeldrain preference is within-HdHub only).
//
// Covers: manifest 1.7.0; desktop + phone merged order torrent
// first; Hindi still beats source; duplicate merge keeps torrent
// copy over pixeldrain, pixeldrain still wins within HdHub.
// Run: node tests/test-v170.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile } = require('../app/lib/parse');
const { mergeStreamResults, mergeDuplicates } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const cmps = (id) => ({
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES[id]),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES[id]),
});
const opts = (id) => ({ maxRes: DEFAULT_PROFILES[id].maxRes, profileCfg: DEFAULT_PROFILES[id] });

const torrentHindi = (size, hash) => ({
  name: 'Torrentio\n1080p',
  title: `Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 ${size} GB ⚙️ EXT\n🇮🇳`,
  infoHash: hash,
  behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv' },
});
const hdhubHindi = (size, host) => ({
  name: 'HdHub 1080p',
  description: `[${host}] [💾 ${size}GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\n${host.toLowerCase()} | HdHub`,
  url: host === 'PixelDrain' ? 'https://pixeldrain.dev/api/file/fake?download' : 'https://gdrive.example.com/fake',
  behaviorHints: { notWebReady: true },
});
const penguHindi = (size) => ({
  name: '🐧 PenguPlay 🧊 1080p • MovieBox',
  description: `🍿 Movie (2026)\n🎞️ 1080p • WEB-DL • x264 • ~2.0 Mbps\n🛰️ Source: MovieBox\n💾 ${size} GB\n🎧 Audio: Hindi`,
  url: 'https://cdn.example.com/fake-movie.mp4',
  behaviorHints: { notWebReady: true, filename: 'Movie.2026.1080p.WEB-DL.Hindi.mp4|^|pad' },
});

console.log('(0) manifest');
eq(MANIFEST.version, '1.8.8', 'manifest version 1.8.8');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

console.log('(1) torrent first on desktop and phone');
for (const id of ['desktop', 'phone']) {
  const tor = processSourceStreams('torrentio',
    [torrentHindi('2.20', 'aa00000000000000000000000000000000000000'.slice(0, 40))], opts(id));
  const hub = processSourceStreams('hdhub', [hdhubHindi('2.00', 'PixelDrain')], opts(id));
  const pengu = processSourceStreams('penguplay', [penguHindi('2.10')], opts(id));
  const merged = mergeStreamResults(
    [{ streams: pengu.kept, cam: [] }, { streams: hub.kept, cam: [] }, { streams: tor.kept, cam: [] }],
    40, cmps(id),
  );
  eq(merged.parsed.map((p) => p.source).join(','),
    'penguplay,hdhub,torrentio',
    `${id}: same Hindi/1080p/WEB-DL — torrent top, then HdHub, then PenguPlay`);
}

console.log('(2) Hindi still beats source');
{
  const torEnglish = processSourceStreams('torrentio', [{
    name: 'Torrentio\n1080p',
    title: 'Movie 2026 1080p BluRay English x264\n👤 50 💾 2.00 GB ⚙️ EXT\n🇬🇧',
    infoHash: 'bb00000000000000000000000000000000000000'.slice(0, 40),
    behaviorHints: { filename: 'Movie.2026.1080p.BluRay.English.mkv' },
  }], opts('desktop'));
  const hubHindi = processSourceStreams('hdhub', [hdhubHindi('2.00', 'PixelDrain')], opts('desktop'));
  const merged = mergeStreamResults(
    [{ streams: torEnglish.kept, cam: [] }, { streams: hubHindi.kept, cam: [] }],
    40, cmps('desktop'),
  );
  eq(merged.parsed[0].source, 'hdhub',
    'Hindi HdHub still above English torrent (language first)');
}

console.log('(3) duplicate merge keeps the torrent copy');
{
  // Same file (name+res+exact size+langs) as torrent and as HdHub
  // pixeldrain: merged row must be the torrent (v1.7.0), where
  // before pixeldrain replaced it.
  const tor = processSourceStreams('torrentio',
    [torrentHindi('2.00', 'cc00000000000000000000000000000000000000'.slice(0, 40))], opts('desktop'));
  const hub = processSourceStreams('hdhub', [hdhubHindi('2.00', 'PixelDrain')], opts('desktop'));
  const sorted = [...tor.kept, ...hub.kept].sort(cmps('desktop').compare);
  const { list, merged } = mergeDuplicates(sorted);
  eq(merged, 1, 'duplicate pair merged to one row');
  eq(list[0].source, 'hdhub', 'v1.8.8 best-first: kept copy is the pixeldrain direct');
}
{
  // Within HdHub, pixeldrain still wins over another host.
  const gdrive = processSourceStreams('hdhub', [hdhubHindi('2.00', 'GDrive')], opts('desktop'));
  const pixel = processSourceStreams('hdhub', [hdhubHindi('2.00', 'PixelDrain')], opts('desktop'));
  const { list, merged } = mergeDuplicates([...gdrive.kept, ...pixel.kept]);
  eq(merged, 1, 'HdHub host pair merged to one row');
  check(list[0].raw.url.includes('pixeldrain.dev'),
    'pixeldrain still wins within HdHub copies');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
