'use strict';
// v2.3.0 (basant 29 Dec 2026, Fool Night S01E01 screenshot):
// Hindi torrents sat Stream 1-4 above HdHub Multi direct Stream
// 5-6 because language outranked transport. New order: direct
// before torrent across languages; Hindi first within direct and
// within torrent separately. Dead hubcloud still lowest.
const assert = require('assert');
const { MANIFEST } = require('../app/lib/manifest');
const { compareWithProfile } = require('../app/lib/parse');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
assert.strictEqual(MANIFEST.version, '2.3.0');
const cfg = DEFAULT_PROFILES.desktop;
const phone = DEFAULT_PROFILES.phone;
const mk = (o) => ({ source: 'hdhub', resolution: 1080, visual: ['WEB-DL'], encode: ['x264'],
  audio: ['DD+'], channels: '5.1', seeders: null, displayTitle: 'Fool Night S01E01',
  langs: new Set(['multi']), isSeries: true,
  raw: { url: 'https://cdn.example/f.mkv' }, ...o });

// Exact Fool Night shape from the screenshot.
const hindiTorrent = mk({ source: 'torrentio', seeders: 300,
  langs: new Set(['hindi', 'english']), size: { value: 540.86, unit: 'MB' },
  raw: { infoHash: 'a' } });
const hindiTorz = mk({ source: 'torz', seeders: 200,
  langs: new Set(['hindi', 'english', 'french']), size: { value: 1.4, unit: 'GB' },
  raw: { infoHash: 'b' } });
const hdhubMulti106 = mk({ size: { value: 1.06, unit: 'GB' },
  visual: ['WEB-DL', 'Dolby Vision', 'HDR'] });
const hdhubMulti839 = mk({ size: { value: 839.49, unit: 'MB' } });
assert.ok(compareWithProfile(hdhubMulti106, hindiTorrent, cfg) < 0,
  'HdHub Multi direct above Hindi torrent');
assert.ok(compareWithProfile(hdhubMulti839, hindiTorz, cfg) < 0,
  'HdHub Multi direct above Hindi Torz');
const fool = [hindiTorrent, hindiTorz, hdhubMulti839, hdhubMulti106]
  .sort((a, b) => compareWithProfile(a, b, cfg));
assert.ok(fool.indexOf(hdhubMulti106) < fool.indexOf(hindiTorrent), 'direct block first');
assert.ok(fool.indexOf(hdhubMulti839) < fool.indexOf(hindiTorz), 'both HdHub above torrents');

// Full tier order: Hindi direct > Multi direct > Hindi torrent >
// other torrent > dead hubcloud.
const hindiDirect = mk({ langs: new Set(['hindi', 'english']), size: { value: 900, unit: 'MB' } });
const multiDirect = mk({ size: { value: 900, unit: 'MB' } });
const englishDirect = mk({ langs: new Set(['english']), size: { value: 900, unit: 'MB' } });
const englishTorrent = mk({ source: 'torrentio', seeders: 900,
  langs: new Set(['english']), size: { value: 900, unit: 'MB' }, raw: { infoHash: 'c' } });
const hubcloud = mk({ langs: new Set(['hindi']), size: { value: 900, unit: 'MB' },
  raw: { url: 'https://pixel.hubcloud.mov/f' } });
const tiers = [hubcloud, englishTorrent, hindiTorrent, englishDirect, multiDirect, hindiDirect]
  .sort((a, b) => compareWithProfile(a, b, cfg));
assert.deepStrictEqual(tiers,
  [hindiDirect, multiDirect, englishDirect, hindiTorrent, englishTorrent, hubcloud],
  'Hindi direct > Multi direct > English direct > Hindi torrent > English torrent > hubcloud');

// Within direct: named Hindi still beats bare Multi even if huge;
// clean still beats CAM same language; dead direct still above torrent.
const hindiHugeDirect = mk({ langs: new Set(['hindi']), isSeries: false,
  size: { value: 12.01, unit: 'GB' } });
assert.ok(compareWithProfile(hindiHugeDirect, multiDirect, cfg) < 0,
  'named Hindi direct above Multi direct');
const cleanMulti = mk({ size: { value: 2, unit: 'GB' } });
const camMulti = mk({ isCam: true, camKind: 'HDTC', camRank: 1, printVersion: 3,
  size: { value: 2, unit: 'GB' } });
assert.ok(compareWithProfile(cleanMulti, camMulti, cfg) < 0, 'clean above CAM within direct');
const deadHindiDirect = mk({ healthDead: true, langs: new Set(['hindi']),
  size: { value: 900, unit: 'MB' } });
assert.ok(compareWithProfile(multiDirect, deadHindiDirect, cfg) < 0,
  'alive Multi direct above dead Hindi direct');
assert.ok(compareWithProfile(deadHindiDirect, hindiTorrent, cfg) < 0,
  'dead direct still above torrent');

// Phone: same direct-before-torrent, 720p-first kept within direct.
const phoneMulti720 = mk({ resolution: 720, size: { value: 700, unit: 'MB' } });
const phoneHindi1080 = mk({ resolution: 1080, langs: new Set(['hindi']),
  size: { value: 900, unit: 'MB' } });
assert.ok(compareWithProfile(phoneMulti720, hindiTorrent, phone) < 0,
  'phone Multi direct above Hindi torrent');
assert.ok(compareWithProfile(phoneHindi1080, phoneMulti720, phone) < 0,
  'phone Hindi direct above Multi direct (language within direct)');
const phoneHindi720 = mk({ resolution: 720, langs: new Set(['hindi']),
  size: { value: 700, unit: 'MB' } });
assert.ok(compareWithProfile(phoneHindi720, phoneHindi1080, phone) < 0,
  'phone 720p-first within Hindi direct');

console.log('test-v230 OK');
