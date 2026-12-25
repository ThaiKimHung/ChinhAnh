import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { makeDng } from '../e2e/rawFixture.js';
import { regionCount } from '../src/engine/rawDecode.js';
import { decodeInRegions, splitRegions, SRGB_GAMMA } from '../src/engine/rawRegions.js';

const dist = new URL('../node_modules/libraw-wasm/dist/', import.meta.url);
const { default: init } = await import(new URL('libraw.js', dist));
const wasmBinary = readFileSync(new URL('libraw.wasm', dist));
const XTRANS = 'GBGGRGRGRBGBGBGGRGGRGGBGBGBRGRGRGGBG';

function open(dng, options, { LibRaw }) {
  const decoder = new LibRaw();
  decoder.open(new Uint8Array(dng), { useCameraWb: true, outputColor: 1, outputBps: 16, gamm: SRGB_GAMMA, ...options });
  return decoder;
}

async function decode(dng, options) {
  const decoder = open(dng, options, await init({ wasmBinary, printErr() {} }));
  return { ...decoder.imageData(), maximum: decoder.metadata(true).color_data.maximum };
}

// What the worker does, with the threads taking turns.
async function inRegions(dng, count, change = part => part) {
  const meta = open(dng, {}, await init({ wasmBinary })).metadata(true);
  const parts = [];
  const result = await decodeInRegions(meta, count, async options => {
    const part = await decode(dng, options);
    parts.push({ options, maximum: part.maximum });
    return change(part, options);
  });
  return { result, parts };
}

function textured(options) {
  const dng = makeDng({ pattern: XTRANS, ...options });
  let seed = 7;
  for (let i = 4096; i < dng.length; i += 2) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    dng.writeUInt16LE(Math.min(60000, dng.readUInt16LE(i) + (seed >> 16) % 9000), i);
  }
  return dng;
}

function assertSamePixels(actual, expected) {
  assert.deepEqual([actual.width, actual.height], [expected.width, expected.height]);
  // LibRaw turns a sample exactly at the white level into 0. The regions keep it white.
  const wrong = expected.data.findIndex((value, i) => actual.data[i] !== value && !(value === 0 && actual.data[i] === 65535));
  assert.equal(wrong, -1);
}

test('regions of an X-Trans photo join into the pixels of a whole decode in every orientation', async () => {
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    // Wide enough for a cut in one direction only, so that turned sides cannot go unnoticed.
    const dng = textured({ width: 2060, height: 520, orientation });
    const { result, parts } = await inRegions(dng, 4);
    assert.equal(parts.length, 3, 'the white level and two regions');
    assert.ok(parts[0].maximum < 65535, 'the brightest sample sets the white level');
    assertSamePixels(result, await decode(dng));
  }
});

test('a portrait photo cut in both directions keeps its pixels', async () => {
  const dng = textured({ width: 2050, height: 2001, orientation: 6 });
  const { result, parts } = await inRegions(dng, 4);
  assert.equal(parts.length, 5);
  assertSamePixels(result, await decode(dng));
});

test('a region of another size than asked is an error, not a damaged photo', async () => {
  const dng = textured({ width: 2060, height: 700 });
  await assert.rejects(inRegions(dng, 2, (part, options) => options.cropbox ? { data: part.data.subarray(3) } : part), /differently/);
});

test('a photo that has to be decoded whole is left alone', async () => {
  const decodePart = () => assert.fail('nothing to decode');
  const meta = { iwidth: 6246, iheight: 4170, flip: 0, filters: 9, pixel_aspect: 1, color_data: { cam_mul: [512, 302, 710, 0] } };
  for (const change of [{ filters: 0x94949494 }, { pixel_aspect: 2 }, { color_data: { cam_mul: [0, 0, 0, 0] } }, { iwidth: 1900, iheight: 1900 }]) {
    assert.equal(await decodeInRegions({ ...meta, ...change }, 6, decodePart), null);
  }
});

test('regions cover each pixel once, on the decoder\'s grid, up to the largest photo', () => {
  for (const [width, height] of [[6246, 4170], [4170, 6246], [7752, 5178], [2000, 1999], [512, 3487], [3488, 3489], [16384, 3900]]) {
    for (const count of [1, 2, 3, 4, 5, 6]) {
      const regions = splitRegions(width, height, count);
      assert.ok(regions.length <= count);
      let area = 0;
      for (const { crop: [x, y, w, h], keep: [left, top, right, bottom] } of regions) {
        assert.ok(x % 1488 === 0 && y % 1488 === 0 && w >= 512 && h >= 512 && x + w <= width && y + h <= height);
        for (const [start, end, from, to, size] of [[x, x + w, left, right, width], [y, y + h, top, bottom, height]]) {
          assert.ok(from < to && (start === 0 ? from === 0 : from - start === 32) && (end === size ? to === size : end - to === 32));
        }
        area += (right - left) * (bottom - top);
      }
      assert.equal(area, width * height);
    }
  }
});

test('phones, small memories and few cores decode the photo whole', () => {
  assert.equal(regionCount({ cores: 8, finePointer: true }), 6);
  assert.equal(regionCount({ cores: 6, finePointer: true, deviceMemory: 8 }), 4);
  assert.equal(regionCount({ cores: 8, finePointer: true, deviceMemory: 4 }), 1);
  assert.equal(regionCount({ cores: 8, finePointer: false }), 1);
  assert.equal(regionCount({ cores: 2, finePointer: true }), 1);
  assert.equal(regionCount({ finePointer: true }), 1);
});
