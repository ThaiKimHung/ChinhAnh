import { useCallback, useEffect, useRef, useState } from 'react';
import { hydrateSession, loadDraft, saveDraft, serializeSession, snapshotLiveSession } from '../engine/drafts';
import { readImage } from '../engine/canvasUtils';
import { prepareLayers } from '../engine/layers';

const DRAFT_HISTORY_LIMIT = 6;
const SAVE_DELAY_MS = 350;
let askedToKeep = false;

export const DRAFT_MESSAGES = {
  saving: 'Đang lưu bản nháp…',
  saved: 'Đã lưu bản nháp trên thiết bị',
  restored: 'Đã khôi phục bản nháp',
  damaged: 'Một số ảnh bị hỏng bản nháp nên được mở lại từ ảnh gốc.',
  unavailable: 'Trình duyệt này hiện không thể lưu bản nháp',
  error: 'Chưa lưu được bản nháp. Bạn vẫn có thể xuất ảnh.',
  conflict: 'Bản nháp đã thay đổi ở tab khác. Hãy xuất ảnh trước khi tải lại trang.',
};

export const DRAFT_WARNING_STATES = ['unavailable', 'error', 'conflict', 'damaged'];

/** Shared draft bookkeeping. `markDirty` must be called by every edit that should be saved. */
export function useDraftState() {
  const [status, setStatus] = useState('loading');
  const readyRef = useRef(false);
  const availableRef = useRef(true);
  const dirtyRef = useRef(false);
  const revisionRef = useRef(null);
  const writesRef = useRef(Promise.resolve());
  const versionRef = useRef(0);
  const [version, setVersion] = useState(0);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    // Also when the edit changes nothing on screen: the save that is waiting gives way to a newer version, which must then come.
    setVersion(++versionRef.current);
  }, []);

  return { status, setStatus, readyRef, availableRef, dirtyRef, revisionRef, writesRef, version, versionRef, markDirty };
}

/** Restores the saved draft (images, per-image sessions, pending styles) once on startup. */
export function useDraftRestore({ draft, sessionsRef, pendingStyleByIdRef, setImages, setWorkMaxDim, setCopiedStyle, showImage, sampleUrl }) {
  const { readyRef, availableRef, revisionRef, setStatus } = draft;

  useEffect(() => {
    if (readyRef.current) return;
    let cancelled = false;

    async function restore() {
      try {
        const saved = await loadDraft();
        if (cancelled) return;
        revisionRef.current = saved?.revision ?? null;
        if (!saved) {
          readyRef.current = true;
          setStatus('idle');
          return;
        }

        const hydrated = await Promise.allSettled(
          Object.entries(saved.sessions).map(async ([id, session]) => [id, await hydrateSession(session, readImage)])
        );
        if (cancelled) return;
        const sessions = hydrated.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
        let damaged = saved.damaged || sessions.length < hydrated.length;
        const items = [];
        for (const item of saved.images) {
          if (item.psdStack) {
            try {
              const layers = JSON.parse(await item.psdStack.text());
              layers.forEach((layer, index) => {
                if (item.psdContents?.[index]) layer.embeddedPsd = item.psdContents[index];
                if (item.psdSmart?.[index]) Object.assign(layer, item.psdSmart[index]);
              });
              await prepareLayers(layers);
              item.psdLayers = layers;
            } catch {
              damaged = true;
            }
          }
          items.push({ ...item, url: item.blob ? URL.createObjectURL(item.blob) : sampleUrl, isObjectUrl: !!item.blob });
        }
        if (cancelled) {
          for (const item of items) if (item.isObjectUrl) URL.revokeObjectURL(item.url);
          return;
        }
        sessionsRef.current = Object.fromEntries(sessions);
        pendingStyleByIdRef.current = saved.pendingStyles ?? {};
        readyRef.current = true;
        setImages(items);
        setWorkMaxDim(saved.workMaxDim);
        setCopiedStyle(saved.copiedStyle ?? null);
        showImage(items.find((item) => item.id === saved.activeImageId) ?? items[0], saved.workMaxDim, false);
        setStatus(damaged ? 'damaged' : items.length ? 'restored' : 'idle');
      } catch {
        if (cancelled) return;
        availableRef.current = false;
        readyRef.current = true;
        setStatus('unavailable');
      }
    }

    void restore();
    return () => {
      cancelled = true;
    };
  }, [availableRef, pendingStyleByIdRef, readyRef, revisionRef, sampleUrl, sessionsRef, setCopiedStyle, setImages, setStatus, setWorkMaxDim, showImage]);
}

