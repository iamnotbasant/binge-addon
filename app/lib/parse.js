// Binge Addon — per-source parsing, filtering, sorting, formatting.
// Design §7.3–§7.6. Written against captured real responses (see
// ../pretest/*.json): Torrentio flag-emoji language lines, HdHub
// "[host] [size] filename\nHindi" descriptions, behaviorHints.filename
// as the primary parse input for torrents.
//
// MediaFusion is NOT here: dropped from v1 (bare + configured endpoints
// both returned {"streams":[]} for all 3 probe titles — see DEPLOY.md).

'use strict';

// ---------------------------------------------------------------------------
// Language model
// ---------------------------------------------------------------------------

// Flag emoji -> language (regional-indicator pairs).
const FLAG_LANG = {
  '🇮🇳': 'hindi',
  '🇬🇧': 'english',
  '🇺🇸': 'english',
  '🇷🇺': 'russian',
  '🇰🇷': 'korean',
  '🇯🇵': 'japanese',
  '🇨🇳': 'chinese',
  '🇪🇸': 'spanish',
  '🇫🇷': 'french',
  '🇩🇪': 'german',
  '🇹🇭': 'thai',
  '🇻🇳': 'vietnamese',
};

// Word / code tokens -> language. Matched on a lowercased, dot/underscore
// normalised string with word boundaries on BOTH sides. The old patterns
// had no leading boundary, so short codes fired inside other words:
// "Movie" matched "vie" (Vietnamese!), "Animal" matched "mal"
// (Malayalam), "Hotel" matched "tel" (Telugu), "Tiger"/"Danger" matched
// "ger" (German), "within" matched "hin" (Hindi). A language word only
// counts as a standalone token — "[Tam + Hin + Mal + Kan]" still matches
// (the brackets/dots become spaces in the normalised text).
const WORD_LANG = [
  [/\bhindi\b|\bhin\b/, 'hindi'],
  [/\benglish\b|\beng\b/, 'english'],
  [/\btamil\b|\btam\b/, 'tamil'],
  [/\btelugu\b|\btel\b/, 'telugu'],
  [/\bmalayalam\b|\bmal\b/, 'malayalam'],
  [/\bkannada\b|\bkan\b/, 'kannada'],
  [/\bbengali\b|\bben\b/, 'bengali'],
  [/\bmarathi\b|\bmar\b/, 'marathi'],
  [/\bgujarati\b|\bguj\b/, 'gujarati'],
  [/\bpunjabi\b|\bpun\b/, 'punjabi'],
  [/\bkorean\b|\bkor\b/, 'korean'],
  [/\brussian\b|\brus\b/, 'russian'],
  [/\bjapanese\b|\bjpn\b/, 'japanese'],
  [/\bchinese\b|\bchi\b|\bmandarin\b/, 'chinese'],
  [/\bspanish\b|\bspa\b/, 'spanish'],
  [/\bfrench\b|\bfre\b|\bfra\b/, 'french'],
  [/\bgerman\b|\bger\b|\bdeu\b/, 'german'],
  [/\bthai\b/, 'thai'],
  [/\bvietnamese\b|\bvie\b/, 'vietnamese'],
];

// Languages whose presence alone gets a stream dropped (§7.4 step 3).
const DROP_LANGS = new Set([
  'tamil', 'telugu', 'malayalam', 'kannada', 'bengali', 'marathi',
  'gujarati', 'punjabi', 'korean', 'russian', 'japanese', 'chinese',
  'spanish', 'french', 'german', 'thai', 'vietnamese',
]);

// Display language labels. The old flag emojis (🇮🇳🇬🇧) render on clients
// without flag-emoji support as the bare regional-indicator letters
// "IN"+"GB" — the "INGB" in the reported "DD+ DD AAC INGB" line — so
// the description now spells the languages out ("Hindi + English").
// FLAG_LANG (input parsing of source titles) is untouched. Extended to
// every language WORD_LANG can detect: the locked format shows the full
// audio set ("Hindi + Tamil + Telugu"), never just Hindi/English.
const LANG_LABEL = {
  hindi: 'Hindi', english: 'English', tamil: 'Tamil', telugu: 'Telugu',
  malayalam: 'Malayalam', kannada: 'Kannada', bengali: 'Bengali',
  marathi: 'Marathi', gujarati: 'Gujarati', punjabi: 'Punjabi',
  korean: 'Korean', russian: 'Russian', japanese: 'Japanese',
  chinese: 'Chinese', spanish: 'Spanish', french: 'French',
  german: 'German', thai: 'Thai', vietnamese: 'Vietnamese',
};

// ---------------------------------------------------------------------------
// Field extraction
// ---------------------------------------------------------------------------

// Resolution: highest token wins for the DROP decision (§7.3). A title
// mentioning both 2160p and 1080p is treated as 2160p and dropped.
function parseResolution(text) {
  if (/\b2160p\b|(?<![A-Za-z])4k\b|uhd\b|\b2160\b/i.test(text)) return 2160;
  if (/\b1440p\b|\b2k\b/i.test(text)) return 1440;
  if (/\b1080i\b/i.test(text)) return 1080.1; // ranked below 1080p
  if (/\b1080p\b/i.test(text)) return 1080;
  if (/\b720p\b/i.test(text)) return 720;
  if (/\b480p\b|\bsd\b/i.test(text)) return 480;
  return null; // unknown — ranked last (§7.3 safety rule)
}

