import { useEffect, useRef, useState } from 'react';
import { queuedStyles } from '../engine/colorEdits';
import { withCredit } from '../engine/credit';
import { PSD_EXPORT_PIXELS } from '../engine/documentLimits';
import {
  createZip, downloadBlob, encodeCanvas, extensionForFormat, getTransformedSize, sanitizeExportName, uniqueExportName,
} from '../engine/exportImage';
import { detectFaces } from '../engine/faceJob';
import { sessionWithFaceAnchors } from '../engine/faceAnchors';
import { biggestFace } from '../engine/faces';
import { generateIdSheet, withPrintDpi } from '../engine/idPhoto';
import { readShot } from '../engine/lensMatch';
import { psdPageLimit } from '../engine/layers';
import { hasOverlay, renderForExport } from '../engine/renderComposite';
import { settleSkinMask } from '../engine/skinMask';

/** `credit` with how the photo was taken. A photo in an older draft came without it. */
const creditOf = async (item, credit) => ({ ...credit, shot: item?.shot ?? (item?.blob && await readShot(item.blob).catch(() => undefined)) });

/** Whether the folder has something of this name. Only the disk knows which names it takes for the same. */
const isTaken = (folder, name) => folder.getFileHandle(name).then(() => true, (error) => {
  if (error.name === 'NotFoundError') return false;
  if (error.name === 'TypeMismatchError') return true; // a folder
  throw error;
});

/** Saves under the first name that is free: nothing is overwritten. */
async function saveIn(folder, nextName, blob) {
  let name = nextName();
  while (await isTaken(folder, name)) name = nextName();
  const handle = await folder.getFileHandle(name, { create: true });
  try {
    const file = await handle.createWritable();
    await file.write(blob);
    await file.close();
  } catch (error) {
    await folder.removeEntry(name).catch(() => {}); // or an empty file stays
    throw error;
  }
}

