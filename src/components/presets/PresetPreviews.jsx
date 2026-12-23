import { memo } from 'react';

/** Imperative thumbnails avoid React updates and stage rendering while jobs finish. */
export const PresetPreviewCanvas = memo(function PresetPreviewCanvas({ id }) {
  return <canvas data-preset-preview={id} width="1" height="1" aria-hidden="true" className="w-full h-14 object-cover object-[50%_35%] block bg-[#151618]" />;
});

