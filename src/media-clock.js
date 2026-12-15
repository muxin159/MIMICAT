export function mediaTrackKey(media) {
  return JSON.stringify([media?.app, media?.title, media?.artist, media?.album, media?.neteaseId || null]);
}

export function isNetEase(app) {
  return /cloudmusic|netease/i.test(app || '');
}

export function isNetEaseSession(media) {
  return Boolean(media?.neteaseId) || isNetEase(media?.app);
}

export function timelineEnd(media) {
  return media.end ?? media.duration ?? 0;
}

export function hasPlaybackPosition(media) {
  const start = media.start ?? 0;
  return timelineEnd(media) > start || (Number.isFinite(media.position) && media.position > start);
}

export function playbackPosition(media, now) {
  const start = media.start ?? 0;
  const end = timelineEnd(media);
  const hasPosition = hasPlaybackPosition(media);
  const timestamp = (hasPosition && media.updatedAt) || media.receivedAt || now;
  const elapsed = media.status === 'Playing'
    ? Math.max(0, now - timestamp) / 1000 * (media.rate ?? 1) : 0;
  if (hasPosition) {
    const position = Math.max(start, (media.position ?? start) + elapsed);
    return (end > start ? Math.min(end, position) : position) - start;
  }
  return (media.observedPosition ?? 0) + elapsed;
}

export function sampleMedia(next, previous, receivedAt = Date.now()) {
  const recentlySeen = previous && receivedAt - previous.receivedAt < 2000;
  if (!next?.app) return recentlySeen ? previous : null;
  if (recentlySeen && next.app === previous.app && !next.title && !next.neteaseId && previous.title) return previous;
  const observedPosition = previous && mediaTrackKey(next) === mediaTrackKey(previous)
    ? playbackPosition(previous, receivedAt) : 0;
  return { ...next, receivedAt, observedPosition };
}

export function alignObservedMedia(media, position, receivedAt = Date.now()) {
  if (!isNetEaseSession(media) || hasPlaybackPosition(media) ||
      !Number.isFinite(position) || position < 0 || position >= 24 * 60 * 60) return null;
  return { ...media, receivedAt, observedPosition: position };
}

export function parsePlaybackTime(text) {
  const match = String(text ?? '').trim().match(/^(\d{1,3})[:：]([0-5]?\d)(?:[.](\d{1,3}))?$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]) + Number(`0.${match[3] || '0'}`);
}
