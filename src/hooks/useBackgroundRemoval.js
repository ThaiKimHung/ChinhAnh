import { useCallback, useRef, useState } from 'react';
import { detectCutout } from '../engine/cutoutJob';

/**
 * AI background removal (@imgly/background-removal) on the current pixels, so
 * liquify and erase edits stay aligned with the cutout. `onMask(alpha)` gets
 * the per-pixel alpha (Uint8ClampedArray, width × height) when it finishes for
 * the photo that is still open.
 */
export function useBackgroundRemoval({ workDataRef, imageJobs, onMask, onError }) {
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState('');
  const jobRef = useRef(null);

  const run = useCallback(async () => {
    if (!workDataRef.current || jobRef.current) return;
    const job = imageJobs.start();
    jobRef.current = job;
    setProcessing(true);
    setProgress('Đang tải AI...');
    onError('');
    try {
      const alpha = await detectCutout(workDataRef.current, (current, total) => {
        if (imageJobs.isCurrent(job) && total > 0) setProgress(`${Math.min(100, Math.round((current / total) * 100))}%`);
      });
      if (!imageJobs.isCurrent(job)) return;
      onMask(alpha);
    } catch (err) {
      if (imageJobs.isCurrent(job)) {
        console.error('AI BG Removal failed:', err);
        onError('Không thể tách nền. Hãy kiểm tra kết nối mạng để tải mô hình AI rồi thử lại.');
      }
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setProcessing(false);
        setProgress('');
      }
    }
  }, [imageJobs, onError, onMask, workDataRef]);

  /** Call when another photo is shown: a running job keeps going for the previous one. */
  const noteImageSwitch = useCallback(() => {
    setProgress(jobRef.current ? 'Đang hoàn tất ảnh trước…' : '');
  }, []);

  return { processing, progress, run, noteImageSwitch };
}
