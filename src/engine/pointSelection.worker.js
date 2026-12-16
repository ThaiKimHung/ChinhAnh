import { POINT_SELECTION_MODEL, pointSelectionMask } from './pointSelectionPixels.js';

let segmenterPromise;

async function getSegmenter() {
  segmenterPromise ??= (async () => {
    // The ESM loader publishes ModuleFactory for MediaPipe's module-worker path.
    // Vite emits both assets under BASE_URL, including GitHub Pages subdirectories.
    const [{ InteractiveSegmenter }, { default: loader }, { default: binary }] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      import('@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'),
      import('@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'),
    ]);
    return InteractiveSegmenter.createFromOptions({
      wasmLoaderPath: new URL(loader, self.location.href).href,
      wasmBinaryPath: new URL(binary, self.location.href).href,
    }, {
      baseOptions: { modelAssetPath: POINT_SELECTION_MODEL, delegate: 'CPU' },
      // Supplying a canvas avoids MediaPipe's document fallback in worker contexts.
      canvas: new OffscreenCanvas(1, 1),
    });
  })();
  return segmenterPromise;
}

self.onmessage = async ({ data: { id, image, point, width, height } }) => {
  let mask;
  try {
    const segmenter = await getSegmenter();
    segmenter.setImage(image);
    mask = segmenter.segment([{ brushMode: 1, point: [point], isCompleted: true }]);
    const result = pointSelectionMask(mask.getAsFloat32Array(), mask.width, mask.height, width, height);
    self.postMessage({ type: 'done', id, mask: result }, [result.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', id, message: String(error?.message ?? error) });
  } finally {
    mask?.close();
  }
};
