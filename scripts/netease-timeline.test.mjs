import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { playbackPosition } from '../src/media-clock.js';
import { createNetEaseTimelineReader, withNetEaseTimeline } from '../src/netease-timeline.js';

const encoder = new Uint8Array(256);
for (let byte = 0; byte < 256; byte++) {
  const high = byte >> 4;
  const decoded = ((high ^ ((byte + 8) & 15)) << 4) | ((byte >> 6) << 2) | (~high & 3);
  encoder[decoded] = byte;
}
const encode = text => Buffer.from(Buffer.from(text).map(byte => encoder[byte]));

function playbackEvents() {
  const uptime = Math.round(os.uptime() * 1000);
  const now = Date.now();
  const event = (ms, kind, data) => {
    const stamp = new Date(now + ms);
    const two = value => String(value).padStart(2, '0');
    const date = `${stamp.getFullYear()}-${two(stamp.getMonth() + 1)}-${two(stamp.getDate())}`;
    const time = `${two(stamp.getHours())}:${two(stamp.getMinutes())}:${two(stamp.getSeconds())}`;
    return encode(`[42:1:1210/120000:${uptime + ms}:INFO:mock(1)] [${date} ${time}] ["${kind}",${JSON.stringify(data)}]\n`);
  };
  const track = event(-4200, 'playOneTrackInPlayingList', {
    track: { id: '123', name: '测试曲目', artists: [{ name: '测试歌手' }] },
  });
  const start = event(-4000, 'native播放资源load完成，开始播放', { songId: '123', songDuration: '210000' });
  return { now, event, initial: Buffer.concat([track, start]) };
}

const media = {
  app: 'cloudmusic.exe', title: '测试曲目', artist: '测试歌手',
  status: 'Playing', start: 0, end: 0, position: 0, canSeek: false,
};

async function fixture(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mimicat-elog-test-'));
  const file = path.join(dir, 'fixture.elog');
  try {
    await run(file);
  } finally {
    await fs.unlink(file).catch(() => {});
    await fs.rmdir(dir);
  }
}

test('opening a grid mid-track restores progress from existing playback events', async () => {
  await fixture(async (file) => {
    const { now, initial } = playbackEvents();
    await fs.writeFile(file, Buffer.concat([encode('ignored content\n'.repeat(7000)), initial]));
    const read = createNetEaseTimelineReader(file);
    const state = withNetEaseTimeline(media, await read(), now);
    assert.equal(state.neteaseId, '123');
    assert.equal(state.end, 210);
    assert.equal(state.canSeek, false);
    assert.equal(Math.round(playbackPosition(state, now)), 4);
  });
});

test('appended seek events jump immediately and pause and resume keep the same position', async () => {
  await fixture(async (file) => {
    const { now, event, initial } = playbackEvents();
    await fs.writeFile(file, initial);
    const read = createNetEaseTimelineReader(file);
    const before = await read();
    const seek = event(-2500, 'setPlayingPosition', 95.25);
    await fs.appendFile(file, seek.subarray(0, seek.length - 5));
    assert.equal(await read(), before);
    await fs.appendFile(file, seek.subarray(seek.length - 5));
    const sought = await read();
    assert.equal(sought.position, 95.25);
    assert.equal(playbackPosition(withNetEaseTimeline(media, sought, sought.at), sought.at), 95.25);
    await fs.appendFile(file, event(-1500, 'native播放state', 2));
    const paused = withNetEaseTimeline(media, await read(), now);
    assert.equal(paused.status, 'Paused');
    assert.equal(playbackPosition(paused, now), 96.25);
    await fs.appendFile(file, Buffer.concat([
      event(-1000, 'setPlayingPosition', 17),
      event(-500, 'native播放state', 1),
    ]));
    const resumed = withNetEaseTimeline(media, await read(), now);
    assert.equal(resumed.status, 'Playing');
    assert.equal(Math.round(playbackPosition(resumed, now + 500)), 18);
  });
});

test('a mismatched track, native timeline, or cleared log leaves the Windows session in charge', async () => {
  await fixture(async (file) => {
    const { now, initial } = playbackEvents();
    await fs.writeFile(file, initial);
    const read = createNetEaseTimelineReader(file);
    const snapshot = await read();
    const differentSong = { ...media, title: '其他歌曲' };
    const nativeTimeline = { ...media, end: 200, position: 24 };
    assert.equal(withNetEaseTimeline(differentSong, snapshot, now), differentSong);
    assert.equal(withNetEaseTimeline(nativeTimeline, snapshot, now), nativeTimeline);
    await fs.truncate(file, 0);
    assert.equal(await read(), null);
  });
});
