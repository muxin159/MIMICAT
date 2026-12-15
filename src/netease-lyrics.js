import { parseLyrics } from './lyrics.js';
import { isNetEaseSession, timelineEnd } from './media-clock.js';

const origin = 'https://music.163.com';
const cache = new Map();
const SKIPPED = { status: 'skipped' };
const MISSING = { status: 'missing' };
const UNAVAILABLE = { status: 'unavailable' };

function normalized(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]/gu, '');
}

export function matchNetEaseSong(songs, { title, artist, album, duration }) {
  const titleKey = normalized(title);
  const artistKey = normalized(artist);
  const artistKeys = String(artist || '').split(/[、/／,，;；&＆]/u).map(normalized).filter(Boolean);
  const albumKey = normalized(album);
  const matches = [];

  for (const song of songs) {
    if (!Number.isSafeInteger(song?.id) || song.id <= 0 || normalized(song.name) !== titleKey) continue;
    const artists = (song.artists || song.ar || []).map((entry) => normalized(entry.name)).filter(Boolean);
    const exactArtist = Boolean(artistKey) && (artists.join('') === artistKey || artists.includes(artistKey));
    if (artistKey && !exactArtist && (!artistKeys.length || !artistKeys.every((name) => artists.includes(name)))) continue;
    const seconds = (song.duration || song.dt || 0) / 1000;
    const difference = duration > 0 && seconds > 0 ? Math.abs(seconds - duration) : null;
    if (difference !== null && difference > Math.max(9, duration * 0.04)) continue;
    const sameAlbum = albumKey && albumKey === normalized((song.album || song.al)?.name);
    const score = (sameAlbum ? 30 : 0) + (exactArtist ? 4 : 0)
      + (difference === null ? 0 : Math.max(1, 15 - difference));
    matches.push({ id: song.id, artist: artists.slice().sort().join('/'), duration: seconds, score });
  }

  matches.sort((a, b) => b.score - a.score);
  const best = matches[0];
  if (!best) return null;
  const ambiguous = matches.some((song) => song.score === best.score && (
    (!artistKey && song.artist !== best.artist) ||
    (best.duration > 0 && song.duration > 0 && Math.abs(best.duration - song.duration) > 9)));
  if (ambiguous) return null;
  return { id: best.id, duration: best.duration };
}

async function requestJson(fetcher, endpoint, params) {
  const url = new URL(endpoint, origin);
  url.search = new URLSearchParams(params);
  const response = await fetcher(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.code !== 200) throw new Error(`NetEase status ${payload.code}`);
  return payload;
}

async function loadLyrics(fetcher, track) {
  const { title, artist, id, duration } = track;
  let song = id ? { id, duration } : null;
  if (!song) {
    const search = await requestJson(fetcher, '/api/search/get', {
      s: [title, artist].filter(Boolean).join(' '), type: '1', offset: '0', limit: '20',
    });
    const songs = Array.isArray(search.result?.songs) ? search.result.songs : [];
    song = matchNetEaseSong(songs, track);
  }
  if (!song) return MISSING;
  const payload = await requestJson(fetcher, '/api/song/lyric', { id: String(song.id), lv: '1' });
  const lyric = payload.lrc?.lyric;
  if (typeof lyric !== 'string' || lyric.length > 256 * 1024) return MISSING;
  const lines = parseLyrics(lyric);
  return lines.some((line) => line.text) ? { status: 'ready', lines, duration: song.duration } : MISSING;
}

export function getNetEaseLyrics(media, fetcher = fetch) {
  const title = media?.title?.trim().slice(0, 180);
  const id = /^[1-9]\d{0,15}$/.test(media?.neteaseId) ? media.neteaseId : null;
  if ((!title && !id) || !isNetEaseSession(media)) return Promise.resolve(SKIPPED);
  const artist = media.artist?.trim().slice(0, 180) || '';
  const album = media.album?.trim().slice(0, 180) || '';
  const duration = Math.max(0, timelineEnd(media) - (media.start ?? 0));
  const key = id ?? JSON.stringify([title, artist, album, Math.round(duration)]);
  const existing = cache.get(key);
  if (existing && existing.until > Date.now()) return existing.result;

  const entry = { until: Infinity };
  entry.result = loadLyrics(fetcher, { id, title, artist, album, duration })
    .catch(() => UNAVAILABLE)
    .then((result) => {
      entry.until = Date.now() + ({ ready: 30 * 60_000, missing: 5 * 60_000, unavailable: 15_000 })[result.status];
      return result;
    });
  cache.delete(key);
  if (cache.size >= 64) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
  return entry.result;
}
