import { useCallback, useEffect, useState } from 'react';
import { MAX_IMPORTED_PRESETS, parsePresetFile, serializePresetFile, validatePreset } from '../engine/presetLibrary.js';

const CUSTOM_PRESETS_KEY = 'lkmagic_custom_presets_v1';
const FAVORITES_KEY = 'lkmagic_favorite_presets_v1';

function presetId() {
  return `custom-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function loadSavedPresets() {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((preset) => {
      try { return [{ ...validatePreset(preset), id: typeof preset.id === 'string' && preset.id.startsWith('custom-') ? preset.id : presetId() }]; }
      catch { return []; }
    });
  } catch {
    return [];
  }
}

function loadFavorites() {
  try {
    const parsed = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function persist(presets, key = CUSTOM_PRESETS_KEY) {
  try {
    localStorage.setItem(key, JSON.stringify(presets));
  } catch {
    // Storage full or blocked: presets still work for this visit.
  }
}

/** User-saved color presets, kept in localStorage. */
export function useCustomPresets() {
  const [customPresets, setCustomPresets] = useState(loadSavedPresets);
  const [favorites, setFavorites] = useState(loadFavorites);

  // Each change writes the whole list, so this tab must know what another one added.
  useEffect(() => {
    const update = (event) => {
      if (event.key === CUSTOM_PRESETS_KEY) setCustomPresets(loadSavedPresets());
      if (event.key === FAVORITES_KEY) setFavorites(loadFavorites());
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);

  const addPreset = useCallback((name, values) => {
    const preset = { id: presetId(), ...validatePreset({ name, values }) };
    setCustomPresets((prev) => {
      const next = [...prev, preset];
      persist(next);
      return next;
    });
    return preset;
  }, []);

  const deletePreset = useCallback((id) => {
    setCustomPresets((prev) => {
      const next = prev.filter((p) => p.id !== id);
      persist(next);
      return next;
    });
    setFavorites((prev) => {
      const next = prev.filter((favorite) => favorite !== id);
      persist(next, FAVORITES_KEY);
      return next;
    });
  }, []);

  /** Puts back what `deletePreset` took away. */
  const restorePreset = useCallback(({ preset, index, favorite }) => {
    setCustomPresets((prev) => {
      const next = prev.toSpliced(index, 0, preset);
      persist(next);
      return next;
    });
    if (favorite) setFavorites((prev) => {
      const next = [...prev, preset.id];
      persist(next, FAVORITES_KEY);
      return next;
    });
  }, []);

  const toggleFavorite = useCallback((id) => {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id];
      persist(next, FAVORITES_KEY);
      return next;
    });
  }, []);

  const importPresets = useCallback((text) => {
    // Validate the entire file before changing the library.
    const imported = parsePresetFile(text).map((preset) => ({ ...preset, id: presetId() }));
    setCustomPresets((prev) => {
      const next = [...prev, ...imported];
      persist(next);
      return next;
    });
    return imported.length;
  }, []);

  const exportPresets = useCallback((part = 0) => serializePresetFile(customPresets.slice(part * MAX_IMPORTED_PRESETS, (part + 1) * MAX_IMPORTED_PRESETS)), [customPresets]);

  return { customPresets, addPreset, deletePreset, restorePreset, favorites, toggleFavorite, importPresets, exportPresets };
}
