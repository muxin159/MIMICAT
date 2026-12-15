import test from 'node:test';
import assert from 'node:assert/strict';
import { insertFileOrder } from '../src/saved-layout.js';

const A = '/box/a.txt';
const B = '/box/b.txt';
const C = '/box/c.txt';
const X = '/box/x.txt';
const Y = '/box/y.txt';

test('dropping between two files keeps the insertion point', () => {
  assert.deepEqual(insertFileOrder([A, B, C], [X, Y], 1), [A, X, Y, B, C]);
});

test('dropping before the first file inserts at the start', () => {
  assert.deepEqual(insertFileOrder([A, B], [X], 0), [X, A, B]);
});

test('dropping past the end appends', () => {
  assert.deepEqual(insertFileOrder([A, B], [X], 9), [A, B, X]);
  assert.deepEqual(insertFileOrder([A, B], [X], Number.NaN), [A, B, X]);
});

test('an empty target still receives the files', () => {
  assert.deepEqual(insertFileOrder([], [X, Y], 0), [X, Y]);
});
