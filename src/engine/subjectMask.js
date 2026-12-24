import { createBlankCanvas } from './canvasUtils.js';

/** The alpha of a cutout as the picture of a layer mask, for the subject or for everything else. */
export function subjectMaskPixels(alpha, background) {
  const data = new Uint8ClampedArray(alpha.length * 4);
  for (let p = 0; p < alpha.length; p++) data[p * 4 + 3] = background ? 255 - alpha[p] : alpha[p];
  return data;
}

export async function subjectMaskSource(alpha, width, height, background) {
  const canvas = createBlankCanvas(width, height);
  try {
    canvas.getContext('2d').putImageData(new ImageData(subjectMaskPixels(alpha, background), width, height), 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Không đủ bộ nhớ để tạo mặt nạ.');
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } finally {
    canvas.width = 0;
  }
}
