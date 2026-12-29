'use strict';
// v2.0.9 Beast Games S3E4 regression: explicit Hindi above bare
// Multi, episode size/bitrate, health-probe dead-GET + budget.
const assert = require('assert');
const { MANIFEST } = require('../app/lib/manifest');
const { compareWithProfile, streamScore, languageRank, sizeClass, formatStream } = require('../app/lib/parse');
const { healthCheckDemote, HEALTH_TOP_N, HEALTH_BUDGET_MS } = require('../app/lib/sources');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
assert.strictEqual(MANIFEST.version, '2.1.0');
assert.strictEqual(MANIFEST.catalogs.length, 20);
assert.strictEqual(MANIFEST.id, 'com.bharatstreams');

// Language: Hindi 0 < bare Multi 0.5 < English 1
assert.strictEqual(languageRank(new Set(['hindi', 'english'])), 0);
assert.strictEqual(languageRank(new Set(['multi'])), 0.5);
assert.strictEqual(languageRank(new Set(['english'])), 1);

const mk = (o) => ({ source: 'hdhub', resolution: 1080, visual: ['WEB-DL'], encode: ['x264'],
  audio: ['DD+'], channels: '2.0', seeders: null, displayTitle: 'Beast Games', raw: { url: 'https://x.example/f.mkv' }, ...o });
const hindi118 = mk({ langs: new Set(['hindi', 'english']), audioLangs: new Set(['hindi', 'english']),
  size: { value: 1.18, unit: 'GB' }, isSeries: true });
const multi383 = mk({ langs: new Set(['multi']), audioLangs: new Set(),
  size: { value: 3.83, unit: 'GB' }, isSeries: true });
const multi720 = mk({ langs: new Set(['multi']), audioLangs: new Set(), resolution: 720,
  size: { value: 889.5, unit: 'MB' }, isSeries: true });
const hindi720 = mk({ langs: new Set(['hindi', 'english']), audioLangs: new Set(['hindi', 'english']),
  resolution: 720, size: { value: 549.1, unit: 'MB' }, isSeries: true });
for (const prof of ['desktop', 'phone']) {
  const cfg = DEFAULT_PROFILES[prof];
  assert.ok(compareWithProfile(hindi118, multi383, cfg) < 0, `${prof}: Hindi 1.18 above Multi 3.83`);
  assert.ok(compareWithProfile(hindi720, multi720, cfg) < 0, `${prof}: Hindi 720 above Multi 720`);
}
// Episode size classes: 549MB ep efficient, 3.83GB ep oversized;
// same sizes as a movie keep old classes.
assert.strictEqual(sizeClass(hindi720), 0, '549MB episode efficient');
assert.strictEqual(sizeClass(multi383), 2, '3.83GB episode oversized');
assert.strictEqual(sizeClass({ ...hindi720, isSeries: false }), 3, '549MB movie still tiny');
// Multi label shown, Hindi never invented
assert.ok(formatStream(multi383, 0).description.includes('Audio: Multi | DD+ 2.0'), 'Multi label');
// AV1 penalised vs x264 twin
const cfg = DEFAULT_PROFILES.desktop;
assert.ok(streamScore(mk({ langs: new Set(['hindi']), size: { value: 2, unit: 'GB' }, encode: ['x264'] }), cfg)
  > streamScore(mk({ langs: new Set(['hindi']), size: { value: 2, unit: 'GB' }, encode: ['AV1'] }), cfg), 'AV1 below x264');

(async () => {
  assert.strictEqual(HEALTH_TOP_N, 20);
  assert.strictEqual(HEALTH_BUDGET_MS, 1800);
  // Range-GET 403 = dead (pixeldrain removed file); HEAD 403 + GET 206 alive.
  const rows = [
    { source: 'hdhub', displayTitle: 'dead403', raw: { url: 'https://dead.example/x' } },
    { source: 'hdhub', displayTitle: 'alive', raw: { url: 'https://alive.example/y' } },
    { source: 'hdhub', displayTitle: 'html', raw: { url: 'https://html.example/z' } },
  ];
  const fetchFn = async (url, o) => {
    if (url.includes('dead')) return { status: 403, body: null, headers: { get: () => 'application/json' } };
    if (url.includes('html')) return { status: 200, body: null, headers: { get: () => 'text/html' } };
    return { status: o.method === 'HEAD' ? 403 : 206, body: null, headers: { get: () => 'video/matroska' } };
  };
  const { parsed, demoted } = await healthCheckDemote(rows, { fetchFn });
  assert.strictEqual(demoted, 2, 'GET-403 + HTML demoted');
  assert.strictEqual(parsed[0].displayTitle, 'alive', 'playable row #1');
  console.log('test-v209 OK');
})().catch((e) => { console.error(e); process.exit(1); });
