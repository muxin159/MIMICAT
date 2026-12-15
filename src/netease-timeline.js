import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { hasPlaybackPosition, isNetEaseSession } from './media-clock.js';

const LOG_LIMIT = 8 * 1024 * 1024;
const LINE_LIMIT = 256 * 1024;
const CHUNK_SIZE = 64 * 1024;
const HEADER = /^\[(\d+):\d+:\d{4}\/\d{6}:(\d+):[^\]]+\](?:\s*\[([\d :\-]+)\])?/;
const PLAY_EVENT = /"(playOneTrackInPlayingList|checkPlayPrivilege|native播放资源load完成，开始播放|setPlayingPosition|native播放state|exitApp)"\s*,?/;
const SONG_ID = /^[1-9]\d{0,15}$/;

// Elog byte format documented by dsh-pet-qqmusic and netease-cloudmusic-detector.
const DECODE = Uint8Array.from({ length: 256 }, (_, byte) => {
  const high = byte >>> 4;
  const low = (byte + 8) & 15;
  return ((high ^ low) << 4) | ((byte >>> 6) << 2) | (~high & 3);
});

function durationSeconds(value) {
  const milliseconds = Number(value);
  return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds / 1000 : 0;
}

function parseEvent(line, bootTime) {
  const marker = PLAY_EVENT.exec(line);
  const exit = marker ? null : /\bProcess (\d+) exited\./.exec(line);
  if (!marker && !exit) return null;
  const header = HEADER.exec(line);
  if (!header) return null;
  const [, pid, rawTick, wallTime] = header;
  const tick = Number(rawTick);
  const wall = wallTime ? Date.parse(wallTime.replace(' ', 'T')) : NaN;
  if (Number.isFinite(wall) && wall < bootTime - 3000) return null;
  const projected = bootTime + tick;
  const at = Number.isFinite(wall) && Math.abs(projected - wall) > 3000 ? wall : projected;
  if (at > Date.now() + 3000) return null;
  if (exit) return { type: 'exit', pid: exit[1], tick, at };

  const details = line.slice(marker.index + marker[0].length);
  const event = { pid, tick, at };
  switch (marker[1]) {
    case 'exitApp':
      return { ...event, type: 'exit' };
    case 'setPlayingPosition':
    case 'native播放state': {
      const value = Number(/^\s*(-?\d+(?:\.\d+)?)(?=\s|[,\]}]|$)/.exec(details)?.[1]);
      if (!Number.isFinite(value)) return null;
      return { ...event, type: marker[1] === 'setPlayingPosition' ? 'seek' : 'status', value };
    }
    case 'native播放资源load完成，开始播放': {
      const id = /"songId"\s*:\s*"?([1-9]\d{0,15})(?=["\s,}])/.exec(details)?.[1];
      if (!id) return null;
      const duration = /"songDuration"\s*:\s*"?(\d+)(?=["\s,}])/.exec(details)?.[1];
      return { ...event, type: 'started', id, duration: durationSeconds(duration) };
    }
    default: {
      const json = details.indexOf('{');
      if (json === -1) return null;
      try {
        const data = JSON.parse(details.slice(json, details.lastIndexOf('}') + 1));
        const song = data.track ?? data;
        const id = String(song.id ?? '');
        if (!SONG_ID.test(id) || typeof song.name !== 'string') return null;
        const artists = Array.isArray(song.artists) ? song.artists.map(a => a?.name).filter(a => typeof a === 'string') : [];
        return { ...event, type: 'track', id, title: song.name, artists, duration: durationSeconds(song.duration) };
      } catch {
        return null;
      }
    }
  }
}

