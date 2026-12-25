import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/**
 * @imgly/background-removal always points onnxruntime at the WASM files on its
 * own CDN (ort.env.wasm.wasmPaths), so the ~24 MB copy that Vite emits from
 * onnxruntime-web is never requested. Drop it from the build output, except the
 * WebGPU build (.jsep), which the AI object removal (eraseAi.worker.js) uses.
 */
function dropUnusedOnnxWasm() {
  return {
    name: 'drop-unused-onnx-wasm',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) {
        if (/ort-wasm[\w.-]*\.wasm$/.test(name) && !name.includes('.jsep')) delete bundle[name];
      }
    },
  };
}

/**
 * A new version removes the files of the one before it from the server. So that a page which is
 * already open can still load its later parts, main.jsx has the browser fetch those named here while
 * it is idle; sw.js keeps them. Large libraries are left out: most keep their names from one version to the next.
 */
function prefetchLaterParts() {
  let base;
  return {
    name: 'prefetch-later-parts',
    apply: 'build',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      handler: (html, { bundle }) => [{ tag: 'meta', injectTo: 'head', attrs: { name: 'later-parts', content: Object.keys(bundle)
        .filter((name) => /\.(js|css)$/.test(name) && !/\/(ort|heic-to|vision)/.test(name) && !html.includes(name))
        .map((name) => base + name).join(' ') } }],
    },
  };
}

// Cross-origin isolation lets the AI cutout run WebAssembly on several threads.
// `credentialless` keeps cross-origin CDN files (model, WASM) loadable without
// those servers having to opt in. Production gets the same headers from sw.js.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

export default defineConfig({
  // Set BASE_PATH (e.g. "/ChinhAnh/") when the app is served from a sub-path such as GitHub Pages.
  base: process.env.BASE_PATH || '/',
  plugins: [react(), tailwindcss(), dropUnusedOnnxWasm(), prefetchLaterParts()],
  worker: { format: 'es', plugins: () => [dropUnusedOnnxWasm()] },
  // Saving a 16-bit PSD spends most of its time in zlib, which ag-psd gives no settings for.
  resolve: { alias: [{ find: /^pako$/, replacement: fileURLToPath(new URL('./src/engine/pako.js', import.meta.url)) }] },
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
});
