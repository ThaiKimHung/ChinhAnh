import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getEraseAiState, prepareEraseAi, subscribeEraseAi } from '../engine/eraseAiJob';

const STORAGE_KEY = 'lkmagic-erase-ai';

function readChoice() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * Object removal with AI: whether the user wants it, and how far its model is.
 * The model loads in the background while `active` (the eraser is open).
 */
export function useEraseAi(active) {
  const [wanted, setWanted] = useState(readChoice);
  const { status, progress, step, steps } = useSyncExternalStore(subscribeEraseAi, getEraseAiState);

  const choose = useCallback((value) => {
    setWanted(value);
    try {
      localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off');
    } catch {
      // Only remembered until the page closes.
    }
  }, []);

  useEffect(() => {
    if (active && wanted) prepareEraseAi().catch(() => {}); // the panel shows the state
  }, [active, wanted]);

  return { wanted, choose, status, progress, step, steps, usable: wanted && status !== 'unsupported' };
}
