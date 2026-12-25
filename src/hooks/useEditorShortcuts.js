import { useEffect, useRef } from 'react';

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// Inputs without free typing (e.g. a slider right after dragging it) keep global shortcuts.
const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'color', 'button', 'file']);

function isTextInput(target) {
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT') return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * Global shortcuts: Ctrl/Cmd+Z / Shift+Z / Y (undo/redo), Ctrl/Cmd+S (export),
 * Ctrl/Cmd+O (open), [ and ] (brush size), hold \ (compare), arrows and Delete
 * (the chosen layer), and pasting images.
 */
export function useEditorShortcuts(handlers) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.target instanceof Element && e.target.closest('dialog[open]')) return;
      const h = handlersRef.current;
      const inInput = isTextInput(e.target);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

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
      } else if (!inInput && e.key === '\\') {
        h.onCompare(true);
      } else if (!mod && !e.altKey && ARROWS[e.key] && !(e.target instanceof HTMLInputElement) && !inInput) {
        const step = e.shiftKey ? 10 : 1;
        if (h.onNudgeLayer(...ARROWS[e.key].map((side) => side * step))) e.preventDefault();
      } else if (!mod && !inInput && (e.key === 'Delete' || e.key === 'Backspace')) {
        if (!e.repeat && h.onDeleteLayer()) e.preventDefault();
      }
    };
    const onKeyUp = (e) => {
      if (ARROWS[e.key]) handlersRef.current.onNudged();
      if (e.key === '\\') handlersRef.current.onCompare(false);
    };
    const onPaste = (e) => {
      if (e.target instanceof Element && e.target.closest('dialog[open]')) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        handlersRef.current.onPasteFiles(files);
      }
    };
    const onBlur = () => handlersRef.current.onCompare(false); // the keyup would never arrive
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('paste', onPaste);
    };
  }, []);
}
