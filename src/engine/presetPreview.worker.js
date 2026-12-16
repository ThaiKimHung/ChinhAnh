import { renderPresetPreview } from './presetPreview.js';

let source;
self.onmessage = ({ data }) => {
  if (data.type === 'source') {
    source = data.source;
    return;
  }
  try {
    const result = renderPresetPreview(source, data.values);
    self.postMessage({ id: data.id, result }, [result.data.buffer]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error?.message ?? error) });
  }
};
