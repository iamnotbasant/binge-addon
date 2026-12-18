// Binge Addon — v1.6.9 title-card logo language priority
// (basant, 13 Dec 2026).
//
// Photo report: a Suriya film's detail page showed a Telugu title
// card. pickLogo was "English else logos[0]" and TMDB's first logo
// for that title was Telugu (no English logo exists). Basant's rule:
// English first, then Hindi, then others. meta-fetch now also asks
// TMDB for en+hi+null images so Hindi logos are actually returned.
//
// Covers: manifest 1.6.9; pickLogo en > hi > first; no logos ->
// undefined; buildMetaFromTmdb carries the picked logo.
// Run: node tests/test-v169.js (exit 0 = all pass)
'use strict';

const { MANIFEST, catalogs } = require('../app/lib/manifest');
const { pickLogo, buildMetaFromTmdb } = require('../app/lib/meta');

let fail = 0;
const check = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗ FAIL'} ${msg}`); if (!ok) fail++; };
const eq = (got, want, msg) => check(got === want, `${msg}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);

console.log('(0) manifest');
eq(MANIFEST.version, '1.8.0', 'manifest version 1.8.0');
eq(MANIFEST.id, 'com.bharatstreams', 'manifest id unchanged');
eq(catalogs().length, 20, '20 catalogs (v1.7.8 Hindi Dubbed rows)');

console.log('(1) pickLogo priority');
const L = (lang, path) => ({ iso_639_1: lang, file_path: path });
eq(pickLogo({ logos: [L('te', '/te.png'), L('hi', '/hi.png'), L('en', '/en.png')] }),
  'https://image.tmdb.org/t/p/w500/en.png', 'English beats Hindi and Telugu');
eq(pickLogo({ logos: [L('te', '/te.png'), L('hi', '/hi.png')] }),
  'https://image.tmdb.org/t/p/w500/hi.png', 'Hindi beats Telugu when no English (the reported case)');
eq(pickLogo({ logos: [L('te', '/te.png'), L('ta', '/ta.png')] }),
  'https://image.tmdb.org/t/p/w500/te.png', 'neither English nor Hindi: first logo, never invented');
eq(pickLogo({ logos: [L(null, '/null.png'), L('hi', '/hi.png')] }),
  'https://image.tmdb.org/t/p/w500/hi.png', 'Hindi beats language-less logo');
eq(pickLogo({ logos: [] }), undefined, 'no logos -> undefined');
eq(pickLogo({}), undefined, 'no images -> undefined');
eq(pickLogo(undefined), undefined, 'undefined images -> undefined');
eq(pickLogo({ logos: [{ iso_639_1: 'en' }, L('hi', '/hi.png')] }),
  'https://image.tmdb.org/t/p/w500/hi.png', 'logo without file_path is skipped');

console.log('(2) buildMetaFromTmdb');
{
  const meta = buildMetaFromTmdb('tt0000000', 'movie', {
    title: 'Scene', release_date: '2026-01-01', overview: 'x',
    images: { logos: [L('te', '/te.png'), L('hi', '/hi.png')] },
    credits: { cast: [], crew: [] }, genres: [],
  });
  eq(meta.logo, 'https://image.tmdb.org/t/p/w500/hi.png', 'meta logo follows en > hi > any');
}

console.log(fail === 0 ? 'RESULT: ALL CHECKS PASS' : `RESULT: ${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
