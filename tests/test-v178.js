// Binge Addon — v1.7.8 Reddit batch (basant, 17 Dec 2026).
//
// "sab karo bhai" after the Reddit research shortlist. Four changes
// (1.7.4 + 4 = 1.7.8): (1) StremThru Torz torrent source (P2P store
// config, no debrid key; live probe Dangal 41 rows/1.7 s); (2)
// Castle/CB Providers — investigated, NOT shipped: backend
// api.hlowb.com answers from datacenter IPs but playback is
// premium-gated (Dangal = 480p preview m3u8 only, Dhindora S02E05 =
// empty), so no Castle source; (3) top-stream health-check (probe
// top direct-HTTP rows, demote definitive dead, fail-open);
// (4) Hindi Dubbed movie+series catalog rows (TMDB spoken_languages
// signal). SOURCE_RANK: torrentio > torz > meteor > torrentsdb >
// comet > hdhub > penguplay. Sample Torz rows trimmed from live
// probes 17 Dec 2026.
//
// Covers: manifest 1.7.8/20 catalogs; Torz parse (res/tier/size/
// seeders/Hindi, subtitle flags NOT audio, pack file size, CAM tier
// line); source order with torz at #2; health-check demote +
// fail-open (mocked fetch); hasHindiDub signal; hindi-dubbed rows
// in manifest order + config.
// Run: node tests/test-v178.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile, formatStream } = require('../app/lib/parse');
const { mergeStreamResults, healthCheckDemote, SOURCES } = require('../app/lib/sources');
const { defaultConfig } = require('../app/lib/config');
const { hasHindiDub } = require('../app/scripts/build-catalogs');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const opts = (id) => ({ maxRes: DEFAULT_PROFILES[id].maxRes, profileCfg: DEFAULT_PROFILES[id] });
const cmps = (id) => ({
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES[id]),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES[id]),
});

console.log('(0) manifest + wiring');
eq(MANIFEST.version, '2.1.0', 'manifest version 1.9.9');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs');
eq(SOURCES.map((s) => s.name).join(','), 'torrentio,torz,meteor,torrentsdb,comet,hdhub,pencari',
  'static sources include torz at #2 (v1.7.9: pencari appended)');
check(SOURCES.find((s) => s.name === 'torz').base.includes('stremthru.13377001.xyz/stremio/torz/'),
  'torz base is the public StremThru instance with P2P config');
const cfg = defaultConfig();
check(cfg.streams.torz === true, 'dashboard config defaults torz on');
const ids = catalogs().map((c) => c.id);
eq(ids.indexOf('hindi-dubbed-movie'), ids.indexOf('latest-indian-series-series') + 1,
  'hindi-dubbed-movie right after latest-indian-series');
eq(ids.indexOf('hindi-dubbed-series'), ids.indexOf('hindi-dubbed-movie') + 1,
  'hindi-dubbed-series right after hindi-dubbed-movie');
eq(ids.indexOf('indian-tv-reality-series'), ids.indexOf('hindi-dubbed-series') + 1,
  'indian-tv-reality after hindi-dubbed rows');
check(cfg.catalogs['hindi-dubbed-movie'].enabled === true
  && cfg.catalogs['hindi-dubbed-series'].enabled === true,
  'config carries hindi-dubbed rows enabled');