function trimSessionHistory(session) {
  const start = Math.max(0, session.historyIdx - DRAFT_HISTORY_LIMIT + 2);
  return {
    ...session,
    history: session.history.slice(start, start + DRAFT_HISTORY_LIMIT),
    historyIdx: session.historyIdx - start,
  };
}

/**
 * Debounced save to IndexedDB whenever any of `triggers` change while the draft is dirty.
 * Also flushes immediately when the tab is hidden or closed.
 */
export function useDraftAutosave({
  draft,
  importsRef,
  images,
  activeImageId,
  workMaxDim,
  copiedStyle,
  loadedImageIdRef,
  sessionsRef,
  pendingStyleByIdRef,
  captureCurrentSession,
  triggers,
}) {
  const { readyRef, availableRef, dirtyRef, revisionRef, writesRef, version: latestVersion, versionRef, setStatus } = draft;

  // While photos are being read or edits are not stored, because the write is still running or does not work, leaving the page asks first.
  const hasImages = images.length > 0;
  useEffect(() => {
    const ask = (event) => {
      if (importsRef.current || (hasImages && dirtyRef.current)) event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirtyRef, hasImages, importsRef]);

  useEffect(() => {
    if (!readyRef.current || !availableRef.current || !dirtyRef.current) return;
    const version = versionRef.current;
    let queued = false;

    function persist() {
      if (queued || versionRef.current !== version) return;
      queued = true;
      const activeSession = loadedImageIdRef.current === activeImageId ? captureCurrentSession() : null;
      const sessions = {};
      for (const item of images) {
        let session = item.id === activeImageId && activeSession ? activeSession : sessionsRef.current[item.id];
        if (!session) continue;
        if (session === activeSession) {
          // The live buffers keep changing while the write is queued, and saved buffers must never
          // change: reuse the (immutable) history entry's buffers when equal, clone the rest.
          session = snapshotLiveSession(session);
        } else if (!session.hasEraseMask && session.eraseMask) {
          session = { ...session, eraseMask: null };
        }
        sessions[item.id] = serializeSession(trimSessionHistory(session));
      }

      const snapshot = {
        revision: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
        images: images.map(({ id, name, blob, psdStack, psdContents, psdWarnings, psdSmart, colorInfo, shot }) =>
          ({ id, name, blob, psdStack, psdContents, psdWarnings, psdSmart, colorInfo, shot })),
        activeImageId,
        workMaxDim,
        copiedStyle,
        sessions,
        pendingStyles: { ...pendingStyleByIdRef.current },
      };
      writesRef.current = writesRef.current
        .then(async () => {
          if (!availableRef.current) return;
          await saveDraft(snapshot, revisionRef.current);
          if (!askedToKeep) void navigator.storage?.persist?.().catch(() => {}); // or Chrome may drop the draft when the disk is full
          askedToKeep = true;
          revisionRef.current = snapshot.revision;
          if (versionRef.current !== version) return;
          dirtyRef.current = false;
          setStatus(images.length ? 'saved' : 'idle');
        })
        .catch((error) => {
          if (error.code === 'DRAFT_CONFLICT') {
            availableRef.current = false;
            setStatus('conflict');
          } else if (versionRef.current === version) {
            setStatus('error');
          }
        });
    }

    setStatus('saving');
    const timer = setTimeout(persist, SAVE_DELAY_MS);
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') persist();
    };
    document.addEventListener('visibilitychange', flushWhenHidden);
    window.addEventListener('pagehide', persist);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', flushWhenHidden);
      window.removeEventListener('pagehide', persist);
    };
    // `triggers` lists the editor state whose changes should schedule a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeImageId, captureCurrentSession, copiedStyle, images, latestVersion, workMaxDim, ...triggers]);
}
