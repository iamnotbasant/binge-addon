// v2.0.0 subtitles: Hindi first, English second, other languages
// dropped, dedupe, cap, manifest resource declared.
'use strict';
const assert = require('assert');
const { shapeSubtitles } = require('../app/lib/subtitles');
const { MANIFEST } = require('../app/lib/manifest');

assert.strictEqual(MANIFEST.version, '2.0.3');
assert.ok(MANIFEST.resources.some((r) => r && r.name === 'subtitles'), 'subtitles resource');
assert.strictEqual(MANIFEST.catalogs.length, 20);
assert.strictEqual(MANIFEST.id, 'com.bharatstreams');

const raw = [
  { id: '1', url: 'https://x/eng1.srt', lang: 'eng', movieReleaseName: 'Dangal 2016' },
  { id: '2', url: 'https://x/tur.srt', lang: 'tur' },
  { id: '3', url: 'https://x/hin.srt', lang: 'hin' },
  { id: '4', url: 'https://x/eng1.srt', lang: 'eng' }, // dupe url
  { id: '5', url: '', lang: 'hin' }, // no url
];
const out = shapeSubtitles(raw);
assert.deepStrictEqual(out.map((s) => s.lang), ['hin', 'eng']);
assert.strictEqual(out[1].releaseName, 'Dangal 2016');
assert.deepStrictEqual(shapeSubtitles(null), []);
console.log('test-v200 OK');
