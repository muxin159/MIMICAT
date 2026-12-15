import test from 'node:test';
import assert from 'node:assert/strict';
import { desiredShellKinds, syncShellIcons } from '../src/desktop-icons.js';

function fakeAdapter(original = {}) {
  const state = { hidden: {}, reads: 0, restores: [] };
  return {
    state,
    read(kind) {
      state.reads += 1;
      return original[kind] ?? { new: false, classic: false };
    },
    hide(kind) { state.hidden[kind] = true; },
    restore(kind, value) { state.hidden[kind] = value.new === true; state.restores.push([kind, value]); },
    refresh() {},
  };
}

test('system icons in boxes hide their desktop originals once', () => {
  const adapter = fakeAdapter();
  const boxes = [{ virtuals: [{ kind: 'thispc' }, { kind: 'network' }] }];
  const first = syncShellIcons({ boxes, managed: {}, adapter });
  assert.deepEqual([...desiredShellKinds(boxes)].sort(), ['network', 'thispc']);
  assert.equal(adapter.state.hidden.thispc, true);
  assert.equal(adapter.state.reads, 2);
  assert.deepEqual(Object.keys(first.managed).sort(), ['network', 'thispc']);

  const second = syncShellIcons({ boxes, managed: first.managed, adapter });
  assert.equal(second.changed, false);
  assert.equal(adapter.state.reads, 2, 'already managed icons are not re-read');
});

test('a shared icon is hidden once across boxes and restored only when the last box removes it', () => {
  const adapter = fakeAdapter();
  const first = syncShellIcons({ boxes: [{ virtuals: [{ kind: 'thispc' }] }, { virtuals: [{ kind: 'thispc' }] }], managed: {}, adapter });
  assert.deepEqual(Object.keys(first.managed), ['thispc']);
  const second = syncShellIcons({ boxes: [{ virtuals: [{ kind: 'thispc' }] }], managed: first.managed, adapter });
  assert.equal(adaptorHidden(adapter), true);
  const third = syncShellIcons({ boxes: [], managed: second.managed, adapter });
  assert.deepEqual(third.managed, {});
  assert.equal(adaptorHidden(adapter), false);
  assert.equal(adapter.state.restores.length, 1);
});

test('an icon the user had already hidden stays hidden after removal', () => {
  const adapter = fakeAdapter({ recyclebin: { new: true, classic: true } });
  const first = syncShellIcons({ boxes: [{ virtuals: [{ kind: 'recyclebin' }] }], managed: {}, adapter });
  const second = syncShellIcons({ boxes: [], managed: first.managed, adapter });
  assert.deepEqual(second.managed, {});
  assert.equal(adapter.state.hidden.recyclebin, true);
});

test('disabling the feature restores managed originals', () => {
  const adapter = fakeAdapter();
  const first = syncShellIcons({ boxes: [{ virtuals: [{ kind: 'controlpanel' }] }], managed: {}, adapter });
  const second = syncShellIcons({ boxes: [{ virtuals: [{ kind: 'controlpanel' }] }], managed: first.managed, adapter, enabled: false });
  assert.deepEqual(second.managed, {});
  assert.equal(adapter.state.hidden.controlpanel, false);
});

function adaptorHidden(adapter) {
  return adapter.state.hidden.thispc === true;
}
