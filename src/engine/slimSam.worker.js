import * as ort from 'onnxruntime-web/webgpu';
import { modelBytes } from './modelFile.js';
import { SAM_SIZE, chooseMask, samInputSize, samMask, samTensor } from './slimSam.js';

// SlimSAM-77 (Apache 2.0) with 16-bit weights. Pinned to one version and checked.
const BASE = 'https://huggingface.co/Xenova/slimsam-77-uniform/resolve/5850ab45f587c112167512ffef949107115e26a0/onnx/';
const ENCODER = {
  url: `${BASE}vision_encoder_fp16.onnx`,
  sha256: '11aaeb49c75e7b3f4cbf8a32c2c819406520c6b3affb4068ff474b2240c8aa38',
  bytes: 12_170_657,
};
const DECODER = {
  url: `${BASE}prompt_encoder_mask_decoder_fp16.onnx`,
  sha256: 'df24d49a6f1a5dc0dbbecd84ca0fff9f14c76e63b81fd35c2b92c1321b007f71',
  bytes: 8_550_118,
};

let sessions; // the promise of { encoder, decoder }
let picture = null; // { key, width, height, input, embeddings } of the last photo
let warm = false; // the decoder has run once
let queue = Promise.resolve(); // the model does one thing at a time

const busy = () => self.postMessage({ type: 'busy' }); // still at it: nothing has hung

async function load() {
  ort.env.wasm.numThreads = 1; // the graphics card does the work
  ort.env.logLevel = 'error';
  const total = ENCODER.bytes + DECODER.bytes;
  const files = [];
  let before = 0;
  for (const model of [ENCODER, DECODER]) {
    const onProgress = (part) => self.postMessage({ type: 'progress', part: (before + part * model.bytes) / total });
    files.push(await modelBytes(model, onProgress).catch((error) => {
      throw Object.assign(error, { download: true });
    }));
    before += model.bytes;
  }
  busy();
  const options = { executionProviders: ['webgpu'] };
  const encoder = await ort.InferenceSession.create(files[0], options);
  busy();
  const decoder = await ort.InferenceSession.create(files[1], options);
  self.postMessage({ type: 'loaded' });
  return { encoder, decoder };
}

/** What the encoder makes of the photo: the slow part, done once per picture. */
async function encode(encoder, { data, width, height }) {
  const input = samInputSize(width, height);
  const photo = new OffscreenCanvas(width, height);
  photo.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer), width, height), 0, 0);
  const resized = new OffscreenCanvas(input.width, input.height).getContext('2d', { willReadFrequently: true });
  resized.imageSmoothingQuality = 'high';
  resized.drawImage(photo, 0, 0, input.width, input.height);
  const pixels = samTensor(resized.getImageData(0, 0, input.width, input.height).data, input.width, input.height);
  const embeddings = await encoder.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, SAM_SIZE, SAM_SIZE]) });
  return { width, height, input, embeddings };
}

/** The mask for one tap; x and y are fractions of the photo. */
async function decode(decoder, { width, height, input, embeddings }, { x, y }) {
  const output = await decoder.run({
    input_points: new ort.Tensor('float32', new Float32Array([x * input.width, y * input.height]), [1, 1, 1, 2]),
    input_labels: new ort.Tensor('int64', new BigInt64Array([1n]), [1, 1, 1]), // 1: part of the object
    ...embeddings,
  });
  try {
    const logits = output.pred_masks.data;
    return samMask(logits, chooseMask(logits, output.iou_scores.data, input), width, height, input);
  } finally {
    Object.values(output).forEach((tensor) => tensor.dispose());
  }
}

function forgetPicture() {
  if (picture) Object.values(picture.embeddings).forEach((tensor) => tensor.dispose());
  picture = null;
}

/** { id, key, image?, point? }: takes in the picture when it comes along; with a point, selects. */
async function handle({ id, key, image, point }) {
  try {
    sessions ??= load();
    const { encoder, decoder } = await sessions;
    if (image) {
      forgetPicture();
      picture = { key, ...await encode(encoder, image) };
      busy();
    }
    if (picture?.key !== key) throw new Error('the picture was not sent');
    if (point) {
      const mask = await decode(decoder, picture, point);
      self.postMessage({ type: 'done', id, mask }, [mask.buffer]);
    } else {
      // Nobody has tapped yet: get the decoder's slow first run over with.
      if (!warm) await decode(decoder, picture, { x: 0.5, y: 0.5 });
      self.postMessage({ type: 'ready', id });
    }
    warm = true;
  } catch (error) {
    self.postMessage({ type: 'error', id, message: String(error?.message ?? error), download: !!error?.download });
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
