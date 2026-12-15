import test from 'node:test';
import assert from 'node:assert/strict';
import { surfaceResizeGeometry } from '../src/resize-geometry.js';

function scene(edges, targets) {
  return {
    bounds: { x: 100, y: 100, width: 300, height: 200 },
    canvas: { x: 0, y: 0, width: 1920, height: 1080 },
    targets: targets ?? [
      { x: 500, y: 400, width: 300, height: 200 },
      { x: 0, y: 0, width: 1920, height: 1080 },
    ],
    origin: { x: 400, y: 300 },
    snapped: new Map(),
    edges,
  };
}

const east = { axis: 'x', size: 'width', direction: 1, minimum: 240 };
const west = { axis: 'x', size: 'width', direction: -1, minimum: 240 };
const south = { axis: 'y', size: 'height', direction: 1, minimum: 180 };
const north = { axis: 'y', size: 'height', direction: -1, minimum: 180 };

test('east edge snaps to the next window left edge', () => {
  const { rect, guides } = surfaceResizeGeometry(scene([east]), { x: 502, y: 300 });
  assert.equal(rect.width, 400);
  assert.equal(rect.x, 100);
  assert.deepEqual(guides, [{ axis: 'x', value: 500 }]);
});

test('corner resize snaps both axes and draws both guides', () => {
  const { rect, guides } = surfaceResizeGeometry(scene([east, south]), { x: 502, y: 402 });
  assert.equal(rect.width, 400);
  assert.equal(rect.height, 300);
  assert.deepEqual(guides, [{ axis: 'x', value: 500 }, { axis: 'y', value: 400 }]);
});

test('west/north edges move the origin while snapping', () => {
  const targets = [
    { x: 50, y: 60, width: 300, height: 200 },
    { x: 0, y: 0, width: 1920, height: 1080 },
  ];
  const resize = scene([west, north], targets);
  resize.origin = { x: 100, y: 100 };
  const { rect, guides } = surfaceResizeGeometry(resize, { x: 52, y: 62 });
  assert.equal(rect.x, 50);
  assert.equal(rect.y, 60);
  assert.equal(rect.width, 350);
  assert.equal(rect.height, 240);
  assert.deepEqual(guides, [{ axis: 'x', value: 50 }, { axis: 'y', value: 60 }]);
});

test('no snap outside the 3px threshold', () => {
  const { rect, guides } = surfaceResizeGeometry(scene([east]), { x: 450, y: 300 });
  assert.equal(rect.width, 350);
  assert.deepEqual(guides, []);
});

test('minimum size is enforced even without a snap', () => {
  const { rect } = surfaceResizeGeometry(scene([east]), { x: -1000, y: 300 });
  assert.equal(rect.width, 240);
});

test('holding a snap is stable while the cursor keeps moving a little', () => {
  const resize = scene([east]);
  const first = surfaceResizeGeometry(resize, { x: 502, y: 300 });
  const second = surfaceResizeGeometry(resize, { x: 505, y: 300 });
  assert.equal(first.rect.width, 400);
  assert.equal(second.rect.width, 400);
});
