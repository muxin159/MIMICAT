import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutCatPanel, layoutPopup } from '../src/popup-layout.js';

const items = [
  { key: 'create', children: ['box', 'note', 'music', 'calendar'].map((key) => ({ key })) },
  { key: 'sep', divider: true },
  { key: 'sort', children: ['name', 'time', 'kind'].map((key) => ({ key })) },
];

function absolute(layout, rect) {
  return { ...rect, x: rect.x + layout.bounds.x, y: rect.y + layout.bounds.y };
}

function assertInside(area, rect) {
  assert.ok(rect.x >= area.x && rect.x + rect.width <= area.x + area.width);
  assert.ok(rect.y >= area.y && rect.y + rect.height <= area.y + area.height);
}

test('cat workspace uses the available side and stays on the cat display after resizing', () => {
  const area = { x: -1920, y: -80, width: 1920, height: 1040 };
  for (const width of [520, 640, 900]) {
    for (const height of [220, 620, 1000]) {
      const cat = { x: -1900, y: -60, width: 160, height: 40 };
      const right = layoutCatPanel(area, cat, width, height);
      assert.equal(right.x, cat.x + cat.width + 22);
      assertInside(area, { ...right, width, height });
      const moved = { ...cat, x: -190, y: 910 };
      const left = layoutCatPanel(area, moved, width, height);
      assert.equal(left.x + width, moved.x - 22);
      assertInside(area, { ...left, width, height });
    }
  }
});

test('cat workspace switches above and below when neither side fits', () => {
  const area = { x: 1920, y: 40, width: 1024, height: 768 };
  for (const y of [54, 430, 720]) {
    const cat = { x: 2350, y, width: 166, height: 40 };
    const rect = layoutCatPanel(area, cat, 640, 240);
    assertInside(area, { ...rect, width: 640, height: 240 });
    assert.ok(rect.y >= cat.y + cat.height + 22 || rect.y + 240 <= cat.y - 22);
    assertInside(area, { ...layoutCatPanel(area, cat, 900, 728), width: 900, height: 728 });
  }
});

test('near the left edge the submenu sits flush on the right', () => {
  const area = { x: 0, y: 0, width: 1366, height: 768 };
  const layout = layoutPopup(area, { x: 22, y: 310 }, items);
  assert.equal(layout.side, 'right');
  assert.equal(layout.children[0].x, layout.root.x + layout.root.width);
  assert.equal(absolute(layout, layout.root).x, 22);
  assertInside(area, layout.bounds);
});

test('with room on both sides the submenu prefers the right', () => {
  const area = { x: 0, y: 0, width: 1366, height: 768 };
  const layout = layoutPopup(area, { x: 700, y: 310 }, items);
  assert.equal(layout.side, 'right');
  assert.equal(layout.children[0].x, layout.root.x + layout.root.width);
  assert.equal(absolute(layout, layout.root).x, 700);
  assertInside(area, layout.bounds);
});

test('bottom-right corner of a display above and left of the primary monitor', () => {
  const area = { x: -1440, y: -960, width: 1440, height: 900 };
  const layout = layoutPopup(area, { x: -1, y: -61 }, items);
  assert.equal(layout.side, 'left');
  assertInside(area, layout.bounds);
  assertInside(area, absolute(layout, layout.children[2]));
});

test('both panels remain inside a narrow work area', () => {
  const area = { x: 0, y: 58, width: 290, height: 192 };
  const layout = layoutPopup(area, { x: 105, y: 238 }, items);
  assert.equal(layout.side, 'left');
  assert.equal(layout.children[2].x + layout.children[2].width, layout.root.x);
  assertInside(area, layout.bounds);
});
