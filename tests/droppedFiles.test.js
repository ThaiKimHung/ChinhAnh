import test from 'node:test';
import assert from 'node:assert/strict';
import { droppedFiles } from '../src/engine/droppedFiles.js';

const entry = name => ({ name, isFile: true, file: (done, fail) => name.startsWith('locked') ? fail(new Error()) : done({ name }) });
const folder = (names, fails) => ({
  isDirectory: true,
  createReader() {
    const parts = [names.slice(0, 2).map(entry), names.slice(2).map(entry), []];
    return { readEntries: (done, fail) => fails ? fail(new Error('locked')) : done(parts.shift()) };
  },
});
const item = (name, webkitEntry) => ({ kind: 'file', getAsFile: () => ({ name }), webkitGetAsEntry: () => webkitEntry });
const names = async items => (await droppedFiles({ items })).map(file => file.name);

test('dropped folders give their files by name, single files keep their order', async () => {
  assert.deepEqual(await names([item('z.jpg', null), { kind: 'string' }, item('Chuyến đi', folder(['IMG_10.jpg', '.DS_Store', 'IMG_2.jpg', 'locked.jpg', 'IMG_1.jpg'])), item('a.jpg', entry('a.jpg'))]),
    ['z.jpg', 'IMG_1.jpg', 'IMG_2.jpg', 'IMG_10.jpg', 'a.jpg']);
});

test('a folder that is empty or cannot be read is handed on, so that it is named as no photo', async () => {
  assert.deepEqual(await names([item('Trống', folder([])), item('Khóa', folder(['a.jpg'], true))]), ['Trống', 'Khóa']);
});