function parseSeeders(text) {
  const m = text.match(/👤\s*(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

function parseSize(text) {
  const m = text.match(/💾\s*([\d.]+)\s*(GB|MB)/i);
  if (!m) return null;
  return { value: parseFloat(m[1]), unit: m[2].toUpperCase() };
}

function sizeBytes(size) {
  if (!size) return 0;
  return size.unit === 'GB' ? size.value * 1e9 : size.value * 1e6;
}

const AUDIO_TAGS = ['Atmos', 'TrueHD', 'DTS-HD MA', 'DTS', 'DD+', 'DD', 'AAC', 'FLAC', 'Opus', 'AC3', 'EAC3'];
// HDRip/HDTV are real source labels ("1080p HDRip" is the locked Quality
// example) — they were missing, so those streams showed no source at all.
// HDTV also fills the ENCODE_RANK slot that already listed it.
// 'Remux' has NO TAG_RE entry on purpose: findTags falls back to a plain
// case-insensitive substring test for it, and "BDRemux" (no word boundary
// before "Remux") must still match — "remux" only ever means a remux.
const VISUAL_TAGS = ['HDR10+', 'HDR10', 'Dolby Vision', 'DV', 'HDR', 'BluRay', 'WEB-DL', 'WEBRip', 'HDRip', 'HDTV', 'Remux', 'BDRip'];
const ENCODE_TAGS = ['HEVC', 'x265', 'h265', 'AVC', 'x264', 'h264', '10bit', 'AV1'];

function findTags(text, tags) {
  const found = [];
  for (const tag of tags) {
    // Boundary-aware match (TAG_RE): a bare substring test falsely fires
    // inside other words — "DV" in "DVDScr", "HDR" in "HDRip", "DD" in
    // "DD+" / "DDP". Unknown tags fall back to a plain literal test.
    const re = TAG_RE[tag];
    const hit = re ? re.test(text)
      : new RegExp(tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text);
    if (hit) found.push(tag === 'Dolby Vision' ? 'DV' : tag);
  }
  let out = [...new Set(found)];
  // AC3 is Dolby Digital and EAC3 is Dolby Digital Plus — normalise to
  // the DD/DD+ names before subsumption (the "AC3" in "x264 AC3-LOKI"
  // previously vanished from the Audio line entirely).
  if (out.includes('EAC3')) out = out.map((t) => (t === 'EAC3' ? 'DD+' : t));
  if (out.includes('AC3')) out = out.map((t) => (t === 'AC3' ? 'DD' : t));
  // h264/h265 are the same codecs as x264/x265 — normalise so the
  // encode slot shows one name ("x264"), never both.
  if (out.includes('h265')) out = out.map((t) => (t === 'h265' ? 'x265' : t));
  if (out.includes('h264')) out = out.map((t) => (t === 'h264' ? 'x264' : t));
  out = [...new Set(out)];
  // Keep only the most specific variant when several overlap:
  // "DTS-HD MA" subsumes "DTS", "DD+" (incl. "DDP") subsumes "DD",
  // "HDR10+"/"HDR10" subsume plain "HDR".
  if (out.includes('DTS-HD MA')) out = out.filter((t) => t !== 'DTS');
  if (out.includes('DD+')) out = out.filter((t) => t !== 'DD');
  if (out.includes('HDR10+')) out = out.filter((t) => t !== 'HDR10' && t !== 'HDR');
  else if (out.includes('HDR10')) out = out.filter((t) => t !== 'HDR');
  return out;
}

// Per-tag matchers. Lookbehind `(?<![A-Za-z])` keeps tags glued to a
// preceding number ("DD+5.1x264" still yields x264); lookahead blocks a
// following letter so "HDRip" is not HDR and "DVDScr" is not DV, while a
// following digit is fine ("HDR10", "DDP5.1"). "DDP" is Dolby Digital
// Plus, so it maps to "DD+"; "DTS-HDMA" (no space) maps to "DTS-HD MA".
const TAG_RE = {
  Atmos: /(?<![A-Za-z])atmos(?![A-Za-z])/i,
  TrueHD: /(?<![A-Za-z])truehd(?![A-Za-z])/i,
  'DTS-HD MA': /(?<![A-Za-z])dts-hd\s*ma(?![A-Za-z])/i,
  DTS: /(?<![A-Za-z])dts(?![A-Za-z-])/i,
  'DD+': /(?<![A-Za-z])dd\+(?![A-Za-z])|(?<![A-Za-z])ddp(?![A-Za-z])/i,
  DD: /(?<![A-Za-z])dd(?![A-Za-z+])/i,
  AAC: /(?<![A-Za-z])aac(?![A-Za-z])/i,
  FLAC: /(?<![A-Za-z])flac(?![A-Za-z])/i,
  Opus: /(?<![A-Za-z])opus(?![A-Za-z])/i,
  'HDR10+': /(?<![A-Za-z])hdr10\+(?![A-Za-z])/i,
  HDR10: /(?<![A-Za-z])hdr10(?![A-Za-z0-9+])/i,
  'Dolby Vision': /(?<![A-Za-z])dolby\s+vision(?![A-Za-z])/i,
  DV: /(?<![A-Za-z])dv(?![A-Za-z])/i,
  HDR: /(?<![A-Za-z])hdr(?![A-Za-z0-9])/i,
  BluRay: /(?<![A-Za-z])bluray(?![A-Za-z])/i,
  'WEB-DL': /(?<![A-Za-z])web-dl(?![A-Za-z])/i,
  WEBRip: /(?<![A-Za-z])webrip(?![A-Za-z])/i,
  HEVC: /(?<![A-Za-z])hevc(?![A-Za-z])/i,
  x265: /(?<![A-Za-z])x265(?![A-Za-z])/i,
  AVC: /(?<![A-Za-z])avc(?![A-Za-z])/i,
  x264: /(?<![A-Za-z])x264(?![A-Za-z])/i,
  h264: /(?<![A-Za-z])h[.\- ]?264(?![A-Za-z])/i,
  h265: /(?<![A-Za-z])h[.\- ]?265(?![A-Za-z])/i,
  '10bit': /(?<![A-Za-z])10-?bit(?![A-Za-z])/i,
  AV1: /(?<![A-Za-z])av1(?![A-Za-z])/i,
  HDRip: /(?<![A-Za-z])hdrip(?![A-Za-z])/i,
  HDTV: /(?<![A-Za-z])hdtv(?![A-Za-z])/i,
  BDRip: /(?<![A-Za-z])bdrip(?![A-Za-z])/i,
  // EAC3 checked before AC3 by the lookbehind: in "EAC3" the "AC3" is
  // preceded by "E" (a letter), so the AC3 pattern cannot fire inside it.
  AC3: /(?<![A-Za-z])ac3(?![A-Za-z])/i,
  EAC3: /(?<![A-Za-z])eac3(?![A-Za-z])/i,
};

// Screener / pre-release / cam sources. The old \b...\b list missed every
// spelling where the token is glued to another word: "DVDScr" (no boundary
// before "Scr"), "HDTS" (no boundary around "TS"), "PreDVD", and the
// bare words "SCR"/"screener" were not listed at all. These alternatives
// match as substrings because they only occur in screener contexts.
const CAM_RE = /\b(cam|hdcam|ts|tc|telesync|telecine|camrip)\b|dvdscr|dvd-scr|screener|predvd|pre-dvd|hdts|hdtc|\bscr\b/i;

function isCam(text) {
  return CAM_RE.test(text);
}

// CAM kind for the last-resort fallback (v1.1.2, basant: "cam dikha do"):
// best-first rank — TeleCine (0) > TeleSync/HDTS/HDTC (1) >
// DVDScr/Screener/PreDVD (2) > CAM/HDCAM/CAMRip (3). Checked in rank
// order so a row naming two kinds takes the better one.
const CAM_KIND_RE = [
  [/telecine/i, 'TeleCine', 0],
  [/telesync/i, 'TeleSync', 1],
  [/hdts/i, 'HDTS', 1],
  [/hdtc/i, 'HDTC', 1],
  [/dvdscr|dvd-scr/i, 'DVDScr', 2],
  [/screener/i, 'Screener', 2],
  [/\bscr\b/i, 'SCR', 2],
  [/predvd|pre-dvd/i, 'PreDVD', 2],
  [/hdcam/i, 'HDCAM', 3],
  [/camrip/i, 'CAMRip', 3],
  [/\bcam\b/i, 'CAM', 3],
];

function camKind(text) {
  for (const [re, kind, rank] of CAM_KIND_RE) {
    if (re.test(text)) return { kind, rank };
  }
  return { kind: 'CAM', rank: 3 };
}

// Print version tag (v1.9.2, basant 22 Dec 2026: HdHub par
// "Doomsday V3" likha hota hai, hamare yahan bhi "Version 3"
// dikhe — latest print sabse upar). Matches V2/V3/v2/"Version 3"
// as a standalone token; the lookbehind-free guard (v must not be
// preceded by a letter/digit) keeps codecs out: x264/x265/HEVC/AV1
// never match, nor does "Dolby Vision" (no digit). Returns the
// number or null — never invented.
function parsePrintVersion(text) {
  const m = (text || '').match(/(?:^|[^A-Za-z0-9])v(?:er(?:sion)?)?[\s._-]*([1-9]\d?)(?!\d)/i);
  return m ? parseInt(m[1], 10) : null;
}

// Language set from a block of text: flag emojis first, then word tokens.
// Also recognises "Dual Audio"/"Multi" and bare "Original" qualifiers.
function parseLanguages(text) {
  const langs = new Set();
  const lower = text.toLowerCase();
  for (const [flag, lang] of Object.entries(FLAG_LANG)) {
    if (text.includes(flag)) langs.add(lang);
  }
  const norm = lower.replace(/[._\-+]+/g, ' ');
  for (const [re, lang] of WORD_LANG) {
    if (re.test(norm)) langs.add(lang);
  }
  // "Original (Eng)" qualifies as English; bare "Original" is its own tag.
  if (/\boriginal\b/.test(norm)) langs.add('original');
  if (/\bdual\b/.test(norm) || /\bdual audio\b/.test(norm)) langs.add('dual');
  if (/\bmulti\b/.test(norm)) langs.add('multi');
  return langs;
}

// Display audio languages (locked format, v1.1.1): ONE language set per
// stream, shown once, in the Audio line. The Torrentio/Comet flag-emoji
// line is the per-file audio signal and WINS over language words in the
// release filename — a "Telugu HQ HDRip" whose flag line says 🇬🇧/🇮🇳
// shows "Hindi + English", never a second contradictory set. With no
// flags (HdHub), the explicit language words in the lang lines/filename
// are the only signal. Pseudo-tags (dual/multi/original) never display.
// NOTE: p.langs (filtering/sorting) still uses the merged set above;
// this is display-only, so ranking behaviour is unchanged.
function parseAudioLanguages(rawText, cleanText) {
  const flags = new Set();
  for (const [flag, lang] of Object.entries(FLAG_LANG)) {
    if ((rawText || '').includes(flag)) flags.add(lang);
  }
  if (flags.size) return flags;
  const langs = new Set();
  const norm = (cleanText || '').toLowerCase().replace(/[._\-+]+/g, ' ');
  for (const [re, lang] of WORD_LANG) {
    if (re.test(norm)) langs.add(lang);
  }
  return langs;
}

// Channel layout ("5.1", "7.1", "2.0") from the release text. The size
// guard (?!\s*(GB|MB)) keeps "2.5GB"/"1.6GB" sizes out; the (?!\d) guard
// keeps "1.57 GB" decimals out.
const CHANNELS_RE = /([1-7]\.[01])(?!\d)(?!\s*(?:GB|MB)\b)/;
function parseChannels(text) {
  const m = (text || '').match(CHANNELS_RE);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Release group, duration, debrid-ready markers (blueprint format, v1.1.5).
// All three come ONLY from tokens actually present in the raw source
// text; a missing token means its line is omitted, never invented.
// ---------------------------------------------------------------------------

// Tokens that are NOT a release group: codecs, resolutions, sources,
// audio tags, language words, sizes, bitrates, site names/TLDs, junk. A
// trailing token matching any of these is rejected, never shown.
const GROUP_DENY = new Set([
  'hevc', 'x265', 'x264', 'h264', 'h265', 'avc', '10bit', '10-bit',
  '480p', '720p', '1080p', '2160p', '480', '720', '1080', '2160', '4k', 'uhd', '2k',
  'bluray', 'web-dl', 'webdl', 'webrip', 'hdrip', 'hdtv', 'remux', 'bdrip', 'brrip',
  'dvdrip', 'dvdscr', 'dvd-scr', 'screener', 'scr', 'predvd', 'pre-dvd',
  'cam', 'hdcam', 'camrip', 'ts', 'tc', 'hdts', 'hdtc', 'telesync', 'telecine',
  'aac', 'ac3', 'eac3', 'dd', 'ddp', 'dd+', 'dts', 'atmos', 'truehd', 'flac', 'opus',
  'esub', 'esubs', 'sub', 'subs', 'hq', 'true', 'org', 'hc', 'line', 'multi', 'dual',
  'hindi', 'english', 'tamil', 'telugu', 'malayalam', 'kannada', 'bengali',
  'marathi', 'gujarati', 'punjabi', 'korean', 'russian', 'japanese', 'chinese',
  'spanish', 'french', 'german', 'thai', 'vietnamese',
  'ext', 'nogrp', 'nogroup', 'proper', 'repack', 'imax', 'remastered', 'ds4k',
  'com', 'net', 'org', 'io', 'in', 'co', 'cc', 'to', 'me', 'xyz', 'info',
  'site', 'online', 'live', 'top', 'click', 'vip', 'fun', 'app', 'world', 'one',
]);

// Site names (and their variants) can never be a release group:
// "…x264-HDHub4u.Ms" has no group; "…-4kHdHub" is the same site.
const GROUP_SITE_RE = /hdhub|tamilmv|movierulz|filmyzilla|filmywap|9xmovies|vegamovies|moviesflix|worldfree4u|skymovieshd|tamilrockers|moviesda|katmoviehd|7starhd|8xmovies|1tamilmv|5movierulz|bolly4u/i;

function cleanGroupToken(tok) {
  if (!tok) return null;
  const t = tok.trim();
  if (t.length < 2 || t.length > 20) return null;
  const low = t.toLowerCase();
  if (GROUP_DENY.has(low)) return null;
  if (/^\d+(\.\d+)?\s*(gb|mb)$/i.test(t)) return null; // size
  if (/^\d+\s*kbps$/i.test(t)) return null; // bitrate
  if (/^\d+$/.test(t)) return null; // bare number
  if (GROUP_SITE_RE.test(t)) return null; // site name / variant
  return t;
}

// Trailing release group of a release filename ("…-Preacher",
// "…x264 SAMPA", "…x264-[YTS.AM]" -> "YTS", "…(WiKi-LUMiX)" -> "WiKi").
// rawText is the raw filename (or the title's first line when there is no
// filename); cleanText is its cleaned form (dots are spaces, site
// prefixes stripped). The bracketed form is checked on the raw text
// because cleanTitle strips trailing "[…]" tags.
function parseReleaseGroup(rawText, cleanText) {
  const raw = (rawText || '').replace(/\.(mkv|mp4|avi|webm|mpd|m3u8)$/i, '').trim();
  let m = raw.match(/\[([A-Za-z0-9]+)(?:[.\s][^\]]*)?\]\s*$/);
  if (m) { const g = cleanGroupToken(m[1]); if (g) return g; }
  const clean = (cleanText || '').trim();
  if (!clean) return null;
  // Trailing parenthesised group: "(WiKi-LUMiX)" -> "WiKi" (first token).
  m = clean.match(/\(\s*([A-Za-z0-9]+)(?:[-.\s][^)]*)?\)\s*$/);
  if (m) { const g = cleanGroupToken(m[1]); if (g) return g; }
  // Cut a truncated "(…" tail (HdHub descriptions cut mid-token, e.g.
  // "…x265 (DarQ HONE-L"): if the last '(' has no matching ')' after
  // it, drop from that '(' on — a fragment is never a group. Then drop
  // a trailing close bracket and take the last dash/space token.
  let cut = clean;
  const lastOpen = cut.lastIndexOf('(');
  const lastClose = cut.lastIndexOf(')');
  if (lastOpen > lastClose) cut = cut.slice(0, lastOpen).trim();
  cut = cut.replace(/[)\]]\s*$/, '').trim();
  // Greedy prefix forces the LAST dash/space separator, so
  // "AC3-LOKI-M2Tv" yields "M2Tv" (not "AC3-LOKI-M2Tv") and
  // "5.1-Preacher" yields "Preacher" (not "5.1-Preacher").
  m = cut.match(/.*[-–\s]([A-Za-z0-9][A-Za-z0-9._-]{1,19})\s*$/);
  if (!m) return null;
  return cleanGroupToken(m[1].split('.')[0]);
}

