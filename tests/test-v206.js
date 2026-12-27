'use strict';
const assert = require('assert');
const { MANIFEST } = require('../app/lib/manifest');
const { compareWithProfile, streamScore } = require('../app/lib/parse');
const { DEFAULT_PROFILES } = require('../app/lib/profiles');
assert.strictEqual(MANIFEST.version, '2.0.9');
assert.strictEqual(MANIFEST.catalogs.length, 20);
const cfg = DEFAULT_PROFILES.desktop;
const base = { langs: new Set(['hindi']), resolution: 1080, visual: 'WEB-DL', size: {value:2.4,unit:'GB'}, seeders: 100, displayTitle: 'X', raw: {} };
// direct CAM beats clean torrent (torrent last absolute)
const camDirect = { ...base, source: 'hdhub', isCam: true, camKind: 'HDTC', camRank: 1, printVersion: 4 };
const cleanTorrent = { ...base, source: 'torrentio', isCam: false };
assert.ok(compareWithProfile(camDirect, cleanTorrent, cfg) < 0, 'direct CAM above torrent');
// huge file scores below efficient same-tier
const huge = { ...base, source: 'meteor', size: {value:35,unit:'GB'}, visual: 'Remux' };
const eff = { ...base, source: 'torz', size: {value:1.6,unit:'GB'}, visual: 'WEBRip' };
assert.ok(streamScore(eff, cfg) > streamScore(huge, cfg), 'efficient beats 35GB');
console.log('test-v206 OK');
