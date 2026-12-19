// Binge Addon — v1.7.9 PencariMovie source (basant, 18 Dec 2026).
//
// Reddit r/nuvioaddons "Telegram Movie Finder" (17 Dec 2026) =
// PencariMovie Server, Telegram-hosted direct HTTP links. Basant:
// "Test karke dekho, Hindi mile to Binge me add karo", then approved
// read-only data check. Live probe 18 Dec (stream1.pencarimovie.com):
// Dangal 101 rows/53 Hindi-signal, Ramayana 27/8, Jailer 2 11/2,
// Dhindora S02E05 none; warm 1.1–1.5 s, cold first-hit up to ~6.5 s
// (3.5 s source timeout + early-return cover). Ranked in the
// direct-HTTP group: hdhub > pencari > penguplay.
//
// Covers: manifest 1.7.9/20/id; real probe rows parse (Hindi from
// filename, 💬 subtitle line never audio, Direct label falls back
// to filename resolution, placeholder dropped); source order.
// Run: node tests/test-v179.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
const { processSourceStreams, compareWithProfile, compareCamWithProfile } = require('../app/lib/parse');
const { mergeStreamResults } = require('../app/lib/sources');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

const cmps = (id) => ({
  compare: (a, b) => compareWithProfile(a, b, DEFAULT_PROFILES[id]),
  compareCam: (a, b) => compareCamWithProfile(a, b, DEFAULT_PROFILES[id]),
});
const opts = (id) => ({ maxRes: DEFAULT_PROFILES[id].maxRes, profileCfg: DEFAULT_PROFILES[id] });

// Real rows from the 18 Dec 2026 probe (urls shortened).
const dangalHindi = {
  name: 'PencariMovie 1080p\n10bit',
  description: 'Dangal.2016.1080p.10bit.BluRay.x265.EAC3.7.1.ESub.Hindi.PeXO.mkv\n💾 3.3 GB • ⚡ Telegram • BluRay • 10bit • HEVC • DDP\n💬 🇬🇧 English / 🇮🇳 Hindi',
  url: 'https://stream1.pencarimovie.com/api/download/fake1',
  behaviorHints: { filename: 'Dangal.2016.1080p.10bit.BluRay.x265.EAC3.7.1.ESub.Hindi.PeXO.mkv', videoSize: 3591776463 },
};
const ramayanaNoLang = {
  name: 'PencariMovie 1080p\n10bit',
  description: 'Ramayana.Rise.of.a.Legend.2026.1080p.WEB.DL.x265.10bit.AAC.2.0.mkv\n💾 3.1 GB • ⏱ 3h 22m • ⚡ Telegram • WEB-DL • 10bit • HEVC • AAC',
  url: 'https://stream1.pencarimovie.com/api/download/fake2',
  behaviorHints: { filename: 'Ramayana.Rise.of.a.Legend.2026.1080p.WEB.DL.x265.10bit.AAC.2.0.mkv', videoSize: 3276078285 },
};
const jailerTamilSubsOnly = {
  name: 'PencariMovie 1080p',
  description: 'PrakyTV.Jailer.2.2026.Tamil.TRUE.WEB.DL.1080p.A.mkv\n💾 3.0 GB • ⚡ Telegram • WEB-DL • H.264 • DDP5.1\n💬 🇬🇧 English',
  url: 'https://stream1.pencarimovie.com/api/download/fake3',
  behaviorHints: { filename: 'PrakyTV.Jailer.2.2026.Tamil.TRUE.WEB.DL.1080p.A.mkv', videoSize: 3210141001 },
};
const placeholder = {
  name: '📢 Help us index more content!',
  description: 'Forward, upload, or add your files to our Telegram bot — every file you send gets indexed and becomes available to everyone.',
};

console.log('(0) manifest');
eq(MANIFEST.version, '1.8.1', 'manifest version 1.8.0');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs');

console.log('(1) probe rows parse');
{
  const r = processSourceStreams('pencari', [placeholder, dangalHindi], opts('desktop'));
  eq(r.kept.length, 1, 'placeholder (no url) dropped, Hindi row kept');
  const p = r.kept[0];
  eq(p.source, 'pencari', 'source tagged pencari');
  eq(p.resolution, 1080, 'resolution from name label');
  check([...(p.audioLangs || p.langs || [])].includes('hindi'), 'Hindi audio from filename');
  check(Math.abs((p.size && p.size.value) - 3.3) < 0.01, 'size 3.3 GB from 💾 line');
}
{
  const r = processSourceStreams('pencari', [ramayanaNoLang], opts('desktop'));
  eq(r.kept.length, 1, 'no-language row kept (unknown, ranked last)');
  check(![...(r.kept[0].audioLangs || [])].includes('hindi'), 'Hindi not invented');
}
{
  const r = processSourceStreams('pencari', [jailerTamilSubsOnly], opts('desktop'));
  eq(r.kept.length, 0, 'Tamil-only row dropped by language rule (💬 English subs not audio)');
}

console.log('(2) source order: hdhub > pencari > penguplay');
{
  const mk = (src, stream) => processSourceStreams(src, [stream], opts('desktop')).kept;
  const hub = mk('hdhub', {
    name: 'HdHub 1080p',
    description: '[PixelDrain] [💾 2.00GB] Movie.2026.1080p.WEB-DL.Hindi.mkv\nHindi\npixeldrain | HdHub',
    url: 'https://pixeldrain.dev/api/file/fake?download',
    behaviorHints: { notWebReady: true },
  });
  const pencari = mk('pencari', {
    name: 'PencariMovie 1080p',
    description: 'Movie.2026.1080p.WEB-DL.Hindi.mkv\n💾 2.1 GB • ⚡ Telegram • WEB-DL • H.264 • AAC',
    url: 'https://stream1.pencarimovie.com/api/download/fake4',
    behaviorHints: { filename: 'Movie.2026.1080p.WEB-DL.Hindi.mkv', videoSize: 2100000000 },
  });
  const pengu = mk('penguplay', {
    name: '🐧 PenguPlay 🧊 1080p • MovieBox',
    description: '🍿 Movie (2026)\n🎞️ 1080p • WEB-DL • x264 • ~2.0 Mbps\n🛰️ Source: MovieBox\n💾 2.20 GB\n🎧 Audio: Hindi',
    url: 'https://cdn.example.com/fake-movie.mp4',
    behaviorHints: { notWebReady: true, filename: 'Movie.2026.1080p.WEB-DL.Hindi.mp4|^|pad' },
  });
  const merged = mergeStreamResults(
    [{ streams: pengu, cam: [] }, { streams: pencari, cam: [] }, { streams: hub, cam: [] }],
    40, cmps('desktop'),
  );
  eq(merged.parsed.map((p) => p.source).join(','), 'hdhub,pencari,penguplay',
    'same Hindi/1080p/WEB-DL — HdHub, then PencariMovie, then PenguPlay');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