// Per-file duration, only when the raw source text actually carries one
// ("41m:22s", "41m 22s", "1h 23m"). Comet titles carry it; Torrentio
// titles do not (verified live 19 Nov: 0 duration tokens in 190
// Torrentio rows for Reacher S4E2). Never derived from size/bitrate.
function parseDuration(text) {
  const m = (text || '').match(/\b(\d{1,3})m(?::|\s+)(\d{1,2})s\b|\b(\d{1,2})h\s+(\d{1,2})m\b/);
  if (!m) return null;
  if (m[1] !== undefined) return `${m[1]}m:${String(m[2]).padStart(2, '0')}s`;
  return `${m[3]}h ${m[4]}m`;
}

// Debrid-ready marker, only when the raw source text carries it
// ("Ready (TB)" / "Ready (RD)" — Comet/MediaFusion titles; Torrentio
// never carries it). Known service names normalise to their 2-letter
// code; an unknown code longer than 4 chars is dropped, never shown.
const READY_CODE = {
  torbox: 'TB', 'real-debrid': 'RD', realdebrid: 'RD', alldebrid: 'AD',
  'all-debrid': 'AD', premiumize: 'PM', 'debrid-link': 'DL', debridlink: 'DL',
  easydebrid: 'ED', pikpak: 'PK', offcloud: 'OC',
};
function parseReady(text) {
  const m = (text || '').match(/\bReady\s*\(\s*([A-Za-z][A-Za-z-]{0,11})\s*\)/i);
  if (!m) return null;
  const raw = m[1].toLowerCase();
  if (READY_CODE[raw]) return READY_CODE[raw];
  const code = m[1].toUpperCase();
  return code.length <= 4 ? code : null;
}

// Debrid-provider label, only when the raw source text carries it
// ("DebridAccount|torbox" — Comet titles; Torrentio/HdHub never carry
// it). The full token is shown as-is; anything else ("dmm_hashlist")
// is Comet/MediaFusion-internal junk and stays out.
function parseDebridProvider(text) {
  const m = (text || '').match(/DebridAccount\|[A-Za-z0-9_.-]+/i);
  return m ? m[0] : null;
}

// Duration in seconds, from the "41m:22s" / "1h 23m" text parseDuration
// returns (null when there is no duration). Used for the bitrate line —
// bitrate is size/duration, never guessed from a missing duration.
function durationSeconds(dur) {
  if (!dur) return null;
  let m = dur.match(/^(\d+)m:(\d+)s$/);
  if (m) return (+m[1]) * 60 + (+m[2]);
  m = dur.match(/^(\d+)h (\d+)m$/);
  if (m) return (+m[1]) * 3600 + (+m[2]) * 60;
  return null;
}

// (v1.2.1: the v1.1.5/v1.1.8 display tables LANG_FLAG, LANG_CODE and
// PROVIDER_LABEL were removed with the blueprint format — the reverted
// v1.1.3 format shows language WORDS, no flags, no codes, no provider
// line. FLAG_LANG above is input parsing of source titles and stays.)

// Hindi first, English second, the rest alphabetical — deterministic, so
// the same stream always renders the same Audio line.
function orderLangs(langs) {
  const real = [...langs].filter((l) => LANG_LABEL[l]);
  const rank = (l) => (l === 'hindi' ? 0 : l === 'english' ? 1 : 2);
  return real.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// Per-source parsing
// ---------------------------------------------------------------------------

// Torrentio / Comet: title is multi-line; the LAST line holds flag emojis
// (e.g. "🇬🇧 / 🇷🇺" or "🇮🇳"). behaviorHints.filename is the primary parse
// input for resolution/codec/tags (§7.3).
function parseTorrentioLike(stream) {
  const filename = (stream.behaviorHints && stream.behaviorHints.filename) || '';
  const title = stream.title || stream.name || '';
  const parseText = [filename, title].filter(Boolean).join('\n');
  // Release title for display: filename (clean) beats the raw title —
  // UNLESS the filename is only a site domain ("www.HDSector.com.mkv":
  // a real raw case), which carries no release info; then the title's
  // first line ("Dangal 2016 Hindi 720p HDRip…") is the real name.
  const fromFile = cleanTitle(filename);
  const fromTitle = cleanTitle(firstLine(title));
  const displayTitle = isBareDomainTitle(fromFile) ? (fromTitle || fromFile) : (fromFile || fromTitle);
  // Word-fallback language detection runs on the site-stripped text, so
  // a "www.1TamilMV.io" prefix can never donate a Tamil audio tag.
  const cleanText = [fromFile, fromTitle].filter(Boolean).join('\n');
  return {
    langs: parseLanguages(parseText),
    audioLangs: parseAudioLanguages(parseText, cleanText),
    channels: parseChannels(parseText),
    resolution: parseResolution(parseText),
    seeders: parseSeeders(title),
    size: parseSize(title),
    audio: findTags(parseText, AUDIO_TAGS),
    visual: findTags(parseText, VISUAL_TAGS),
    encode: findTags(parseText, ENCODE_TAGS),
    group: parseReleaseGroup(filename || firstLine(title),
      isBareDomainTitle(fromFile) ? (fromTitle || fromFile) : (fromFile || fromTitle)),
    duration: parseDuration(parseText),
    ready: parseReady(parseText),
    debrid: parseDebridProvider(parseText),
    displayTitle,
    rawText: parseText,
  };
}

// HdHub: description is "[Host] [💾 size] filename.ext\nHindi\npixeldrain | HdHub"
// (or a second line like "Hindi DDP 2.0 + English DDP 5.1"). name holds the
// resolution label ("HdHub 1080p", "4KHDHub 4K").
function parseHdHub(stream) {
  const desc = stream.description || '';
  const name = stream.name || '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);
  let fileLine = lines[0] || '';
  // Leading bracketed groups are host/size labels, not the filename:
  // "[PixelDrain] [💾 2GB] Dangal.2016...mkv". The old filename regex
  // started matching after the 💾 (not in its char class), leaving a
  // junk "2GB] Dangal..." display title. Strip host/size groups first.
  // "[10Gbps Download Only]" is the same kind of host label — without it,
  // TRUNCATED descriptions (no .mkv at the end, so the filename regex
  // below cannot match) kept the whole label in the display title:
  // "[10Gbps Download Only] [💾 34.07 GB] Interstellar (2014)".
  for (;;) {
    const m = fileLine.match(/^\s*\[([^\]]*)\]\s*/);
    if (!m) break;
    const inner = m[1];
    if (/💾/.test(inner) || /^\s*[\d.]+\s*(GB|MB)\s*$/i.test(inner)
      || /pixeldrain|gdrive|mega|filepress|drive|download|upload|gbps|mbps|streaming/i.test(inner)) {
      fileLine = fileLine.slice(m[0].length);
    } else break;
  }
  // Filename is the last bracketed token run in the first line.
  const fileMatch = fileLine.match(/([A-Za-z0-9._\-()[\] ]+\.(mkv|mp4|avi|webm))\s*$/i)
    || fileLine.match(/(\S+\.(mkv|mp4|avi|webm))/i);
  const filename = fileMatch ? fileMatch[1] : fileLine;
  const langLines = lines.slice(1).join(' ');
  const parseText = [filename, langLines, name].filter(Boolean).join('\n');
  const cleanText = [cleanTitle(filename), langLines, name].filter(Boolean).join('\n');
  return {
    langs: parseLanguages(parseText),
    audioLangs: parseAudioLanguages(parseText, cleanText),
    channels: parseChannels(parseText),
    // Resolution from the FILENAME first: HdHub's `name` is only a quality-bucket
    // label ('HdHub 2160p') and lies — Dhindora's 1080p/720p files all sit under
    // a '2160p' name. Name is only a fallback when the filename has no token.
    resolution: parseResolution([filename, langLines].filter(Boolean).join('\n')) ?? parseResolution(name),
    seeders: null, // HTTP direct links carry no seeders
    size: parseSize(desc) || (stream.behaviorHints && stream.behaviorHints.videoSize
      ? { value: stream.behaviorHints.videoSize / 1e9, unit: 'GB' } : null),
    audio: findTags(parseText, AUDIO_TAGS),
    visual: findTags(parseText, VISUAL_TAGS),
    encode: findTags(parseText, ENCODE_TAGS),
    group: parseReleaseGroup(filename, cleanTitle(filename)),
    duration: parseDuration(parseText),
    ready: parseReady(parseText),
    debrid: parseDebridProvider(parseText),
    displayTitle: cleanTitle(filename),
    rawText: parseText,
  };
}

