'use strict';
// v2.1.0 (basant 29 Dec 2026 laptop logs): huge-file demotion within
// the same audio tier (Hindi priority stays absolute), wider dead
// probe, dead/slow direct below alive direct but above torrent,
// dead hubcloud lowest.
const assert = require('assert');
const { MANIFEST } = require('../app/lib/manifest');
const { compareWithProfile, streamScore } = require('../app/lib/parse');
const { healthCheckDemote, HEALTH_TOP_N, HEALTH_BUDGET_MS } = require('../app/lib/sources');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
assert.strictEqual(MANIFEST.version, '2.1.0');
assert.strictEqual(MANIFEST.catalogs.length, 20);
const cfg = DEFAULT_PROFILES.desktop;
const mk = (o) => ({ source: 'hdhub', resolution: 1080, visual: ['WEB-DL'], encode: ['x264'],
  audio: ['DD+'], channels: '5.1', seeders: null, displayTitle: 'X',
  langs: new Set(['hindi', 'english']), raw: { url: 'https://cdn.example/f.mkv' }, ...o });

// Sane 1080p Hindi direct beats huge Hindi direct (Deadpool shape:
// 2.71 GB BluRay vs 7.62 / 11.96 GB BluRay, same audio).
const sane = mk({ size: { value: 2.71, unit: 'GB' }, visual: ['BluRay'] });
const big762 = mk({ size: { value: 7.62, unit: 'GB' }, visual: ['BluRay'] });
const huge1196 = mk({ size: { value: 11.96, unit: 'GB' }, visual: ['BluRay'] });
assert.ok(compareWithProfile(sane, big762, cfg) < 0, 'sane Hindi above 7.62GB Hindi');
assert.ok(compareWithProfile(sane, huge1196, cfg) < 0, 'sane Hindi above 11.96GB Hindi');
assert.ok(compareWithProfile(big762, huge1196, cfg) < 0, '7.62 above 11.96');
// Even a WEBRip sane row beats a huge BluRay same-audio row.
const saneRip = mk({ size: { value: 2.9, unit: 'GB' }, visual: ['WEBRip'] });
assert.ok(compareWithProfile(saneRip, huge1196, cfg) < 0, 'sane WEBRip above huge BluRay');
// Hindi priority absolute: Hindi huge still above English small.
const hindiHuge = mk({ size: { value: 12.01, unit: 'GB' } });
const englishSmall = mk({ size: { value: 2.16, unit: 'GB' }, langs: new Set(['english']) });
assert.ok(compareWithProfile(hindiHuge, englishSmall, cfg) < 0, 'Hindi huge above English small');
// Named Hindi above bare Multi even when Multi is smaller.
const multiSmall = mk({ size: { value: 1.8, unit: 'GB' }, langs: new Set(['multi']) });
assert.ok(compareWithProfile(hindiHuge, multiSmall, cfg) < 0, 'named Hindi above bare Multi');
// Episode basis kept: 1.18 GB Hindi ep untouched, beats 3.83 GB ep.
const ep118 = mk({ size: { value: 1.18, unit: 'GB' }, isSeries: true });
const ep383 = mk({ size: { value: 3.83, unit: 'GB' }, isSeries: true });
assert.ok(compareWithProfile(ep118, ep383, cfg) < 0, 'episode sane above heavy');
// Phone: Hindi 720 sane still above Hindi 1080 huge.
const phone = DEFAULT_PROFILES.phone;
const hindi720 = mk({ resolution: 720, size: { value: 900, unit: 'MB' } });
assert.ok(compareWithProfile(hindi720, hindiHuge, phone) < 0, 'phone Hindi 720 above huge 1080');

// Health class order within Hindi: alive direct (even CAM) >
// dead/slow direct > torrent > dead hubcloud.
const aliveCam = mk({ isCam: true, camKind: 'HDTC', camRank: 1, printVersion: 3, size: { value: 2, unit: 'GB' } });
const deadDirect = mk({ healthDead: true, size: { value: 2, unit: 'GB' } });
const slowDirect = mk({ slowStart: true, size: { value: 2, unit: 'GB' } });
const torrent = mk({ source: 'torrentio', seeders: 500, size: { value: 2, unit: 'GB' }, raw: { infoHash: 'abc' } });
const hubcloud = mk({ size: { value: 2, unit: 'GB' }, raw: { url: 'https://pixel.hubcloud.mov/f' } });
const ordered = [hubcloud, torrent, deadDirect, aliveCam, slowDirect]
  .sort((a, b) => compareWithProfile(a, b, cfg));
assert.strictEqual(ordered[0], aliveCam, 'alive CAM direct first');
assert.ok(ordered.indexOf(deadDirect) < ordered.indexOf(torrent), 'dead direct above torrent');
assert.ok(ordered.indexOf(slowDirect) < ordered.indexOf(torrent), 'slow direct above torrent');
assert.strictEqual(ordered[ordered.length - 1], hubcloud, 'hubcloud lowest');

(async () => {
  assert.strictEqual(HEALTH_TOP_N, 20);
  assert.strictEqual(HEALTH_BUDGET_MS, 1800);
  // Mid-list dead rows now probed: 15 direct rows, dead ones at
  // positions 12-15 (old top-8 never reached them); 429 = slow.
  const rows = [];
  for (let i = 0; i < 15; i++) {
    const kind = i >= 12 ? 'dead' : i === 11 ? 'limited' : 'alive';
    rows.push({ source: 'pencari', displayTitle: `${kind}${i}`, raw: { url: `https://${kind}.example/${i}` } });
  }
  const fetchFn = async (url) => {
    if (url.includes('dead')) return { status: 404, body: null, headers: { get: () => 'text/plain' } };
    if (url.includes('limited')) return { status: 429, body: null, headers: { get: () => 'text/plain' } };
    return { status: 206, body: null, headers: { get: () => 'video/mp4' } };
  };
  const { demoted, probed } = await healthCheckDemote(rows, { fetchFn });
  assert.strictEqual(probed, 15, 'all 15 direct rows probed');
  assert.strictEqual(demoted, 3, 'mid-list dead rows demoted');
  assert.ok(rows[11].slowStart && !rows[11].healthDead, '429 slowStart not dead');
  console.log('test-v210 OK');
})().catch((e) => { console.error(e); process.exit(1); });
