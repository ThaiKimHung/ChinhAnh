import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explainError } from '../src/engine/errorMessage.js';

test('only messages of the app are shown, the original error stays as the cause', t => {
  const log = t.mock.method(console, 'error', () => {});
  const own = new Error('Ảnh quá lớn.');
  assert.equal(explainError(own, 'Không thể xuất ảnh.'), own);
  assert.equal(log.mock.callCount(), 0);
  for (const error of [new TypeError("Cannot read properties of null (reading 'fillRect')"), new DOMException('The object is “invalid”.', 'InvalidStateError'), undefined]) {
    const shown = explainError(error, 'Không thể xuất ảnh.');
    assert.equal(shown.message, 'Không thể xuất ảnh.');
    assert.equal(shown.cause, error);
  }
  assert.equal(log.mock.callCount(), 3);
});

test('a part of the app that could not be fetched is not blamed on the file', t => {
  t.mock.method(console, 'error', () => {});
  const error = new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/heic-to-1.js');
  assert.match(explainError(error, 'Không đọc được ảnh HEIC.').message, /kiểm tra kết nối/);
});