// PenguPlay (v1.6.7, basant's personal account URL in PENGUPLAY_URL
// env — never in the repo): direct HTTP links, description is emoji
// lines — "🍿 Dangal (2016)" / "🎞️ 1080p • HLS • BluRay • x264 •
// ~3.0 Mbps" / "🛰️ Source: 2Peckle" / "💾 3.41 GB" / "🎧 Audio:
// Hindi" (audio line only when known). The 🎞️ spec line is the
// truth for the rendition actually served (a proxied 1080p HLS of a
// 4K file still says 1080p); behaviorHints.filename names the SOURCE
// file ("...4K TRUE WEB-DL - [Tel + Tam + Hin + ...] - 21GB.mkv|^|
// <padding>") and would lie about resolution/size/languages, so it
// is used ONLY for CAM detection (PreDVD/HDTS tokens) and as a
// display-title year fallback. Languages come from the 🎧/spec/
// title lines; no audio line = unknown (kept, ranked last), never
// invented. First row is a donate placeholder with no url — the
// pipeline drops it as unplayable.
function parsePenguPlay(stream) {
  const desc = stream.description || '';
  const name = stream.name || '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);
  const titleLine = lines.find((l) => /🍿|📡/.test(l)) || lines[0] || '';
  const specLine = lines.find((l) => l.includes('🎞')) || '';
  const audioLine = lines.find((l) => l.includes('🎧')) || '';
  const filenameHint = (stream.behaviorHints && stream.behaviorHints.filename) || '';
  const filenamePart = filenameHint.split('|^|')[0].trim();

  const descTitle = titleLine
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\bS\d{1,2}-S\d{1,2}\b/gi, ' ')
    .replace(/[•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const descHasYearOrEp = /\b(19|20)\d\d\b/.test(descTitle) || /\bS\d{1,2}E\d{1,2}\b/i.test(descTitle);
  const displayTitle = (descHasYearOrEp || !filenamePart)
    ? descTitle
    : (cleanTitle(filenamePart) || descTitle);

  const langText = [audioLine, specLine, titleLine].filter(Boolean).join('\n');
  return {
    langs: parseLanguages(langText),
    audioLangs: parseAudioLanguages(langText, langText),
    channels: null, // spec line "~3.0 Mbps" would false-match as 3.0 channels
    resolution: parseResolution(specLine) ?? parseResolution(name),
    seeders: null, // direct HTTP links carry no seeders
    size: parseSize(desc) || (stream.behaviorHints && stream.behaviorHints.videoSize
      ? { value: stream.behaviorHints.videoSize / 1e9, unit: 'GB' } : null),
    audio: findTags(specLine, AUDIO_TAGS),
    visual: findTags(specLine, VISUAL_TAGS),
    encode: findTags(specLine, ENCODE_TAGS),
    group: null,
    duration: null,
    ready: null,
    debrid: null,
    displayTitle,
    rawText: [filenamePart, desc].filter(Boolean).join('\n'),
  };
}

// Meteor (v1.7.4): torrent source, description is emoji lines —
// "📄 <filename>" (📁 for pack files) / "📺 1080p | remux | h264" /
// "🔊 truehd atmos 7.1" / "🌐 🇮🇳" (AUDIO flags) / "💬 🇬🇧" (SUBTITLE
// flags — must never count as audio) / "💾 475 MiB / 5.19 GiB   👥 18
// seeders" (file size / pack total). behaviorHints carries filename,
// videoSize (bytes) and seeders. Languages come from the filename +
// 🌐 line only; no signal = unknown (kept, ranked last).
function parseMeteor(stream) {
  const desc = stream.description || '';
  const name = stream.name || '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);
  const fileLine = (lines.find((l) => /📄|📁/.test(l)) || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const filename = (stream.behaviorHints && stream.behaviorHints.filename) || fileLine;
  const specLine = lines.find((l) => l.includes('📺')) || '';
  const audioCodecLine = lines.find((l) => l.includes('🔊')) || '';
  const audioFlagLine = lines.find((l) => l.includes('🌐')) || '';
  // Spec line spells tiers glued ("webdl", "bluray", "remux") — expand
  // so the shared tag matchers see the canonical tokens.
  const specNorm = specLine.replace(/webdl/i, 'WEB-DL').replace(/webrip/i, 'WEBRip')
    .replace(/bluray/i, 'BluRay').replace(/bdrip/i, 'BDRip');
  const langText = [filename, audioFlagLine].filter(Boolean).join('\n');
  const tagText = [filename, specNorm, audioCodecLine].filter(Boolean).join('\n');
  const sizeMatch = desc.match(/💾\s*([\d.]+)\s*(GiB|MiB|GB|MB)/i);
  const seedMatch = desc.match(/👥\s*(\d+)/);
  const hintSeeders = stream.behaviorHints && typeof stream.behaviorHints.seeders === 'number'
    ? stream.behaviorHints.seeders : null;
  return {
    langs: parseLanguages(langText),
    audioLangs: parseAudioLanguages(langText, cleanTitle(filename)),
    channels: parseChannels([filename, audioCodecLine].filter(Boolean).join('\n')),
    resolution: parseResolution(specLine) ?? parseResolution(filename) ?? parseResolution(name),
    seeders: hintSeeders !== null ? hintSeeders : (seedMatch ? parseInt(seedMatch[1], 10) : null),
    size: sizeMatch
      ? { value: parseFloat(sizeMatch[1]), unit: /^g/i.test(sizeMatch[2]) ? 'GB' : 'MB' }
      : (stream.behaviorHints && stream.behaviorHints.videoSize
        ? { value: stream.behaviorHints.videoSize / 1e9, unit: 'GB' } : null),
    audio: findTags(tagText, AUDIO_TAGS),
    visual: findTags(tagText, VISUAL_TAGS),
    encode: findTags(tagText, ENCODE_TAGS),
    group: parseReleaseGroup(filename, cleanTitle(filename)),
    duration: parseDuration(filename),
    ready: null,
    debrid: null,
    displayTitle: cleanTitle(filename),
    rawText: [filename, specLine].filter(Boolean).join('\n'),
  };
}

// StremThru Torz (v1.7.8, Reddit research 17 Dec 2026: best free
// scraper, faster/less downtime than Torrentio): P2P store config
// ({"stores":[{"c":"p2p","t":""}]} base64 in the path — no debrid
// key, verified live: Dangal 41 rows/1.7 s, Ramayana 14/1.0 s,
// Dhindora S02E05 2/0.9 s). Description is emoji lines —
// "💿 BluRay REMUX 🎞️ H264" / "🎧 5.1, stereo" / "📦 45 GB 〰️
// 5.0 MB/s 👤 2" (pack size; "💾 1.0 GB 📦 9.0 GB" on pack files =
// file/pack) / "🎙️ 🇷🇺 🇮🇳 🇬🇧" (AUDIO flags) / "💬 🇬🇧" (SUBTITLE
// flags — never audio) / "⚙️ group" / "📄 filename". Name is
// "[P2P]\nTorz\n1080p" (its own resolution label, trusted first).
// Languages from filename + 🎙️ line only.
function parseTorz(stream) {
  const desc = stream.description || '';
  const name = stream.name || '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);
  const fileLine = (lines.find((l) => l.includes('📄')) || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const filename = (stream.behaviorHints && stream.behaviorHints.filename) || fileLine;
  const tierLine = lines.find((l) => l.includes('💿')) || '';
  const audioLine = lines.find((l) => l.includes('🎧')) || '';
  const audioFlagLine = lines.find((l) => l.includes('🎙')) || '';
  const langText = [filename, audioFlagLine].filter(Boolean).join('\n');
  const tagText = [filename, tierLine, audioLine].filter(Boolean).join('\n');
  const fileSizeMatch = desc.match(/💾\s*([\d.]+)\s*(GB|MB)/i);
  const packSizeMatch = desc.match(/📦\s*([\d.]+)\s*(GB|MB)/i);
  const sizeMatch = fileSizeMatch || packSizeMatch;
  return {
    langs: parseLanguages(langText),
    audioLangs: parseAudioLanguages(langText, cleanTitle(filename)),
    channels: parseChannels([filename, audioLine].filter(Boolean).join('\n')),
    resolution: parseResolution(name) ?? parseResolution(filename),
    seeders: parseSeeders(desc),
    size: sizeMatch
      ? { value: parseFloat(sizeMatch[1]), unit: sizeMatch[2].toUpperCase() }
      : (stream.behaviorHints && stream.behaviorHints.videoSize
        ? { value: stream.behaviorHints.videoSize / 1e9, unit: 'GB' } : null),
    audio: findTags(tagText, AUDIO_TAGS),
    visual: findTags(tagText, VISUAL_TAGS),
    encode: findTags(tagText, ENCODE_TAGS),
    group: parseReleaseGroup(filename, cleanTitle(filename)),
    duration: parseDuration(filename),
    ready: null,
    debrid: null,
    displayTitle: cleanTitle(filename),
    // tierLine carries CAM/TeleCine tokens the filename may lack
    // ("💿 CAM" over a clean-looking filename) — isCam reads rawText.
    rawText: [filename, tierLine].filter(Boolean).join('\n'),
  };
}

// PencariMovie (v1.7.9, Reddit r/nuvioaddons "Telegram Movie
// Finder" 17 Dec 2026; basant approved read-only data check 18 Dec):
// Telegram-hosted files as direct HTTP links from the shared
// instance stream1.pencarimovie.com. Live probe 18 Dec: Dangal 101
// rows/53 Hindi-signal, Ramayana 27/8, Jailer 2 11/2, Dhindora
// S02E05 none; warm 1.1-1.5 s (cold first-hit up to ~6.5 s — the
// 3.5 s per-source timeout + early-return cover that). Name is
// "PencariMovie 1080p" (own res label) or "PencariMovie Direct"
// (no label — filename decides). Description: filename line, then
// "💾 3.3 GB • ⚡ Telegram • BluRay • HEVC • DDP", optional "💬
// 🇬🇧 English / 🇮🇳 Hindi" SUBTITLE line — never audio. Languages
// from the filename only; no signal = unknown (kept, ranked last).
// First row is a no-url "help us index" placeholder — dropped as
// unplayable by the pipeline.
function parsePencari(stream) {
  const desc = stream.description || '';
  const name = stream.name || '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);
  const filename = (stream.behaviorHints && stream.behaviorHints.filename) || lines[0] || '';
  const specLine = lines.find((l) => l.includes('💾')) || '';
  const sizeMatch = desc.match(/💾\s*([\d.]+)\s*(GB|MB)/i);
  const tagText = [filename, specLine].filter(Boolean).join('\n');
  return {
    langs: parseLanguages(filename),
    audioLangs: parseAudioLanguages(filename, cleanTitle(filename)),
    channels: parseChannels(filename),
    resolution: parseResolution(name) ?? parseResolution(filename),
    seeders: null, // direct HTTP links carry no seeders
    size: sizeMatch
      ? { value: parseFloat(sizeMatch[1]), unit: sizeMatch[2].toUpperCase() }
      : (stream.behaviorHints && stream.behaviorHints.videoSize
        ? { value: stream.behaviorHints.videoSize / 1e9, unit: 'GB' } : null),
    audio: findTags(tagText, AUDIO_TAGS),
    visual: findTags(tagText, VISUAL_TAGS),
    encode: findTags(tagText, ENCODE_TAGS),
    group: parseReleaseGroup(filename, cleanTitle(filename)),
    duration: parseDuration(filename),
    ready: null,
    debrid: null,
    displayTitle: cleanTitle(filename),
    rawText: filename,
  };
}

const PARSERS = {
  torrentio: parseTorrentioLike,
  torz: parseTorz,
  comet: parseTorrentioLike, // same line-anchored shape (§7.3)
  // TorrentsDB (v1.7.4) is a Torrentio fork — identical title shape
  // ("name\n👤 N 💾 X GB ⚙️ provider" + behaviorHints.filename).
  torrentsdb: parseTorrentioLike,
  meteor: parseMeteor,
  hdhub: parseHdHub,
  penguplay: parsePenguPlay,
  pencari: parsePencari,
};

function firstLine(text) {
  return (text || '').split('\n')[0].trim();
}

// True when a cleaned title is just a site domain ("www HDSector com")
// with no release info at all — no year, resolution, or codec token.
// A real title always carries at least one of those.
function isBareDomainTitle(t) {
  if (!t) return true;
  if (/\b(19|20)\d\d\b|\b(480|720|1080|2160)p?\b|\b(x264|x265|hevc|avc|web-dl|bluray|hdrip|aac|dd\+?|dts)\b/i.test(t)) return false;
  return /^\s*www\s+\S+(\s+\S+)?\s*$/i.test(t)
    || new RegExp(`^\\s*\\S+\\s+(?:${SITE_TLDS.join('|')})\\s*$`, 'i').test(t);
}

// Site/spam tokens stripped from display titles. TLDs and known piracy-
// site names only — never a bare digit test, so "[1080p]", "[720p]" and
// language brackets like "[Tam + Hin + Mal + Kan]" survive.
const SITE_TLDS = ['com', 'net', 'org', 'io', 'in', 'co', 'cc', 'to', 'me',
  'xyz', 'info', 'site', 'online', 'live', 'top', 'click', 'vip', 'fun',
  'app', 'world', 'one'];
const SITE_WORDS = ['movierulz', 'tamilmv', 'tamilvaathi', 'bolly4u',
  'hdhub4u', 'filmyzilla', 'filmywap', '9xmovies', 'vegamovies',
  'moviesflix', 'worldfree4u', 'skymovieshd', 'tamilrockers', 'moviesda',
  'katmoviehd', '7starhd', '8xmovies', '1tamilmv', '5movierulz'];
const SITE_ALT = [...SITE_WORDS, ...SITE_TLDS].join('|');

// Strip release-site spam from an already space-normalised title:
// leading "www <site> <word> - " prefixes, bare "<site> - " prefixes,
// bracketed "[<site> ...]" tags anywhere, trailing "-<site> ..." groups
// and trailing "- www <site> ..." promos. Badge tokens (1080p, HDR,
// HEVC/x265, WEB-DL, DD+5.1, sizes) are never in these patterns.
function stripSitePrefix(t) {
  let out = t;
  // Leading junk size fragment (HdHub fallback): "12.91 GB] Ranabaali…".
  out = out.replace(/^\s*\d+(\.\d+)?\s*(GB|MB)\]?\s*/i, '');
  for (let i = 0; i < 3; i++) {
    const before = out;
    // "www 5MovieRulz company - ", "www 1TamilMV io - ", "www 1TamilMV solar - "
    out = out.replace(/^\s*www\s+(?:\S+\s+){1,2}[-–:|]\s*/i, '');
    // Bare site prefix: "5MovieRulz - ", "5MovieRulz company - ",
    // "1TamilMV io - " (digit-carrying token or known site word, then an
    // optional second word, then a dash). A leading "<word> <word> - "
    // before the movie name is a site prefix in release titles — the
    // movie name itself is always followed by its year, not a dash.
    out = out.replace(new RegExp(
      `^\\s*(?:[A-Za-z0-9]*\\d[A-Za-z0-9]*|${SITE_WORDS.join('|')})(?:\\s+\\S+)?\\s*[-–:|]\\s*`, 'i'), '');
    // Leading bracketed site tag: "[Bolly4u org] Ranabaali…".
    out = out.replace(new RegExp(`^\\s*\\[[^\\]]*\\b(?:${SITE_ALT})\\b[^\\]]*\\]\\s*[-–:]?\\s*`, 'i'), '');
    if (out === before) break;
  }
  // Bracketed site tag anywhere mid-title: "Ranabaali 2026 [Bolly4u org] WEB-DL…".
  out = out.replace(new RegExp(`\\[[^\\]]*\\b(?:${SITE_ALT})\\b[^\\]]*\\]`, 'gi'), '');
  // Trailing release-group site suffix: "…x265-HDHub4u Ms", "…x264 HDHub4u".
  out = out.replace(new RegExp(`\\s*[-–]\\s*(?:${SITE_WORDS.join('|')})\\b.*$`, 'i'), '');
  out = out.replace(new RegExp(`\\s+(?:${SITE_WORDS.join('|')})\\b.*$`, 'i'), '');
  // Trailing site promo: "…ESubs - www TamilVaathi online".
  out = out.replace(/\s*[-–]\s*www\s.*$/i, '');
  return out.replace(/\s+/g, ' ').trim();
}

// "Dangal.2016.1080p.BluRay.x264-[YTS.AM].mp4" -> "Dangal 2016 1080p BluRay x264"
function cleanTitle(text) {
  if (!text) return '';
  let t = text.replace(/\.(mkv|mp4|avi|webm|mpd|m3u8)$/i, '');
  // Dots are word separators ("Dangal.2016.1080p") EXCEPT a decimal dot
  // between two digits with a short fraction ("DD+5.1", "1.5GB",
  // "3.19GB"). The old /[._]+/g -> ' ' turned every decimal into
  // "DD+5 1" / "1 5GB". A 3+-digit run after the dot is a year/res
  // separator ("2016.1080p" -> "2016 1080p"), not a decimal.
  t = t.replace(/\./g, (m, off, str) => {
    const prev = str[off - 1];
    const next = str[off + 1];
    if (/\d/.test(prev || '') && /\d/.test(next || '')) {
      let run = 0;
      for (let j = off + 1; j < str.length && /\d/.test(str[j]); j++) run++;
      if (run <= 2) return '.';
    }
    return ' ';
  });
  t = t.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  t = stripSitePrefix(t);
  // Strip trailing bracketed release-group tags like "[YTS AM]" and
  // trailing "{imdb-tt...}" metadata, plus a leftover trailing dash.
  t = t.replace(/\s*\[[^\]]*\]\s*$/g, '').trim();
  t = t.replace(/\s*\{[^}]*\}\s*$/g, '').trim();
  t = t.replace(/[-–—]+\s*$/, '').trim();
  return t;
}

