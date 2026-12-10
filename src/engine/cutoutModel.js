// AI cutout (@imgly/background-removal, loaded on first use).

const RAW = 'image/x-rgba8';

/** Per-pixel opacity (Uint8ClampedArray) of the people in an RGBA photo. */
export async function cutoutAlpha({ data, width, height }, onProgress) {
  const { removeBackground } = await import('@imgly/background-removal');
  const photo = new Blob([data], { type: `${RAW};width=${width};height=${height}` });
  const result = await removeBackground(photo, {
    progress: (_key, current, total) => onProgress(current, total),
    output: { format: RAW },
  });
  const pixels = new Uint8Array(await result.arrayBuffer());
  const alpha = new Uint8ClampedArray(width * height);
  for (let p = 0, i = 3; p < alpha.length; p++, i += 4) alpha[p] = pixels[i];
  return alpha;
}
