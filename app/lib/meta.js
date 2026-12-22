// Binge Addon — meta builder (v1.1.6): TMDB detail payload -> Stremio meta.
// Pure function (no key, no network) so tests can run it offline.
//
// v1.1.6 fixes (basant's Ramayana detail-page report, 19 Nov 2026):
//  - `logo`: TMDB images.logos — English logo preferred, then Hindi,
//    then any (v1.6.9; before that a title with no English logo
//    could show a Telugu title card), w500. The
//    official Stremio meta doc (stremio-addon-sdk 1.6.10,
//    docs/api/responses/meta.md) defines `logo` as an optional PNG URL
//    shown on the detail page. No logo on TMDB -> field omitted, never
//    invented.
//  - `year`: from release_date / first_air_date (e.g. '2026'); the field
//    Cinemeta sends alongside releaseInfo. releaseInfo stays as-is.
//  - cast: STAYS bare name strings. The same official doc defines
//    `cast` as an array of names (string) — there is NO picture/avatar
//    field in the Stremio meta protocol, and Cinemeta itself also sends
//    bare strings (verified live 19 Nov 2026, tt27988879 + tt33318732,
//    no `credits_cast` anywhere). So cast photos cannot come from any
//    addon; only Nuvio's own TMDB Enrichment setting can show them.
//    TMDB profile_path is therefore deliberately NOT used here.
// Everything else (name, poster, background, runtime, director, genres,
// description) is byte-identical to the v2.1.0 handler.
'use strict';

const TMDB_IMG = 'https://image.tmdb.org/t/p';

// Logo language priority (v1.6.9, basant 13 Dec 2026 — a Suriya
// film's detail page showed a Telugu title card): English first,
// then Hindi, then whatever TMDB has. Before this it was English
// else logos[0], and TMDB's first logo for that title was Telugu.
// No logos -> undefined, never invented.
function pickLogo(images) {
  const logos = ((images && images.logos) || []).filter((l) => l && l.file_path);
  if (!logos.length) return undefined;
  const pick = logos.find((l) => l.iso_639_1 === 'en')
    || logos.find((l) => l.iso_639_1 === 'hi')
    || logos[0];
  return `${TMDB_IMG}/w500${pick.file_path}`;
}

function buildMetaFromTmdb(imdbId, type, d) {
  const credits = d.credits || {};
  // v1.8.8 CREATORS (basant, 22 Dec 2026: Fool Night page showed no
  // creator/director names): series rarely carry crew job=Director;
  // the names live in TMDB created_by. Merge directors + creators
  // (deduped) into the Stremio `director` field Nuvio renders, and
  // send `writer` from Writer/Screenplay/Story crew. Joined strings
  // keep the existing field shape; nothing invented when absent.
  // aggregate_credits (TV) carries full crew with jobs[] arrays —
  // plain credits for a series often has no Director/Writer at all
  // (Fool Night live: director null even with created_by handling).
  const aggCrew = ((d.aggregate_credits || {}).crew || []).flatMap((c) =>
    (c.jobs || []).map((j) => ({ job: j.job, name: c.name, profile_path: c.profile_path })));
  const crew = [...(credits.crew || []), ...aggCrew];
  // v1.8.9 CAST PHOTOS (basant 22 Dec: Enrichment+Credits ON for a
  // month, still initials): Nuvio addon protocol
  // (nuvio.tv/docs/addon-protocol) reads cast/director/writer photos
  // from meta.app_extras {cast:[{name,character,photo}],
  // directors:[{name,photo}], writers:[{name,photo}]}. v1.8.8 sent
  // castMembers (Nuvio internal model) which its addon parser drops.
  // Photos w185 from TMDB profile_path; photo key omitted when TMDB
  // has none, never invented.
  const photo = (p) => (p ? `${TMDB_IMG}/w185${p}` : undefined);
  const people = (list) => {
    const seen = new Map();
    for (const p of list) {
      if (!p || typeof p.name !== 'string' || !p.name) continue;
      const prev = seen.get(p.name);
      if (!prev) seen.set(p.name, { name: p.name, photo: photo(p.profile_path) });
      else if (!prev.photo && p.profile_path) prev.photo = photo(p.profile_path);
    }
    return [...seen.values()].map((p) => (p.photo ? p : { name: p.name }));
  };
  const castSrc = (credits.cast || []).length ? credits.cast
    : ((d.aggregate_credits || {}).cast || []);
  const appExtras = {
    cast: castSrc.slice(0, 15).map((c) => ({
      name: c.name,
      character: c.character || ((c.roles || [])[0] || {}).character || undefined,
      ...(c.profile_path ? { photo: photo(c.profile_path) } : {}),
    })),
    directors: people([
      ...crew.filter((c) => c.job === 'Director'),
      ...(d.created_by || []),
    ]),
    writers: people(crew.filter((c) =>
      ['Writer', 'Screenplay', 'Story', 'Teleplay'].includes(c.job))),
  };
  const names = (list) => [...new Set(list.filter((n) => typeof n === 'string' && n))];
  const directors = names(crew.filter((c) => c.job === 'Director').map((c) => c.name));
  const creators = names((d.created_by || []).map((c) => c && c.name));
  const directorNames = names([...directors, ...creators]);
  const writerNames = names(crew
    .filter((c) => ['Writer', 'Screenplay', 'Story', 'Teleplay'].includes(c.job))
    .map((c) => c.name));
  const director = directorNames.length ? directorNames.join(', ') : undefined;
  const year = (d.release_date || d.first_air_date || '').slice(0, 4);
  const meta = {
    id: imdbId,
    type,
    name: d.title || d.name,
    poster: d.poster_path ? `${TMDB_IMG}/w342${d.poster_path}` : undefined,
    background: d.backdrop_path ? `${TMDB_IMG}/w780${d.backdrop_path}` : undefined,
    logo: pickLogo(d.images),
    description: d.overview || undefined,
    releaseInfo: year,
    year: year || undefined,
    genres: (d.genres || []).map((g) => g.name),
    cast: (credits.cast || []).slice(0, 10).map((c) => c.name),
    // v1.8.8 ENRICHMENT LINKAGE (basant screenshot 22 Dec: TMDB
    // Enrichment + Credits ON, key saved, cast still initials):
    // carry the TMDB id explicitly (moviedb_id + links) so Nuvio
    // enrichment can match without guessing, and send castMembers
    // with profile photos from TMDB credits so photos show even if
    // enrichment matching fails. Extra keys are ignored by clients
    // that don't know them; `cast` bare names stay for Stremio.
    moviedb_id: typeof d.id === 'number' ? d.id : undefined,
    links: [
      ...(typeof d.id === 'number' ? [{
        name: 'TMDB', category: 'tmdb',
        url: `https://www.themoviedb.org/${type === 'series' ? 'tv' : 'movie'}/${d.id}`,
      }] : []),
      { name: 'IMDb', category: 'imdb', url: `https://www.imdb.com/title/${imdbId}` },
    ],
    castMembers: (credits.cast || []).slice(0, 15).map((c) => ({
      name: c.name,
      character: c.character || undefined,
      profilePath: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : undefined,
      photo: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : undefined,
      avatar: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : undefined,
    })),
    director,
    writer: writerNames.length ? writerNames.join(', ') : undefined,
    app_extras: appExtras,
  };
  if (typeof d.runtime === 'number' && d.runtime > 0) meta.runtime = `${d.runtime} min`;
  else if (Array.isArray(d.episode_run_time) && d.episode_run_time[0]) meta.runtime = `${d.episode_run_time[0]} min`;
  return meta;
}

module.exports = { buildMetaFromTmdb, pickLogo };
