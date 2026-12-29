// v2.2.0: hero poster quality + clear hero catalog names.
'use strict';
const assert = require('assert');
const { resizeMetaImages, resizeMetas } = require('../app/lib/images');
const { buildMetaFromTmdb } = require('../app/lib/meta');
const { catalogs, MANIFEST } = require('../app/lib/manifest');

let n = 0; const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

// meta large sizes
const m = buildMetaFromTmdb('tt1', 'movie', { title: 'X', poster_path: '/p.jpg', backdrop_path: '/b.jpg', genres: [], credits: {} });
eq(m.poster, 'https://image.tmdb.org/t/p/w500/p.jpg', 'meta poster w500');
eq(m.background, 'https://image.tmdb.org/t/p/w1280/b.jpg', 'meta background w1280');

// phone downsizes, desktop/tv keep, no mutation
const stored = { poster: 'https://image.tmdb.org/t/p/w500/p.jpg', background: 'https://image.tmdb.org/t/p/w1280/b.jpg' };
const phone = resizeMetaImages(stored, 'phone');
eq(phone.poster, 'https://image.tmdb.org/t/p/w342/p.jpg', 'phone poster w342');
eq(phone.background, 'https://image.tmdb.org/t/p/w780/b.jpg', 'phone background w780');
eq(stored.poster, 'https://image.tmdb.org/t/p/w500/p.jpg', 'stored not mutated');
eq(resizeMetaImages(stored, 'desktop'), stored, 'desktop unchanged');
eq(resizeMetaImages(stored, 'tv'), stored, 'tv unchanged');
eq(resizeMetas([stored], 'phone')[0].background, 'https://image.tmdb.org/t/p/w780/b.jpg', 'metas phone');
eq(resizeMetaImages({ poster: 'https://example.com/x.jpg' }, 'phone').poster, 'https://example.com/x.jpg', 'non-tmdb untouched');

// hero catalog names clear + ids unchanged
const byId = Object.fromEntries(catalogs().map((c) => [c.id, c.name]));
eq(byId['trending-indian-movie'], 'Trending in India — Movies', 'india movies name');
eq(byId['trending-indian-series'], 'Trending in India — Series', 'india series name');
eq(byId['global-trending-movie'], 'Trending Worldwide — Movies', 'world movies name');
eq(byId['global-trending-series'], 'Trending Worldwide — Series', 'world series name');
eq(MANIFEST.version, '2.2.0', 'version');
eq(catalogs().length, 20, 'still 20 catalogs');

console.log(`test-v220 PASS (${n} checks)`);
