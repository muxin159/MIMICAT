import test from 'node:test';
import assert from 'node:assert/strict';
import { shellKindFromName } from '../src/native-shell.js';

const profile = 'C:\\Users\\ExampleUser';

test('This PC CLSID maps to a virtual system icon', () => {
  assert.equal(shellKindFromName('::{20D04FE0-3AEA-1069-A2D8-08002B30309D}', profile), 'thispc');
});

test('Network and Control Panel CLSIDs map, including a trailing NUL', () => {
  assert.equal(shellKindFromName('::{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}', profile), 'network');
  assert.equal(shellKindFromName('::{26EE0668-A00A-44D7-9371-BEB064C98683}\0', profile), 'controlpanel');
});

test('Recycle Bin and user-folder CLSIDs map', () => {
  assert.equal(shellKindFromName('::{645FF040-5081-101B-9F08-00AA002F954E}', profile), 'recyclebin');
  assert.equal(shellKindFromName('::{59031A47-3F72-44A7-89C5-5595FE6B30EE}', profile), 'user');
});

test('CLSIDs are case-insensitive', () => {
  assert.equal(shellKindFromName('::{20d04fe0-3aea-1069-a2d8-08002b30309d}', profile), 'thispc');
});

test('the user profile path is the user-folder virtual item', () => {
  assert.equal(shellKindFromName(profile, profile), 'user');
  assert.equal(shellKindFromName('C:\\Users\\SomeoneElse', profile), '');
});

test('unknown shell items are ignored', () => {
  assert.equal(shellKindFromName('::{00000000-0000-0000-0000-000000000000}', profile), '');
  assert.equal(shellKindFromName('', profile), '');
});