// Locked display name (v1.1.1, basant-approved): title + year ONLY —
// "Jailer 2 (2026)" — plus the SxxExx tag for series ("Mirzapur S01E01").
// Everything after the year (resolution, source, codec, size, release
// group, junk) is cut: those signals live in the labeled lines. A repeated year ("Interstellar 2014 2014") collapses — the title
// is cut at the FIRST year. No year and no series tag: cut at the first
// tech token instead. Returns '' when nothing usable remains; the caller
// falls back to the full cleaned title.
function extractDisplayName(cleaned) {
  const base = extractBaseTitle(cleaned);
  if (!base) return '';
  const series = (cleaned || '').match(/\bS(\d{1,2})E(\d{1,2})\b/i);
  if (series) return `${base} S${String(series[1]).padStart(2, '0')}E${String(series[2]).padStart(2, '0')}`;
  return base;
}

// Title + year only, WITHOUT the SxxExx tag ("Reacher (2022)").
// extractDisplayName adds the tag back for series; the helper stays
// exported for tests.
function extractBaseTitle(cleaned) {
  const t = (cleaned || '').trim();
  if (!t) return '';
  const year = t.match(/\b(19|20)\d\d\b/);
  const series = t.match(/\bS(\d{1,2})E(\d{1,2})\b/i);
  let cut = t.length;
  if (year) cut = Math.min(cut, year.index);
  if (series) cut = Math.min(cut, series.index);
  if (!year && !series) {
    const tech = t.match(/\b(480|720|1080|2160)p?\b|\b(bluray|web-dl|webrip|hdrip|hdtv|hevc|x264|x265|avc|aac|dd\+?|dts|atmos|truehd|ac3|eac3)\b/i);
    if (tech) cut = Math.min(cut, tech.index);
  }
  let title = t.slice(0, cut);
  // "Jailer-2" -> "Jailer 2" (hyphen between word and digit is a
  // separator in release names); "Spider-Man" keeps its hyphen.
  title = title.replace(/([A-Za-z])-(\d)/g, '$1 $2').replace(/(\d)-([A-Za-z])/g, '$1 $2');
  title = title.replace(/[\s\-–—:([{]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  return year ? `${title} (${year[0]})` : title;
}

// ---------------------------------------------------------------------------
// Filtering (§7.4)
// ---------------------------------------------------------------------------

// Returns 'keep' | 'drop' | 'unknown'.
function languageVerdict(langs) {
  if (langs.has('hindi')) return 'keep';
  if (langs.has('english')) {
    // Design's strict reading drops English + drop-language mixes; in
    // practice the file still has English audio, so keep it at English
    // rank. Only a set with NO Hindi/English at all is dropped.
    return 'keep';
  }
  const real = [...langs].filter((l) => !['dual', 'multi', 'original'].includes(l));
  if (real.length === 0) {
    if (langs.has('dual') || langs.has('multi') || langs.has('original')) return 'keep';
    return 'unknown'; // L empty -> D1 include-last
  }
  if (real.every((l) => DROP_LANGS.has(l))) return 'drop';
  return 'unknown';
}

// Language rank (§7.5 step 1).
function languageRank(langs) {
  if (langs.has('hindi')) return 0;
  // v1.9.2: bare "Multi"/"Dual" with no real language named ranks
  // near Hindi — HdHub Indian prints label the file just "Multi"
  // (Doomsday V3-HDTC Multi CLEAN) while the same files list
  // Hindi+English elsewhere; rank 3 buried them below the cap.
  // v2.0.9 (Beast Games S3E4, 27 Dec 2026): rank 0.5, NOT 0 —
  // "Multi DDP2.0" clean WEB-DL rows (no Hindi named, display
  // showed only "DD+ 2.0") sat ABOVE the explicit Hindi+English
  // 1.18 GB row that actually played, violating Hindi-absolute.
  // Explicit Hindi always wins; bare Multi still beats English.
  const real = [...langs].filter((l) => !['dual', 'multi', 'original'].includes(l));
  if ((langs.has('dual') || langs.has('multi')) && real.length === 0) return 0.5;
  if (langs.has('english') && ![...langs].some((l) => DROP_LANGS.has(l))) return 1;
  if (langs.has('english')) return 1; // English present in a mix
  if (langs.has('original') && ![...langs].some((l) => DROP_LANGS.has(l))) return 2;
  if (langs.has('dual') || langs.has('multi')) return 3;
  if (langs.has('original')) return 2;
  return 4; // Unknown
}

const RES_RANK = { 1080: 0, 1080.1: 1, 720: 2, 480: 3 };
function resolutionRank(res) {
  if (res === null || res === undefined) return 4; // unknown last
  return RES_RANK[res] !== undefined ? RES_RANK[res] : 4;
}

// (v1.2.3: the old ENCODE_RANK pure-quality order — BluRay > WEB-DL >
// WEBRip > HDTV, biggest size first — is gone from compareParsed. The
// size-aware rank above replaces it: an oversized Remux must fall below
// an efficient encode. v1.2.4: inside a size class the tier orders
// first (Remux > BluRay > WEB-DL > BDRip > WEBRip > HDRip > HDTV),
// and smaller size wins only inside the same tier.)

// Expired signed (presigned) direct links (v1.6.3): HdHub serves R2
// presigned URLs (X-Amz-Date + X-Amz-Expires, 8 h validity) that are
// often already past expiry by the time basant opens the episode the
// next morning — R2 answers 403 ExpiredRequest, so the stream is dead
// on arrival. A link whose expiry is in the past (or within the 5-min
// margin — it would die mid-tap) is dropped, never shown. Fail-open:
// a URL without both params, or an unparsable date, is kept — only a
// provably-dead link is removed.
const EXPIRED_LINK_MARGIN_MS = 5 * 60 * 1000;
function isExpiredSignedUrl(url, nowMs) {
  if (!url || typeof url !== 'string') return false;
  let dateStr = null; let expStr = null;
  try {
    const u = new URL(url);
    dateStr = u.searchParams.get('X-Amz-Date');
    expStr = u.searchParams.get('X-Amz-Expires');
  } catch (e) { return false; }
  if (!dateStr || !expStr) return false;
  const m = dateStr.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return false;
  const expiresSec = parseInt(expStr, 10);
  if (!Number.isFinite(expiresSec) || expiresSec < 0) return false;
  const signedMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (!Number.isFinite(signedMs)) return false;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return now > signedMs + expiresSec * 1000 - EXPIRED_LINK_MARGIN_MS;
}

// Source priority (v1.7.0, basant 14 Dec 2026: "top mai torrent hi
// rene do, sabse best torrent sabse upper, then others" — sab jagah,
// phone bhi): torrents first, then direct HTTP links (HdHub, then
// PenguPlay). v1.7.4 adds two torrent sources inside the torrent
// block: Torrentio > Meteor > TorrentsDB > Comet > HdHub >
// PenguPlay. v1.7.8 inserts Torz at #2 (Reddit ranks it above
// Meteor; Torrentio stays top for Hindi coverage): Torrentio >
// Torz > Meteor > TorrentsDB > Comet > HdHub > PenguPlay. Ranked
// after language (and resolution), so Hindi-first and
// 1080p/720p-first still hold; within the same language +
// resolution, the best torrent tops the list.
const SOURCE_RANK = { torrentio: 0, torz: 1, meteor: 2, torrentsdb: 3, comet: 4, hdhub: 5, pencari: 6, penguplay: 7 };
function sourceRank(source) {
  return SOURCE_RANK[source] !== undefined ? SOURCE_RANK[source] : 8;
}

// Host rank (v1.6.5, kept in v1.6.8): HdHub serves one file
// from several hosts, and its hubcloud copies (pixel./gpdl.
// hubcloud.mov) answer 400/404 — dead on both episodes tested live
// (Bigg Boss S20E76, Dhindora S02E05, 21 Nov 2026). The merge already
// collapses same-file copies to the pixeldrain one; a hubcloud row
// that survives has NO working copy, so it must never sit above a
// playable row and waste autoplay's first try on a dead link.
// Desktop therefore demotes hubcloud rows below every playable row
// (right after Hindi-first). They stay in the list — demoted, never
// dropped: if hubcloud ever revives, the rows are still reachable,
// and a title with ONLY hubcloud rows still shows them. Torrents
// and other hosts rank 0.
function hostRank(p) {
  const u = (p && p.raw && p.raw.url) || '';
  return /\/\/[^/]*hubcloud/i.test(u) ? 1 : 0;
}

// Full pipeline for one source's raw streams: parse -> filter -> sort.
// Returns { kept: [parsed], cam: [parsed], dropped: { reason: count } }.
// CAM streams (v1.1.2 last-resort fallback): a row that fails ONLY the
// CAM check is retained in `cam` — it must still pass the resolution cap
// (checked above) and the language verdict, and the 0-seeder rule applies
// to the cam list too. A 2160p CAM or a Tamil-only CAM stays dropped.
// `cam` is sorted best-first: camRank, then compareParsed.
function processSourceStreams(sourceName, rawStreams, opts = {}) {
  const parse = PARSERS[sourceName] || parseTorrentioLike;
  const dropped = { noPlayable: 0, over1080: 0, cam: 0, langDrop: 0, expired: 0 };
  const parsed = [];
  let cam = [];
  // v1.2.7: maxRes is the profile ceiling (desktop/phone 1080, TV
  // 2160). A resolution above the ceiling is dropped — for 1080 that
  // is exactly the old rule (2160 + 1440 dropped; 1080 dropped only
  // when maxRes is 720). 1080i counts as 1080 for the cap (it was kept
  // at maxRes 1080 before, and must stay kept). opts.profileCfg is the
  // resolved profile cfg (defaults to the desktop profile).
  const maxRes = typeof opts.maxRes === 'number' ? opts.maxRes : 1080;
  const profileCfg = (opts.profileCfg && typeof opts.profileCfg === 'object')
    ? opts.profileCfg : DEFAULT_PROFILES.desktop;

  for (const s of rawStreams) {
    if (!s || (!s.infoHash && !s.url)) { dropped.noPlayable++; continue; }
    // v1.6.3: a presigned link already past its expiry is dead on
    // arrival (R2 403 ExpiredRequest) — drop it before parsing.
    // opts.nowMs pins "now" for tests; production uses Date.now().
    if (s.url && isExpiredSignedUrl(s.url, opts.nowMs)) { dropped.expired++; continue; }
    const p = parse(s);
    p.source = sourceName;
    p.isSeries = opts.type === 'series'; // v2.0.9 episode size/bitrate
    p.raw = s;
    p.printVersion = parsePrintVersion(p.rawText);
    const resForCap = p.resolution === 1080.1 ? 1080 : p.resolution;
    if (resForCap !== null && resForCap !== undefined && resForCap > maxRes) { dropped.over1080++; continue; }
    // v1.2.7: a resolution the profile disables (not in its
    // resolutionOrder) is dropped — e.g. TV with 4K off, or a profile
    // with 720p switched off. Unknown resolution (null) is never
    // dropped here; it ranks last in the comparator.
    if (p.resolution !== null && p.resolution !== undefined
      && !profileCfg.resolutionOrder.includes(p.resolution)) { dropped.disabledRes = (dropped.disabledRes || 0) + 1; continue; }
    if (isCam(p.rawText)) {
      dropped.cam++;
      const verdict = languageVerdict(p.langs);
      if (verdict === 'drop') { dropped.langDrop++; continue; }
      const { kind, rank } = camKind(p.rawText);
      p.isCam = true;
      p.camKind = kind;
      p.camRank = rank;
      p.unknownLang = verdict === 'unknown';
      cam.push(p);
      continue;
    }
    const verdict = languageVerdict(p.langs);
    if (verdict === 'drop') { dropped.langDrop++; continue; }
    p.unknownLang = verdict === 'unknown';
    parsed.push(p);
  }

  // v1.6.4 seeder floor (§7.4 step 4): a torrent with 1–4 seeders is
  // effectively dead — Nuvio shows "0 seeds · 0 peers" for it and it
  // never opens (RPO 21 Nov: the 2.63 GB WEB-DL had 4 seeders, the
  // 6.75 GB BluRay 2 — both unplayable). Drop sub-5-seeders when a
  // ≥5-seeder alternative exists in the same source batch. Fail-open:
  // if nothing in the batch reaches 5, keep everything (a rare
  // title's only torrent may have 2 seeders — showing it beats
  // showing nothing). Unknown seeders (null — no 👤 marker, e.g.
  // direct HTTP links) are never dropped.
  const MIN_SEEDERS = 5;
  const hasWellSeeded = parsed.some((p) => p.seeders !== null && p.seeders >= MIN_SEEDERS);
  let kept = parsed;
  if (hasWellSeeded) {
    const before = kept.length;
    kept = kept.filter((p) => p.seeders === null || p.seeders >= MIN_SEEDERS);
    dropped.lowSeeder = before - kept.length;
  }

  // Same seeder floor inside the cam pool: a sub-5-seeder CAM goes
  // only when a ≥5-seeder CAM exists in the same source batch.
  const hasWellSeededCam = cam.some((p) => p.seeders !== null && p.seeders >= MIN_SEEDERS);
  if (hasWellSeededCam) {
    const before = cam.length;
    cam = cam.filter((p) => p.seeders === null || p.seeders >= MIN_SEEDERS);
    dropped.camLowSeeder = before - cam.length;
  }

  kept.sort((x, y) => compareWithProfile(x, y, profileCfg));
  cam.sort((x, y) => compareCamWithProfile(x, y, profileCfg));
  return { kept, cam, dropped };
}

// Best-first CAM order (v1.9.2: language > latest version >
// print kind > clean ranking, inside compareParsed).
function compareCam(a, b) {
  return compareParsed(a, b);
}

// ---------------------------------------------------------------------------
// Size-aware ranking (v1.2.3, basant: top stream must be 1080p, good
// quality, BEST BY SIZE — his Jio data is 3 GB/day, and a 32 GB Remux on
// top would eat 10 days for one movie). RE-RANK ONLY: size never drops a
// stream — a title with only a Remux still shows its Remux.
// v1.2.4: inside a size class, quality tier orders FIRST (see
// qualityTier below) — WEB-DL outranks WEBRip even when smaller.
// ---------------------------------------------------------------------------

// Sweet-spot band for a ~2.5 h feature film: WEB-DL / BDRip / encoded
// BluRay / HDRip in this band are the top rank. Above 12 GB is
// oversized (Remux territory); below 0.7 GB for a feature is
// suspiciously tiny (likely a fake / mislabelled / butchered encode) and
// must never outrank a normal encode — size wins only inside the sane
// band. Unknown size (no 💾 token) ranks as large: it cannot prove it
// is efficient, but it is not punished as oversized or tiny.
const EFFICIENT_MAX_GB = 5;
const LARGE_MAX_GB = 12;
const TINY_MIN_GB = 0.7;
const FEATURE_MINUTES = 150; // runtime normalisation baseline

// Size class: 0 efficient < 1 large < 2 oversized < 3 suspiciously tiny.
// When a per-file duration is known (Comet rows carry one), the size is
// normalised to a 150-minute feature first, so a 45-min episode at
// 600 MB is efficient, not tiny. Without a duration the absolute size
// is used.
const EPISODE_MINUTES = 45; // v2.0.9: assumed episode runtime
function sizeClass(p) {
  const bytes = sizeBytes(p.size);
  if (!p.size || bytes <= 0) return 1;
  let gb = bytes / 1e9;
  const dur = durationSeconds(p.duration);
  if (dur && dur > 0) gb = (gb * FEATURE_MINUTES * 60) / dur;
  // v2.0.9 (Beast Games S3E4): series episodes were judged as
  // 150-min features — a healthy 549 MB episode scored "tiny"
  // (class 3, +2) and a 3.83 GB episode "efficient" (+20), so
  // the unplayable heavy row outscored the playable Hindi row.
  // Normalise episodes at 45 min: 549 MB -> 1.83 GB-equivalent
  // (efficient), 3.83 GB -> 12.8 (oversized).
  else if (p.isSeries) gb = (gb * FEATURE_MINUTES) / EPISODE_MINUTES;
  if (gb < TINY_MIN_GB) return 3;
  if (gb <= EFFICIENT_MAX_GB) return 0;
  if (gb <= LARGE_MAX_GB) return 1;
  return 2;
}

// Quality tier INSIDE a size class (v1.2.4, basant: WEB-DL must rank
// above WEBRip — his Pushpa 2 list topped with a 2 GB WEBRip while a
// 2.4 GB WEB-DL sat below it, because v1.2.3 sorted by size first
// inside the band). Tier first, then smaller size inside the tier:
// Remux > BluRay > WEB-DL > BDRip > WEBRip > HDRip > HDTV > no tag.
// Size class still dominates (a large-class WEB-DL never jumps an
// efficient BluRay), and Remux stays safe: a 32 GB Remux is class 2
// (oversized) so it still falls below efficient encodes — tier only
// orders rows that are already in the same size class.
const SOURCE_TIER = {
  Remux: 0, BluRay: 1, 'WEB-DL': 2, BDRip: 3, WEBRip: 4, HDRip: 5, HDTV: 6,
};
function qualityTier(visual) {
  let best = 7; // no source tag: quality is unverifiable, ranks last
  for (const t of visual) {
    const r = SOURCE_TIER[t];
    if (r !== undefined && r < best) best = r;
  }
  return best;
}

// v1.2.7: data-driven comparator. A profile cfg (see
// lib/profiles.js) drives the whole rank:
//   keyOrder: which keys, in which order (desktop: language > host >
//   resolution > source > sizeClass > tier > size > seeders — the
//   original data-saving order, restored v1.6.8; phone: same minus
//   host, 720p first; TV: language > tier > resolution > source >
//   size > seeders).
//   resolutionOrder: resolutions best-first; a resolution NOT in the
//   list ranks last (the filter drops it first when the profile
//   disables it). sizeClassOrder: null = size classes off (TV).
//   tierOrder: quality tiers best-first; 'none' = no source tag.
//   sizeDirection: 'asc' (smaller first — data saving,
//   desktop/phone) or 'desc' (bigger first — TV, better quality).
function tierRank(visual, tierOrder) {
  let best = tierOrder.length; // unknown tag ranks after every listed tier
  for (const t of visual) {
    const i = tierOrder.indexOf(t);
    if (i !== -1 && i < best) best = i;
  }
  if (best === tierOrder.length) {
    const none = tierOrder.indexOf('none');
    return none === -1 ? tierOrder.length : none;
  }
  return best;
}

function resolutionRankFor(res, resolutionOrder) {
  if (res === null || res === undefined) return resolutionOrder.length;
  const i = resolutionOrder.indexOf(res);
  return i === -1 ? resolutionOrder.length : i;
}

function sizeClassRank(p, sizeClassOrder) {
  if (!sizeClassOrder) return 0; // size classes off — all equal
  const i = sizeClassOrder.indexOf(sizeClass(p));
  return i === -1 ? sizeClassOrder.length : i;
}

// v1.8.8 BEST-FIRST SCORE (basant approved 22 Dec 2026, reversing
// torrent-first v1.7.0 after the 40 GB Nuvio torrent-cache report):
// within a transport class + language group (v2.3.0: direct
// before torrent across languages; Hindi first within each)
// stays), direct HTTP and torrents compete on one score — best
// overall tops the list for autoplay.
//   direct HTTP (HdHub/PenguPlay/PencariMovie) +28: instant start,
//     no torrent cache eating device storage. Dead direct rows are
//     still demoted by the v1.7.8 health-check after merge.
//   torrent seeders: log-scaled, cap 16 (5->4, 50->9, 500->14).
//   resolution fit: profile resolutionOrder rank (desktop 1080 top,
//     phone 720 top, TV 2160 top) 48/24/12/5/2, unknown 0.
//   size efficiency: efficient band 20, large 10, oversized 0,
//     tiny 2 (TV, size classes off: bigger is better 12/16/20/0).
//   tier: Remux..none scaled 14..0 via profile tierOrder.
//   source rank: small tiebreak only (-0.5/step), no source blocks.
const DIRECT_SCORE_SOURCES = new Set(['hdhub', 'pencari', 'penguplay']);
function streamScore(p, cfg) {
  let s = 0;
  if (DIRECT_SCORE_SOURCES.has(p.source)) s += 28;
  else if (typeof p.seeders === 'number' && p.seeders > 0) {
    s += Math.min(16, Math.log10(p.seeders + 1) * 5);
  }
  const resRank = resolutionRankFor(p.resolution, cfg.resolutionOrder);
  s += [48, 24, 12, 5, 2][resRank] || 0;
  const cls = sizeClass(p);
  if (cfg.sizeClassOrder) {
    s += [20, 10, 0, 2][cls] || 0;
    // Smaller inside the band scores a little more (data saving).
    const gb = sizeBytes(p.size) / 1e9;
    if (gb > 0 && cls === 0) s += Math.max(0, 5 - gb) * 0.4;
    else if (gb > 0 && cls === 1) s += Math.max(0, 12 - gb) * 0.3;
  } else s += [12, 16, 20, 0][cls] || 0;
  const tr = tierRank(p.visual, cfg.tierOrder);
  s += Math.max(0, (cfg.tierOrder.length - 1 - tr)) * 1.75;
  // v1.8.8 FASTEST-FIRST within direct (basant: "fastest stream
  // upar"): bitrate fit vs ~30 Mbps home net — file size over
  // duration (150-min feature assumed when unknown); above
  // 25 Mbps buffering risk penalised, efficient encodes preferred.
  const gbFit = sizeBytes(p.size) / 1e9;
  if (gbFit > 0 && cfg.sizeClassOrder) { // TV: quality-first, no bitrate penalty
    // v2.0.9: episodes at 45 min, not 150 — Beast Games 3.83 GB
    // episode is ~11.3 Mbps (pixeldrain/Jio could not sustain it,
    // "Starting stream..." forever) but scored as 3.4 Mbps.
    // Threshold 25 -> 8 Mbps: direct hosts throttle well below
    // the home-net headline speed.
    const durS = durationSeconds(p.duration)
      || (p.isSeries ? EPISODE_MINUTES * 60 : FEATURE_MINUTES * 60);
    const mbps = (gbFit * 8000) / durS;
    if (mbps > 8) s -= Math.min(18, (mbps - 8) * 1.5);
    // v2.1.0 (basant 29 Dec 2026 laptop logs: 12.01 GB HdHub at
    // Stream 2, Deadpool 7.62/11.96 GB at Stream 2/3): the v2.0.6
    // penalty only started at 8 GB and was too weak — a 7.62 GB
    // BluRay still outscored sane 1080p rows. Penalty now starts
    // at 4.5 GB (150-min-normalised, so episodes use the v2.0.9
    // 45-min basis: 1.18 GB ep = 3.9, untouched; 3.83 GB ep =
    // 12.8, heavily demoted) and grows 3.5/GB. This is SCORE
    // only: language rank sits above score in the comparator, so
    // a Hindi huge file still beats a non-Hindi small file —
    // Hindi priority first, size demotion within the same audio
    // tier (basant's sequence, 29 Dec 2026). TV unaffected
    // (sizeClassOrder null skips this whole block).
    const gbNorm = (gbFit * FEATURE_MINUTES * 60) / durS;
    if (gbNorm > 4.5) s -= Math.min(45, (gbNorm - 4.5) * 3.5);
  }
  // v2.0.9: AV1 decode is heavy/absent on basant's phone (Helio
  // G35, no AV1 HW) — prefer x264/H265 at equal quality.
  if (Array.isArray(p.encode) && p.encode.includes('AV1')) s -= 6;
  // Health-probe latency (set by healthCheckDemote): a direct host
  // answering in 100 ms starts faster than one answering in 800 ms.
  // v2.0.9: cap 10 -> 4 (pixeldrain TTFB varies 1.0-2.4 s; the
  // old penalty flipped close scores randomly — Beast Games
  // Hindi row lost #1 to probe-latency noise alone).
  if (typeof p.healthMs === 'number') s -= Math.min(4, p.healthMs / 250);
  // v1.9.6: host gave no answer within the probe budget — it
  // cannot be the autoplay #1 (8 s + HTTP 428 measured live).
  if (p.slowStart) s -= 45;
  // v1.9.0: no source-rank penalty — pure score across direct
  // sources, best stream #1 regardless of source name.
  return Math.round(s * 10) / 10;
}

function compareWithProfile(a, b, cfg) {
  // v1.9.2 CAM VISIBLE (basant 22 Dec 2026: "HDTC etc jo bhi hai
  // sab kuch" dikhao, latest upar — reverses v1.1.2 CAM-hidden
  // last-resort): CAM/HDTC rows are no longer hidden when clean
  // rows exist. Within a transport class + language, clean above
  // CAM, then within CAM class latest print first (Version 3 >
  // Version 2 > none), then print kind (TeleCine > HDTS/HDTC >
  // SCR > CAM), then the profile keys. CAM-only title: best CAM
  // is #1 for autoplay. Living inside the comparator keeps merge
  // sort + health re-sort consistent.
  //
  // v2.3.0 TRANSPORT BEFORE LANGUAGE (basant 29 Dec 2026, Fool
  // Night S01E01 screenshot: Hindi torrents Stream 1-4, HdHub
  // Multi direct Stream 5-6 — "torrent sabse upper jaruri nhi
  // hai, pehle HdHub wala hona chahiye upper"): direct-vs-torrent
  // now outranks language. Order:
  //   1 Hindi direct   2 Multi/other direct (HdHub etc.)
  //   3 Hindi torrent  4 other torrent
  // Language orders WITHIN direct and WITHIN torrent separately
  // (named Hindi > bare Multi inside each). Transport/health
  // class (v2.1.0 classes kept):
  //   0 alive direct (clean or CAM; CAM split below)
  //   1 probed-dead / slowStart direct (below every alive direct,
  //     even an alive CAM that starts beats a clean row that
  //     never starts — v1.9.6 rule kept; still above torrent)
  //   2 torrent (LAST among playable — v2.0.6 "sab mai torrent
  //     last", now absolute across languages too)
  //   3 dead hubcloud host (lowest, existing v1.6.5 demotion)
  const classOf = (p) => {
    if (hostRank(p)) return 3;
    if (!DIRECT_SCORE_SOURCES.has(p.source)) return 2;
    return (p.healthDead || p.slowStart) ? 1 : 0;
  };
  const classA = classOf(a);
  const classB = classOf(b);
  if (classA !== classB) return classA - classB;
  const langA = a.unknownLang ? 4 : languageRank(a.langs);
  const langB = b.unknownLang ? 4 : languageRank(b.langs);
  if (langA !== langB) return langA - langB;
  const camA = a.isCam ? 1 : 0;
  const camB = b.isCam ? 1 : 0;
  if (camA !== camB) return camA - camB;
  if (camA && camB) {
    // v1.9.6 (basant 22 Dec 2026): HdHub rows FIRST within CAM
    // class, latest version first within HdHub.
    const hdA = a.source === 'hdhub' ? 0 : 1;
    const hdB = b.source === 'hdhub' ? 0 : 1;
    if (hdA !== hdB) return hdA - hdB;
    const verA = a.printVersion || 0;
    const verB = b.printVersion || 0;
    if (verA !== verB) return verB - verA; // latest print first
    const rankA = a.camRank !== undefined ? a.camRank : 3;
    const rankB = b.camRank !== undefined ? b.camRank : 3;
    if (rankA !== rankB) return rankA - rankB;
  }
  for (const key of cfg.keyOrder) {
    if (key === 'language') {
      const la = a.unknownLang ? 4 : languageRank(a.langs);
      const lb = b.unknownLang ? 4 : languageRank(b.langs);
      if (la !== lb) return la - lb;
    } else if (key === 'host') {
      const ha = hostRank(a);
      const hb = hostRank(b);
      if (ha !== hb) return ha - hb;
    } else if (key === 'transport') {
      // Direct class first, torrent last (basant 22 Dec 2026).
      // v1.9.0 reversal: NO source blocks within direct — PenguPlay
      // is not always top; HdHub/PenguPlay/PencariMovie compete on
      // pure score (next key), best direct stream is #1.
      const rank = (s) => (DIRECT_SCORE_SOURCES.has(s) ? 0 : 1);
      const ta = rank(a.source);
      const tb = rank(b.source);
      if (ta !== tb) return ta - tb;
    } else if (key === 'score') {
      const sa = streamScore(a, cfg);
      const sb = streamScore(b, cfg);
      if (sa !== sb) return sb - sa; // higher score first
    } else if (key === 'resolution') {
      const ra = resolutionRankFor(a.resolution, cfg.resolutionOrder);
      const rb = resolutionRankFor(b.resolution, cfg.resolutionOrder);
      if (ra !== rb) return ra - rb;
    } else if (key === 'source') {
      const sa = sourceRank(a.source);
      const sb = sourceRank(b.source);
      if (sa !== sb) return sa - sb;
    } else if (key === 'sizeClass') {
      const ca = sizeClassRank(a, cfg.sizeClassOrder);
      const cb = sizeClassRank(b, cfg.sizeClassOrder);
      if (ca !== cb) return ca - cb;
    } else if (key === 'tier') {
      const ta = tierRank(a.visual, cfg.tierOrder);
      const tb = tierRank(b.visual, cfg.tierOrder);
      if (ta !== tb) return ta - tb;
    } else if (key === 'size') {
      const sa = sizeBytes(a.size);
      const sb = sizeBytes(b.size);
      if (sa !== sb) return cfg.sizeDirection === 'desc' ? sb - sa : sa - sb;
    } else if (key === 'seeders') {
      const sea = a.seeders === null ? -1 : a.seeders;
      const seb = b.seeders === null ? -1 : b.seeders;
      if (sea !== seb) return seb - sea; // seeders: final tiebreak only
    }
  }
  // Deterministic final tiebreak: the same set of streams must always
  // order the same way, regardless of source arrival order.
  const na = a.displayTitle || '';
  const nb = b.displayTitle || '';
  if (na !== nb) return na < nb ? -1 : 1;
  const ka = (a.raw && (a.raw.infoHash || a.raw.url)) || '';
  const kb = (b.raw && (b.raw.infoHash || b.raw.url)) || '';
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function compareCamWithProfile(a, b, cfg) {
  // v1.9.2: CAM ordering (language > latest version > print kind >
  // profile keys) lives inside compareWithProfile now.
  return compareWithProfile(a, b, cfg);
}

// compareParsed delegates to the desktop default cfg (the original
// data-saving order, restored v1.6.8 after the v1.6.5 quality-first
// trial; plus host demotion). Callers that know the device pass
// explicit profile comparators instead (see mergeStreamResults);
// this is the desktop fallback.
const { DEFAULT_PROFILES } = require('./profiles');

function compareParsed(a, b) {
  return compareWithProfile(a, b, DEFAULT_PROFILES.desktop);
}

// Dedupe after sorting, keeping the best-ranked copy (§7.3).
function dedupe(parsedList) {
  const seen = new Set();
  const out = [];
  for (const p of parsedList) {
    const s = p.raw;
    const key = s.infoHash ? `${s.infoHash}:${s.fileIdx ?? 0}` : (s.url || '');
    if (!key) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Formatting (§7.6)
// ---------------------------------------------------------------------------

function resLabel(res) {
  if (res === 1080.1) return '1080i';
  if (res) return `${res}p`;
  return 'Unknown';
}

// Locked display format (v1.1.1, basant-approved Telegram-channel style) —
// restored in v1.2.1 (basant: "formate phele jaise hi kar do bhai"): the
// v1.1.5 blueprint layout and the v1.1.8 Windows code variant are gone.
//   Name:    "Jailer 2 (2026)"                 (title + year only)
//   Quality: 1080p HDRip                       (resolution + source + HDR)
//   Audio:   Hindi + English | DD+ 5.1         (languages | codec + channels)
//   Size:    1.57 GB                           (size once)
//   Stream:  1 · HdHub                         (v1.6.6, basant 13 Dec 2026:
//                                               position in the final list +
//                                               which source gave the stream)
// Each signal appears exactly once, in its own labeled line; a line is
// omitted entirely when its signal is genuinely missing — never invented.
// The Stream line appears only when the caller passes the row's index in
// the final merged list (production path); unit callers without an index
// get the pre-v1.6.6 shape.
// Dropped from display by design (see the before/after table in
// tests/test-stream-format.js): video encode (HEVC/x264 — the badge pack
// already dropped the encoder group in v1.0.6 for the same reason),
// secondary audio tracks (only the primary codec shows — the locked
// example shows "DD+ 5.1" for a stream that also carries AAC),
// release groups, bitrates (192Kbps), ESub/ORG/HQ/TRUE/LiNE/HC junk,
// the filename's rounded size (the 💾 size is authoritative).
const SOURCE_LABEL = { hdhub: 'HdHub', penguplay: 'PenguPlay', torrentio: 'Torrentio', torz: 'Torz', comet: 'Comet', meteor: 'Meteor', torrentsdb: 'TorrentsDB', pencari: 'PencariMovie' };
function formatStream(p, index) {
  const s = p.raw;
  const res = resLabel(p.resolution);
  const name = extractDisplayName(p.displayTitle) || p.displayTitle || 'Binge Addon';

  // Quality: resolution + source + HDR variant, each once.
  // v1.1.2 CAM fallback: a CAM stream is marked IN the Quality line
  // ("720p CAM TeleSync") — that marking is the whole warning (v1.1.3
  // removed the extra Note line). Clean streams are never marked.
  const qualityBits = [];
  if (p.resolution) qualityBits.push(resLabel(p.resolution));
  if (p.isCam) {
    qualityBits.push('CAM');
    if (p.camKind && !['CAM', 'HDCAM', 'CAMRip'].includes(p.camKind)) qualityBits.push(p.camKind);
  }
  const source = ['BluRay', 'WEB-DL', 'WEBRip', 'HDRip', 'HDTV', 'Remux'].find((t) => p.visual.includes(t));
  if (source) qualityBits.push(source);
  for (const t of p.visual) {
    if (t === 'HDR10+' || t === 'HDR10' || t === 'HDR') qualityBits.push(t);
    else if (t === 'DV') qualityBits.push('Dolby Vision');
  }

  // Audio: languages first, then the PRIMARY codec + channels. findTags
  // returns codecs in priority order (Atmos > TrueHD > DTS-HD MA > DTS >
  // DD+ > DD > AAC...), so audio[0] is the best track; secondary tracks
  // ("DD+ 5.1 & AAC") are dropped — the locked example shows exactly one
  // codec ("DD+ 5.1") for a stream that also carries AAC. Languages come
  // from p.audioLangs — the single flag-priority set — so the title can
  // never contradict the line.
  const audioLangs = p.audioLangs
    || new Set([...p.langs].filter((l) => LANG_LABEL[l]));
  let langPart = orderLangs(audioLangs).map((l) => LANG_LABEL[l]).join(' + ');
  // v2.0.9: bare Multi/Dual rows showed only "DD+ 2.0" — basant
  // could not tell why they ranked near Hindi. Name it honestly:
  // "Audio: Multi | DD+ 2.0" (never invent Hindi).
  if (!langPart && p.langs.has('multi')) langPart = 'Multi';
  else if (!langPart && p.langs.has('dual')) langPart = 'Dual';
  let codecPart = '';
  if (p.audio.length) {
    codecPart = p.audio[0];
    if (p.channels) codecPart += ` ${p.channels}`;
  }
  const audioPart = [langPart, codecPart].filter(Boolean).join(' | ');

  const lines = [];
  // v1.9.2: print version in the Quality line ("Quality: 1080p
  // CAM HDTC · Version 3") — basant wants the HdHub-style V3 tag
  // visible so the latest print is recognisable at a glance.
  if (qualityBits.length) {
    let q = `Quality: ${qualityBits.join(' ')}`;
    if (p.printVersion) q += ` · Version ${p.printVersion}`;
    lines.push(q);
  }
  if (audioPart) lines.push(`Audio: ${audioPart}`);
  if (p.size) lines.push(`Size: ${p.size.value} ${p.size.unit}`);
  // v1.6.6: position + source as the last line ("Stream 1 · HdHub").
  if (typeof index === 'number' && index >= 0) {
    lines.push(`Stream ${index + 1} · ${SOURCE_LABEL[p.source] || p.source || 'Binge Addon'}`);
  }

  const hints = {};
  if (s.behaviorHints) {
    // proxyHeaders (v1.6.7): some PenguPlay CDN links only answer
    // with the headers the source specifies — pass them through so
    // the player can actually open the link.
    for (const k of ['filename', 'videoHash', 'videoSize', 'proxyHeaders']) {
      if (s.behaviorHints[k] !== undefined) hints[k] = s.behaviorHints[k];
    }
    // PenguPlay pads its filename hint with "|^|<junk>" — the player
    // only needs the real filename part.
    if (typeof hints.filename === 'string') hints.filename = hints.filename.split('|^|')[0];
    if (s.behaviorHints.notWebReady !== undefined) hints.notWebReady = s.behaviorHints.notWebReady;
  }
  // bingeGroup so Nuvio's auto-play-next picks the same profile (§7.6).
  const primaryLang = p.langs.has('hindi') ? 'hindi' : p.langs.has('english') ? 'english' : 'other';
  hints.bingeGroup = `binge-addon:${res}:${primaryLang}`;

  // notWebReady: only for URL streams, when non-HTTPS or non-MP4 (§7.6).
  if (s.url && hints.notWebReady === undefined) {
    const isHttps = s.url.startsWith('https://');
    const isMp4 = /\.mp4(\?|$)/i.test(s.url);
    if (!isHttps || !isMp4) hints.notWebReady = true;
  }

  const out = {
    name,
    description: lines.join('\n'),
    behaviorHints: hints,
  };
  if (s.infoHash) {
    out.infoHash = s.infoHash;
    if (s.fileIdx !== undefined && s.fileIdx !== null) out.fileIdx = s.fileIdx;
  }
  if (s.url) out.url = s.url;
  // v2.0.2 (agy): cap tracker list (was verbatim, repeated per row)
  if (Array.isArray(s.sources)) out.sources = [...new Set(s.sources)].slice(0, 10);
  else if (s.sources) out.sources = s.sources;
  return out;
}

module.exports = {
  parseLanguages, parseAudioLanguages, parseChannels, parseResolution,
  parseSeeders, parseReleaseGroup, parseDuration, parseReady,
  parseDebridProvider, durationSeconds, sizeBytes,
  isExpiredSignedUrl, sourceRank, hostRank,
  languageVerdict, languageRank, compareParsed, compareCam, sizeClass,
  qualityTier, compareWithProfile, compareCamWithProfile,
  tierRank, resolutionRankFor, sizeClassRank, streamScore,
  camKind, parsePrintVersion, processSourceStreams, dedupe, formatStream, cleanTitle, extractDisplayName,
  extractBaseTitle,
};

