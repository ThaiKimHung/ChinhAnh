import { useEffect, useRef } from 'react';
import { droppedFiles } from '../engine/droppedFiles.js';

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// Keys that change a range input; other keys (Tab, Ctrl+Z...) must not add history steps.
export const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

// Inputs without free typing (e.g. a slider right after dragging it) keep global shortcuts.
const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'color', 'button', 'file']);

function isTextInput(target) {
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT') return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * Global shortcuts: Ctrl/Cmd+Z / Shift+Z / Y (undo/redo), Ctrl/Cmd+S (export),
 * Ctrl/Cmd+O (open), [ and ] (brush size), hold \ (compare), comma and full stop
 * (previous and next photo), arrows and Delete (the chosen layer), and pasting
 * or dropping files.
 */
export function useEditorShortcuts(handlers) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    // Also when nothing in the dialog has the focus: the keys then arrive at the page.
    const inDialog = () => document.querySelector('dialog[open]');
    // The moves of one key hold become one undo step, before anything else happens.
    const finishNudge = () => handlersRef.current.onNudged();
    // Pointers and slider keys that are down: their edit gets its undo step only once they are let go.
    const held = new Set();
    const onPointerDown = (e) => {
      finishNudge();
      // The menu of a right click, or on macOS of a click with Ctrl, may swallow its release.
      if (e.button === 0 && !e.ctrlKey) held.add(e.pointerId);
    };
    const onPointerEnd = (e) => held.delete(e.pointerId);
    const onKeyDown = (e) => {
      if (!ARROWS[e.key]) finishNudge();
      if (inDialog()) return;
      const h = handlersRef.current;
      const inInput = isTextInput(e.target);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const stepsImage = e.key === ',' || e.key === '.';
      // A colour becomes an undo step when its field is left.
      if ((mod || stepsImage) && e.target.type === 'color') e.target.blur();
      if (!mod && RANGE_KEYS.has(e.key) && e.target.type === 'range') held.add(e.key);

      if (!inInput && mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) h.onRedo();
        else h.onUndo();
      } else if (!inInput && mod && key === 'y') {
        e.preventDefault();
        h.onRedo();
      } else if (mod && key === 's') {
        e.preventDefault();
        h.onExport();
      } else if (mod && key === 'o') {
        e.preventDefault();
        h.onOpenFile();
      } else if (!inInput && e.key === '[') {
        h.onBrushSize(-6);
      } else if (!inInput && e.key === ']') {
        h.onBrushSize(6);
      } else if (!inInput && !mod && stepsImage) {
        if (!e.repeat && !held.size) h.onStepImage(e.key === '.' ? 1 : -1);
      } else if (!inInput && e.key === '\\') {
        h.onCompare(true);
      } else if (mod || e.altKey || inInput || e.target instanceof HTMLInputElement) {
        // A slider or a checkbox keeps its own keys.
      } else if (ARROWS[e.key]) {
        const step = e.shiftKey ? 10 : 1;
        if (h.onNudgeLayer(...ARROWS[e.key].map((side) => side * step))) e.preventDefault();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!e.repeat && h.onDeleteLayer()) e.preventDefault();
      }
    };
    const onKeyUp = (e) => {
      held.delete(e.key);
      // macOS never reports the release of a key let go while Cmd is down.
      if (e.key === 'Meta') RANGE_KEYS.forEach((key) => held.delete(key));
      if (ARROWS[e.key]) finishNudge();
      if (e.key === '\\') handlersRef.current.onCompare(false);
    };
    const onPaste = (e) => {
      if (inDialog()) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const item of items) {
        if (item.kind === 'file') { // a RAW file has no type
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        handlersRef.current.onAddFiles(files);
      }
    };
    // Anywhere in the window, or Chrome would open the file in place of the app.
    const onDrag = (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (inDialog()) e.dataTransfer.dropEffect = 'none';
      else if (e.type === 'drop') void droppedFiles(e.dataTransfer).then((files) => handlersRef.current.onAddFiles(files));
    };
    const onBlur = () => { // the keyup would never arrive
      handlersRef.current.onCompare(false);
      finishNudge();
      held.clear();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onDrag);
    window.addEventListener('drop', onDrag);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragover', onDrag);
      window.removeEventListener('drop', onDrag);
    };
  }, []);
}