export function createNetEaseTimelineReader(file = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'NetEase', 'CloudMusic', 'cloudmusic.elog',
)) {
  const tracks = new Map();
  let anchor = null;
  let snapshot = null;
  let stamp = null;
  let offset = 0;
  let mtime = 0;
  let decoder = new StringDecoder('utf8');
  let partial = '';

  const trackKey = (entry) => `${entry.pid}/${entry.id}`;
  const reset = () => {
    tracks.clear();
    anchor = null;
    snapshot = null;
    offset = 0;
    partial = '';
    decoder = new StringDecoder('utf8');
  };
  const update = (event) => {
    if (event.type === 'track') {
      const key = trackKey(event);
      tracks.delete(key);
      if (tracks.size >= 32) tracks.delete(tracks.keys().next().value);
      tracks.set(key, event);
      if (anchor && trackKey(anchor) === key) snapshot = { ...anchor, track: event };
      return;
    }
    if (event.type === 'started') {
      anchor = { ...event, status: 'Playing', position: 0 };
    } else if (anchor?.pid !== event.pid || event.tick < anchor.tick) {
      return;
    } else if (event.type === 'exit') {
      anchor = null;
    } else if (event.type === 'seek') {
      anchor = { ...anchor, tick: event.tick, at: event.at, position: Math.max(0, event.value) };
    } else if (event.type === 'status' && (event.value === 1 || event.value === 2)) {
      const status = event.value === 1 ? 'Playing' : 'Paused';
      if (anchor.status === status) return;
      const position = anchor.position + (anchor.status === 'Playing' ? (event.tick - anchor.tick) / 1000 : 0);
      anchor = { ...anchor, tick: event.tick, at: event.at, position, status };
    } else {
      return;
    }
    const track = anchor && tracks.get(trackKey(anchor));
    snapshot = track ? { ...anchor, track } : null;
  };

  return async () => {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      const identity = `${stat.dev}/${stat.ino}/${stat.birthtimeMs}`;
      if (identity !== stamp || stat.size < offset || (stat.size === offset && stat.mtimeMs !== mtime)) reset();
      stamp = identity;
      mtime = stat.mtimeMs;
      if (stat.size - offset > LOG_LIMIT) {
        reset();
        offset = stat.size - LOG_LIMIT;
      }
      if (offset < stat.size) {
        const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
        const bootTime = Date.now() - os.uptime() * 1000;
        while (offset < stat.size) {
          const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - offset), offset);
          if (!bytesRead) break;
          offset += bytesRead;
          for (let i = 0; i < bytesRead; i++) chunk[i] = DECODE[chunk[i]];
          const lines = (partial + decoder.write(chunk.subarray(0, bytesRead))).split('\n');
          partial = lines.pop();
          if (partial.length > LINE_LIMIT) partial = '';
          for (const line of lines) {
            const event = parseEvent(line, bootTime);
            if (event) update(event);
          }
        }
      }
      return snapshot;
    } catch (error) {
      if (error.code === 'ENOENT') { reset(); stamp = null; }
      return null;
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  };
}

const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]+/gu, '');

export function withNetEaseTimeline(media, snapshot, now = Date.now()) {
  if (!snapshot || !media?.title || !isNetEaseSession(media) || hasPlaybackPosition(media)) return media;
  const { track, status, position, at } = snapshot;
  if (media.neteaseId ? String(media.neteaseId) !== track.id : normalize(media.title) !== normalize(track.title)) return media;
  if (!media.neteaseId && media.artist && track.artists.length) {
    const names = track.artists.map(normalize);
    const artist = normalize(media.artist);
    const reported = media.artist.split(/[、/／;；,，]/u).map(normalize).filter(Boolean);
    if (!names.includes(artist) && names.join('') !== artist && !reported.every(name => names.includes(name))) return media;
  }
  const end = snapshot.duration || track.duration;
  const elapsed = status === 'Playing' ? Math.max(0, now - at) / 1000 : 0;
  if (!end || position > end + 1 || position + elapsed > end + 5) return media;
  return { ...media, neteaseId: track.id, status, start: 0, end, position, updatedAt: at, rate: 1 };
}
