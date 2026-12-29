// Binge Addon — per-profile TMDB image sizing (v2.2.0).
// Catalog/meta builders store the LARGE sizes (poster w500,
// background w1280) so the desktop hero (1920px screen) is sharp —
// before v2.2.0 catalog metas had no background at all and meta
// background was w780, stretched blurry across the laptop hero.
// Phone requests get the small sizes back (poster w342, background
// w780) so mobile data stays light. TV keeps large (big screen).
// Only TMDB image URLs are rewritten; anything else passes through.
'use strict';

function resizeTmdb(url, size) {
  if (typeof url !== 'string') return url;
  return url.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)w\d+(\/)/, `$1${size}$2`);
}

// Returns a shallow copy sized for the profile; never mutates the
// cached/bundled meta object.
function resizeMetaImages(meta, profile) {
  if (!meta || typeof meta !== 'object') return meta;
  if (profile !== 'phone') return meta; // desktop/tv/custom: large as stored
  const out = { ...meta };
  if (out.poster) out.poster = resizeTmdb(out.poster, 'w342');
  if (out.background) out.background = resizeTmdb(out.background, 'w780');
  return out;
}

function resizeMetas(metas, profile) {
  if (!Array.isArray(metas) || profile !== 'phone') return metas;
  return metas.map((m) => resizeMetaImages(m, profile));
}

module.exports = { resizeTmdb, resizeMetaImages, resizeMetas };
