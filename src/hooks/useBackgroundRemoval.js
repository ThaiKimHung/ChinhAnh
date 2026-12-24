import { useCallback, useRef, useState } from 'react';
import { detectCutout } from '../engine/cutoutJob';
import { explainError } from '../engine/errorMessage';
import { getImageRevision } from '../engine/skinMask';

/**
 * AI background removal (@imgly/background-removal) on the current pixels, so
 * liquify and erase edits stay aligned with the cutout. `onMask(alpha, job)`
 * gets the per-pixel alpha (Uint8ClampedArray, width × height) when it finishes,
 * even if another photo is open by then; `job` ({ id, source, revision }) says
 * which photo and pixels it was made from. `start(source, deliver)` does the same
 * for other pixels of the open photo.
 */
export function useBackgroundRemoval({ workDataRef, imageJobs, onMask, onError }) {
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState('');
  const jobRef = useRef(null);

  const start = useCallback(async (source, deliver) => {
    if (!source || jobRef.current) return;
    const job = { id: imageJobs.activeId, source, revision: getImageRevision(source) };
    const isOpen = () => imageJobs.activeId === job.id;
    jobRef.current = job;
    setProcessing(true);
    setProgress('Đang tải AI...');
    onError('');
    let alpha;
    try {
      alpha = await detectCutout(source, (current, total) => {
        if (isOpen() && total > 0) setProgress(`${Math.min(100, Math.round((current / total) * 100))}%`);
      });
      await deliver(alpha, job);
    } catch (err) {
      if (isOpen()) {
        console.error('AI BG Removal failed:', err);
        onError(alpha ? explainError(err, 'Không dùng được kết quả tách nền. Hãy thử lại.').message
          : 'Không thể tách nền. Hãy kiểm tra kết nối mạng để tải mô hình AI rồi thử lại.');
      }
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setProcessing(false);
        setProgress('');
      }
    }
  }, [imageJobs, onError]);
  const run = useCallback(() => start(workDataRef.current, onMask), [onMask, start, workDataRef]);

  /** Call when another photo is shown: a running job keeps going for the previous one. */
  const noteImageSwitch = useCallback(() => {
    setProgress(jobRef.current ? 'Đang hoàn tất ảnh trước…' : '');
  }, []);

  return { processing, progress, run, start, noteImageSwitch };
}