console.log('(1) Torz parse — live sample rows');
const torzRemux = {
  infoHash: '027f13012d5181600ab8d020b05718c2f2aa71c7',
  name: '[P2P]\nTorz\n1080p',
  description: '💿 BluRay REMUX 🎞️ H264\n🎧 5.1, stereo, 7.1\n📦 45 GB 〽️ 5.0 MB/s 👤 2\n🎙️ 🇷🇺 🇮🇳 🇮🇳 🇮🇳 🇬🇧\n💬 🇷🇺 🇬🇧 🇨🇳\n📄 Dangal 2016 BluRay Remux 1080p 4Rus.mkv',
  behaviorHints: { videoSize: 48410920930, filename: 'Dangal 2016 BluRay Remux 1080p 4Rus.mkv' },
};
const torzPack = {
  infoHash: '83a64e640e20a0d6adbf06e0f101f63d0cf2028e',
  fileIdx: 4,
  name: '[P2P]\nTorz\n1080p',
  description: '💿 WEB-DL 🎞️ H264\n🎧 Atmos, DDP | 5.1\n💾 1.0 GB 📦 9.0 GB 〽️ 651 KB/s\n🎙️ 🇮🇳\n💬 🇮🇳 🇬🇧 🇩🇪 🇪🇸 🇫🇷 🇭🇺 🇷🇴 🇺🇦\n📄 Dhindora.S02E05.Jiju.Please.1080p.NF.WEB.DL.DDP5.1.Atmos.H.264-playWEB.mkv',
  behaviorHints: { videoSize: 1091659634, filename: 'Dhindora.S02E05.Jiju.Please.1080p.NF.WEB.DL.DDP5.1.Atmos.H.264-playWEB.mkv' },
};
const torzCam = {
  infoHash: '53fda21807afa64728a2af0e5761bb3f87a2ce2c',
  name: '[P2P]\nTorz\n1080p',
  description: '💿 CAM 🎞️ H264\n🎧 stereo\n📦 5.3 GB 〽️ 522 KB/s 👤 9\n🌐 🇬🇧\n📄 Ramayana.Rise.of.a.Legend.2026.camrip.1080p.mp4',
  behaviorHints: { videoSize: 5736530755, filename: 'Ramayana.Rise.of.a.Legend.2026.camrip.1080p.mp4' },
};
{
  const { kept, cam } = processSourceStreams('torz', [torzRemux, torzPack, torzCam], opts('desktop'));
  eq(kept.length, 2, 'Torz clean rows kept, CAM row to cam pool');
  eq(cam.length, 1, 'Torz CAM tier line routes to cam pool');
  const dangal = kept.find((p) => p.displayTitle.includes('Dangal'));
  eq(dangal.resolution, 1080, 'Torz resolution from name label');
  check(dangal.langs.has('hindi'), 'Torz 🎙️ flag = Hindi audio');
  check(!dangal.audioLangs.has('chinese'), 'Torz 💬 subtitle flag is NOT audio');
  eq(dangal.seeders, 2, 'Torz seeders from 👤');
  eq(dangal.size.value, 45, 'Torz 📦 pack size when no 💾');
  check(dangal.visual.includes('Remux'), 'Torz 💿 tier line = Remux tag');
  const ep = kept.find((p) => p.displayTitle.includes('Dhindora'));
  eq(ep.size.value, 1.0, 'Torz pack row size = 💾 file size, not 📦 pack total');
  check(ep.visual.includes('WEB-DL'), 'Torz WEB-DL tier tag');
  check(ep.langs.has('hindi'), 'Torz episode Hindi flag');
  check(formatStream(ep, 1).description.includes('Stream 2 · Torz'), 'label line Torz');
}

