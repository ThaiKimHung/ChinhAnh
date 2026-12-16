import { useEffect, useState } from 'react';
import { isInKeyboardFocusedButton } from './clickedButton';

/** Reports the element's size to `onResize({ width, height })` now and whenever it changes. */
export function useResizeReport(ref, onResize) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !onResize) return;
    const report = () => onResize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(report);
    observer.observe(el);
    report();
    return () => observer.disconnect();
  }, [ref, onResize]);
}

/** Whether Space does something of its own on the focused control (typing, pressing a button). */
function ownsSpace(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.closest('dialog[open], textarea, select')) return true;
  if (target.tagName === 'INPUT') return target.type !== 'range';
  return isInKeyboardFocusedButton(target);
}

/** Whether Space is held (hand tool). `onRelease` runs when it is let go. */
export function useSpaceHeld(onRelease) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let down = false;
    const release = () => {
      down = false;
      setHeld(false);
      onRelease?.();
    };
    const onKeyDown = (e) => {
      if (e.code !== 'Space' || ownsSpace(e.target)) return;
      e.preventDefault();
      down = true;
      setHeld(true);
    };
    const onKeyUp = (e) => {
      if (e.code !== 'Space' || !down) return;
      e.preventDefault();
      release();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    // keyup never arrives after switching windows, which would leave the hand tool stuck.
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    };
  }, [onRelease]);
  return held;
}