/** Everything that turns the open photo, or the whole album, into files. */
export function useExport({
  activeItem, activeImageId, images, imageSize, sourceSize, geometry, workMaxDim, displayCanvas, renderTick, exportOpen,
  deepPhoto, bgState, textConfig, frameConfig, logoConfig, designLayers, workDataRef, origDataRef, replaceMaskRef, originMapRef,
  cutoutAlphaRef, loadedImageIdRef, latestRenderRef, latestParamsRef, sessionsRef, pendingStyleByIdRef, faceRefreshRef,
  facesRef, ensureFaces, captureCurrentSession, saveCurrentSession, setEditorNotice,
}) {
  // Which edits a 16-bit PSD can only hold in 8 bit, for the export dialog.
  const [reducedTools, setReducedTools] = useState();
  useEffect(() => {
    if (!exportOpen || !deepPhoto) return;
    let closed = false;
    import('../engine/edit16.js').then(({ reducedDepthToolsAsync }) => {
      if (closed || !workDataRef.current) return undefined;
      return reducedDepthToolsAsync({
        workData: workDataRef.current, origData: origDataRef.current, replaceMask: replaceMaskRef.current,
        originMap: originMapRef.current, cutoutAlpha: cutoutAlphaRef.current, bgState,
      }, () => closed);
    }).then((tools) => {
      if (!closed) setReducedTools(tools);
    }).catch(() => {}); // only a hint
    return () => {
      closed = true;
      setReducedTools(undefined);
    };
  }, [bgState, cutoutAlphaRef, deepPhoto, exportOpen, origDataRef, originMapRef, renderTick, replaceMaskRef, workDataRef]);

  const defaultFileName = activeItem ? activeItem.name.replace(/\.[^/.]+$/, '') + '-edited' : 'LenMau-Export';
  // A PSD holds the photo, the merged picture, the overlay and the layers, one of which is the caption.
  const caption = !textConfig.repeatWatermark && displayCanvas?.textAnchor;
  const psdLimit = size => psdPageLimit([...designLayers, ...(caption ? [{ type: 'text', rotation: 0, ...caption, ...caption.layer }] : [])],
    2 + hasOverlay(textConfig.repeatWatermark ? textConfig : null, frameConfig, logoConfig),
    size ?? { width: 1, height: 1 });
  const psdPixels = psdLimit(getTransformedSize(sourceSize ?? imageSize, geometry));

  async function activeExportCanvas(resolution, idSheetGrid, separateLayers = false) {
    if (!activeItem || loadedImageIdRef.current !== activeItem.id || !displayCanvas) {
      throw new Error('Hãy mở ảnh cần xuất trước.');
    }
    const refreshed = Boolean(faceRefreshRef.current || (idSheetGrid && facesRef.current === null));
    if (refreshed) {
      const id = loadedImageIdRef.current;
      const faces = await ensureFaces().catch((error) => {
        if (latestParamsRef.current.beauty.perFace) throw error;
        return [];
      });
      if (faces === null || loadedImageIdRef.current !== id) throw new Error('Ảnh đã thay đổi trong lúc chuẩn bị xuất. Hãy thử lại.');
    }
    const captured = captureCurrentSession();
    // An erase that finishes meanwhile replaces the picture but writes into these two.
    const current = { ...captured, replaceMask: captured.replaceMask?.slice() ?? null, originMap: captured.originMap?.slice() ?? null };
    const session = await sessionWithFaceAnchors(current);
    if (separateLayers) {
      const { workData, origData, replaceMask, originMap, cutoutAlpha, geometry } = session;
      const parts = await renderForExport(activeItem, { ...session, separateLayers }, resolution, null, workMaxDim, psdPixels);
      parts.photo.geometry = geometry;
      parts.photo.retouch = { workData, origData, replaceMask, originMap };
      if (cutoutAlpha) parts.photo.workMask = { data: cutoutAlpha, width: workData.width, height: workData.height };
      return parts;
    }
    const outdated = displayCanvas !== latestRenderRef.current || displayCanvas.isPreview || settleSkinMask(session.workData);
    const source = refreshed || resolution === 'original' || session !== current || outdated
      ? await renderForExport(activeItem, session, resolution, null, workMaxDim)
      : displayCanvas;
    if (!idSheetGrid) return source;
    // ID photos are framed around the head; detect now if not done yet.
    const faces = session.faces ?? (await detectFaces(source).catch(() => null));
    const face = faces?.[session.selectedFace ?? biggestFace(faces)] ?? null;
    return generateIdSheet(source, idSheetGrid, face);
  }

  const handleExport = async ({ format, quality, scale, fileName, idSheetGrid, resolution, bits, profile, printProfile, intent, credit }) => {
    if (format === 'psd') {
      if (resolution === 'working' && imageSize.width * imageSize.height > PSD_EXPORT_PIXELS) {
        throw new Error('Ảnh quá lớn để tạo PSD trong trình duyệt. Hãy chọn Từ ảnh gốc hoặc giảm kích thước ảnh.');
      }
      const { exportPsd } = await import('../engine/psdExport.js');
      const parts = await activeExportCanvas(resolution, null, true);
      try {
        const { preparePhoto16Async } = await import('../engine/edit16.js');
        const { colorInfo, warning } = await preparePhoto16Async(activeItem?.colorInfo, parts.photo, bits);
        const { blob, warnings } = await exportPsd({ ...parts, colorInfo, bits, profile, printProfile, intent, credit: await creditOf(activeItem, credit) });
        if (warning) warnings.push(warning);
        downloadBlob(blob, sanitizeExportName(fileName.trim().replace(/\.ps[bd]$/i, ''), defaultFileName) + '.psd');
        if (warnings?.length) setEditorNotice(warnings.join(' '));
      } finally {
        for (const canvas of [parts.base, parts.composite, parts.overlay]) if (canvas) canvas.width = 0;
      }
      return;
    }
    const canvas = await activeExportCanvas(resolution, idSheetGrid);
    const encoded = await encodeCanvas(canvas, format, quality, idSheetGrid ? 1 : scale);
    // Print sheets carry 300 dpi so they print at their real size.
    const blob = await withCredit(idSheetGrid ? await withPrintDpi(encoded) : encoded, await creditOf(activeItem, credit));
    const suffix = idSheetGrid ? '-AnhThe-' + idSheetGrid + 'cm' : '';
    const name = fileName?.trim().replace(/\.(?:jpe?g|png|webp)$/i, '');
    downloadBlob(blob, sanitizeExportName(name, defaultFileName) + suffix + '.' + extensionForFormat(format));
  };

  // One may arrive while the folder is being chosen.
  const latestImages = useRef(images);
  useEffect(() => { latestImages.current = images; }, [images]);

  /** One ZIP, or with `folder` a file for each photo in there. */
  const handleExportBatch = async ({ format, quality, scale, fileName, resolution, credit, folder, onProgress }) => {
    saveCurrentSession(activeImageId);
    const selected = latestImages.current.map((item) => ({
      item,
      session: sessionsRef.current[item.id],
      style: queuedStyles(pendingStyleByIdRef.current[item.id]).at(-1),
    }));
    const entries = [];
    let saved = 0;
    const failed = [];
    const usedNames = new Set();
    let firstError;
    for (const [index, { item, session, style }] of selected.entries()) {
      try {
        const readySession = await sessionWithFaceAnchors(session);
        const canvas = await renderForExport(item, readySession, resolution, style, workMaxDim);
        const blob = await withCredit(await encodeCanvas(canvas, format, quality, scale), await creditOf(item, credit));
        const nextName = () => uniqueExportName(item.name.replace(/\.[^/.]+$/, '') + '-edited', format, usedNames);
        if (folder) {
          await saveIn(folder, nextName, blob);
          saved++;
        } else entries.push({ name: nextName(), blob });
      } catch (error) {
        firstError ??= error;
        failed.push(item.name);
      }
      onProgress?.(index + 1, selected.length);
    }
    if (!entries.length && !saved) throw firstError ?? new Error('Không có ảnh để xuất.');
    if (folder) return { failed, saved };
    return {
      failed,
      blob: await createZip(entries),
      name: sanitizeExportName(fileName?.trim().replace(/\.zip$/i, ''), 'LenMau-Album') + '.zip',
    };
  };

  const handleCopyToClipboard = async (scale = 1, idSheetGrid = null, resolution = 'working') => {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false;
    const imageBlob = activeExportCanvas(resolution, idSheetGrid)
      .then((canvas) => encodeCanvas(canvas, 'image/png', 1, idSheetGrid ? 1 : scale))
      .then((blob) => idSheetGrid ? withPrintDpi(blob) : blob);
    try {
      await Promise.all([
        imageBlob,
        navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })]),
      ]);
      return true;
    } catch {
      await imageBlob.catch(() => {});
      return false;
    }
  };

  return { reducedTools, defaultFileName, psdLimit, psdPixels, activeExportCanvas, handleExport, handleExportBatch, handleCopyToClipboard };
}
