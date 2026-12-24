import { decodeRaw } from './rawDecode.js';
import { createLayer, prepareLayers } from './layers.js';
import { createBlankCanvas } from './canvasUtils.js';
import { createFilter } from './smartFilters.js';

export async function rawSource(file, { highDepth = false } = {}) {
  const developed = await decodeRaw(file, { highDepth });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(highDepth ? { source: reader.result, highDepth: developed.highDepth } : reader.result);
    reader.onerror = () => reject(new Error('Không đọc được ảnh sau khi giải mã RAW.'));
    reader.readAsDataURL(highDepth ? developed.preview : developed);
  });
}

export async function rawLayer(file) {
  return createLayer('photo', {
    name: file.name, rawName: file.name, smartFile: file, ...await rawSource(file, { highDepth: true }),
    fit: 'contain', smartFilters: {
      enabled: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true,
      validAtPosition: true, list: [{ ...createFilter('camera raw'), fromRaw: true }],
    },
  });
}

export async function openRawDocument(file) {
  const layer = await rawLayer(file);
  layer.width = layer.height = 100;
  const [{ width, height }] = await prepareLayers([layer]);
  const canvas = createBlankCanvas(width, height);
  try {
    const base = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!base) throw new Error('Không đủ bộ nhớ để tạo trang ảnh RAW.');
    return { base, layers: [layer], warnings: [] };
  } finally {
    canvas.width = 0;
  }
}