console.log('(2) source order with torz at #2');
{
  const row = (src, size, hash) => processSourceStreams(src, [{
    name: 'X\n1080p',
    title: `Movie 2026 1080p WEB-DL Hindi x264\n👤 50 💾 ${size} GB ⚙️ EXT\n🇮🇳`,
    description: `📄 Movie.2026.1080p.WEB-DL.Hindi.mkv\n📺 1080p | webdl | h264\n🌐 🇮🇳\n💾 ${size} GiB   👥 50 seeders`,
    infoHash: hash,
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv', seeders: 50 },
  }], opts('desktop')).kept;
  const torzRow = processSourceStreams('torz', [{
    name: '[P2P]\nTorz\n1080p',
    description: '💿 WEB-DL 🎞️ H264\n📦 2.05 GB 👤 50\n🎙️ 🇮🇳\n📄 Movie.2026.1080p.WEB-DL.Hindi.mkv',
    infoHash: 'dd00000000000000000000000000000000000000'.slice(0, 40),
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv' },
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
    { streams: torzRow, cam: [] },
    { streams: row('torrentio', '2.00', 'aa00000000000000000000000000000000000000'.slice(0, 40)), cam: [] },
  ], 40, cmps('desktop'));
  eq(merged.parsed.map((p) => p.source).join(','),
    'hdhub,penguplay,torrentio,torz,meteor,torrentsdb',
    'v1.9.0: direct by score, torrent last');
}

console.log('(3) health-check demote + fail-open (mocked fetch)');
const httpRow = (source, url) => ({ source, displayTitle: url, raw: { url } });
const torrentRow = () => ({ source: 'torrentio', displayTitle: 'torrent', raw: { infoHash: 'aa' } });
async function healthTests() {
  // Dead 404 demoted below alive rows; relative order kept.
  {
    const rows = [httpRow('hdhub', 'https://dead.example/x'), torrentRow(), httpRow('penguplay', 'https://alive.example/y')];
    const fetchFn = async (url) => ({ status: url.includes('dead') ? 404 : 200, body: null });
    const { parsed, demoted } = await healthCheckDemote(rows, { fetchFn });
    eq(demoted, 1, '404 row demoted');
    eq(parsed.map((p) => p.displayTitle).join(','),
      'torrent,https://alive.example/y,https://dead.example/x',
      'dead row below every alive row');
  }
  // 5xx demotes; 403 HEAD + 206 range GET keeps rank (host refuses HEAD).
  {
    const rows = [httpRow('hdhub', 'https://err.example/x'), httpRow('hdhub', 'https://nohead.example/y')];
    const fetchFn = async (url, o) => {
      if (url.includes('err')) return { status: 503, body: null };
      return { status: o.method === 'HEAD' ? 403 : 206, body: null };
    };
    const { parsed, demoted } = await healthCheckDemote(rows, { fetchFn });
    eq(demoted, 1, '503 demoted, HEAD-refusing host kept');
    eq(parsed[0].displayTitle, 'https://nohead.example/y', 'range-GET-alive row on top');
  }
  // Fail-open: network error / timeout keeps rank.
  {
    const rows = [httpRow('penguplay', 'https://slow.example/x'), torrentRow()];
    const fetchFn = async () => { throw new Error('socket hang up'); };
    const { parsed, demoted } = await healthCheckDemote(rows, { fetchFn });
    eq(demoted, 0, 'network error = fail-open, no demotion');
    eq(parsed[0].source, 'penguplay', 'order unchanged on probe failure');
  }
  // v2.0.9 flip: 403 on both HEAD and range GET = dead/blocked
  // file (live pixeldrain 403 JSON, Beast Games S2E1) — demoted.
  // HEAD-only 403 with GET alive still keeps rank (above).
  {
    const rows = [httpRow('hdhub', 'https://blocked.example/x'), torrentRow()];
    const fetchFn = async () => ({ status: 403, body: null });
    const { demoted } = await healthCheckDemote(rows, { fetchFn });
    eq(demoted, 1, '403/403 demoted (v2.0.9)');
  }
  // Only top 5 HTTP rows probed; torrents never probed.
  {
    let probes = 0;
    const rows = [torrentRow(),
      ...Array.from({ length: 7 }, (_, i) => httpRow('hdhub', `https://h${i}.example/x`))];
    const fetchFn = async () => { probes++; return { status: 200, body: null }; };
    await healthCheckDemote(rows, { fetchFn });
    eq(probes, 7, 'top HTTP rows probed (v2.0.9: HEALTH_TOP_N 8, all 7 rows probed)');
  }
  // Budget cap: a hanging probe cannot exceed the budget by much.
  {
    const rows = [httpRow('hdhub', 'https://hang.example/x')];
    const fetchFn = (url, o) => new Promise((resolve, reject) => {
      o.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const t0 = Date.now();
    const { demoted } = await healthCheckDemote(rows, { fetchFn, budgetMs: 200 });
    check(Date.now() - t0 < 600, `hanging probe cut by budget (${Date.now() - t0}ms)`);
    eq(demoted, 0, 'hanging probe = fail-open');
  }
}

console.log('(4) hasHindiDub signal');
{
  eq(hasHindiDub({ original_language: 'te', spoken_languages: [{ iso_639_1: 'te' }, { iso_639_1: 'hi' }] }),
    true, 'Telugu original + Hindi spoken = Hindi dub');
  eq(hasHindiDub({ original_language: 'hi', spoken_languages: [{ iso_639_1: 'hi' }] }),
    false, 'Hindi original is not a dub');
  eq(hasHindiDub({ original_language: 'en', spoken_languages: [{ iso_639_1: 'en' }] }),
    false, 'English-only spoken = no Hindi dub');
  eq(hasHindiDub(null), false, 'null detail = false');
  eq(hasHindiDub({ original_language: 'ko' }), false, 'missing spoken_languages = false');
}

healthTests().then(() => {
  console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => { console.error(e); process.exit(1); });
