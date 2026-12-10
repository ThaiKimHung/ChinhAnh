const DATABASE_NAME = 'lkmagic-drafts';
const DATABASE_VERSION = 2;
const STORE_NAME = 'drafts';
const BUFFER_STORE_NAME = 'buffers';
const WORKSPACE_KEY = 'workspace';

let databasePromise;

function openDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('IndexedDB is unavailable.'));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      // v1 only had `drafts` (pixels inline); v2 adds `buffers`. A v1 record stays readable.
      for (const name of [STORE_NAME, BUFFER_STORE_NAME]) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('The draft database is blocked by another tab.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => {
        database.close();
        databasePromise = undefined;
      };
      database.onclose = () => { databasePromise = undefined; };
      resolve(database);
    };
  }).catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

// ---------------------------------------------------------------------------
// Buffer references
//
// Pixel buffers and original files are stored one by one in the `buffers`
// store; the `workspace` record only holds small `{ $ref }` objects. Ids are
// remembered per JS object, so an object that is saved again (or that came
// from a previous load) keeps its id and is never written twice.
// ---------------------------------------------------------------------------

const TYPED_ARRAY_KINDS = new Set([
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
]);

const idsByObject = new WeakMap();
let idCounter = 0;

function newBufferId() {
  const random = globalThis.crypto?.randomUUID?.();
  if (random) return random;
  idCounter += 1;
  return `${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function bufferIdOf(object) {
  let id = idsByObject.get(object);
  if (!id) {
    id = newBufferId();
    idsByObject.set(object, id);
  }
  return id;
}

const isImageData = (value) => typeof globalThis.ImageData === 'function' && value instanceof globalThis.ImageData;
const isBlob = (value) => typeof globalThis.Blob === 'function' && value instanceof globalThis.Blob;
const isTypedArray = (value) => ArrayBuffer.isView(value) && !(value instanceof DataView);

function isPlainContainer(value) {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const typedArrayKind = (value) => Object.prototype.toString.call(value).slice(8, -1);

function bytesOf(view) {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/**
 * Copies `draft` replacing every ImageData, typed array and Blob/File by a small reference.
 * Returns the record to store and the buffers it refers to (id → source object).
 */
function extractBuffers(draft) {
  const buffers = new Map();
  const reference = (source, ref) => {
    const id = bufferIdOf(source);
    buffers.set(id, { source, kind: ref.kind });
    return { $ref: id, ...ref };
  };
  const walk = (value) => {
    if (value === null || typeof value !== 'object') return value;
    if (isImageData(value)) {
      return reference(value, { kind: 'ImageData', width: value.width, height: value.height });
    }
    if (isTypedArray(value)) return reference(value, { kind: typedArrayKind(value) });
    if (isBlob(value)) return reference(value, { kind: 'Blob' });
    if (!isPlainContainer(value)) return value;
    if (Array.isArray(value)) return value.map(walk);
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = walk(value[key]);
    return copy;
  };
  return { record: walk(draft), buffers };
}

/** What is put in the `buffers` store: Blobs are cheap to clone and avoid per-value size limits. */
function storedForm({ source, kind }) {
  if (kind === 'Blob') return source;
  return new Blob([bytesOf(isImageData(source) ? source.data : source)]);
}

function isReference(value) {
  return value !== null && typeof value === 'object' && typeof value.$ref === 'string';
}

async function rebuildBuffer(id, ref, stored) {
  if (ref.kind === 'Blob') {
    if (!isBlob(stored)) throw new Error(`Draft buffer ${id} is missing.`);
    return stored;
  }
  if (!isBlob(stored)) throw new Error(`Draft buffer ${id} is missing.`);
  const bytes = await stored.arrayBuffer();
  if (ref.kind === 'ImageData') {
    if (bytes.byteLength !== ref.width * ref.height * 4) throw new Error(`Draft buffer ${id} has the wrong size.`);
    const data = new Uint8ClampedArray(bytes);
    return typeof globalThis.ImageData === 'function'
      ? new globalThis.ImageData(data, ref.width, ref.height)
      : { data, width: ref.width, height: ref.height };
  }
  if (!TYPED_ARRAY_KINDS.has(ref.kind) || typeof globalThis[ref.kind] !== 'function') {
    throw new Error(`Draft buffer ${id} has an unknown type.`);
  }
  const Constructor = globalThis[ref.kind];
  if (bytes.byteLength % Constructor.BYTES_PER_ELEMENT) throw new Error(`Draft buffer ${id} has the wrong size.`);
  return new Constructor(bytes);
}

/** Replaces every `{ $ref }` by its rebuilt object; the same id always gives the same object. */
async function resolveBuffers(record, storedById) {
  const firstReference = new Map();
  const find = (value) => {
    if (value === null || typeof value !== 'object') return;
    if (isReference(value)) {
      if (!firstReference.has(value.$ref)) firstReference.set(value.$ref, value);
      return;
    }
    if (!isPlainContainer(value)) return;
    for (const item of Array.isArray(value) ? value : Object.values(value)) find(item);
  };
  find(record);

  const rebuilt = new Map();
  await Promise.all([...firstReference].map(async ([id, ref]) => {
    const object = await rebuildBuffer(id, ref, storedById.get(id));
    // Registered so that saving the restored draft again does not rewrite it.
    idsByObject.set(object, id);
    rebuilt.set(id, object);
  }));

  const replace = (value) => {
    if (value === null || typeof value !== 'object') return value;
    if (isReference(value)) return rebuilt.get(value.$ref);
    if (!isPlainContainer(value)) return value;
    if (Array.isArray(value)) return value.map(replace);
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = replace(value[key]);
    return copy;
  };
  return replace(record);
}

// ---------------------------------------------------------------------------
// IndexedDB access
// ---------------------------------------------------------------------------

function previousBufferIds(record) {
  return Array.isArray(record?.bufferIds) ? record.bufferIds : [];
}

export async function loadDraft() {
  const database = await openDatabase();
  const { record, storedById } = await new Promise((resolve, reject) => {
    const transaction = database.transaction([STORE_NAME, BUFFER_STORE_NAME], 'readonly');
    const drafts = transaction.objectStore(STORE_NAME);
    const buffers = transaction.objectStore(BUFFER_STORE_NAME);
    const storedById = new Map();
    let record;
    const request = drafts.get(WORKSPACE_KEY);
    request.onsuccess = () => {
      record = request.result;
      for (const id of previousBufferIds(record)) {
        const read = buffers.get(id);
        read.onsuccess = () => storedById.set(id, read.result);
      }
    };
    transaction.oncomplete = () => resolve({ record, storedById });
    transaction.onabort = () => reject(transaction.error ?? new Error('Draft transaction was aborted.'));
  });
  if (!record) return null;
  // eslint-disable-next-line no-unused-vars
  const { bufferIds: _ids, ...content } = record;
  return resolveBuffers(content, storedById);
}

export async function saveDraft(draft, expectedRevision) {
  const compareRevision = arguments.length > 1;
  const extracted = draft === null ? null : extractBuffers(draft);
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction([STORE_NAME, BUFFER_STORE_NAME], 'readwrite');
    let abortReason;
    const abortWith = (error) => {
      abortReason = error;
      transaction.abort();
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(abortReason ?? transaction.error ?? new Error('Draft transaction was aborted.'));

    const drafts = transaction.objectStore(STORE_NAME);
    const buffers = transaction.objectStore(BUFFER_STORE_NAME);
    const previous = drafts.get(WORKSPACE_KEY);
    previous.onsuccess = () => {
      try {
        if (compareRevision && (previous.result?.revision ?? null) !== expectedRevision) {
          abortWith(Object.assign(new Error('The draft was modified by another tab.'), { code: 'DRAFT_CONFLICT' }));
          return;
        }
        const before = previousBufferIds(previous.result);
        if (!extracted) {
          drafts.delete(WORKSPACE_KEY);
          for (const id of before) buffers.delete(id);
          return;
        }
        const alreadyStored = new Set(before);
        for (const [id, entry] of extracted.buffers) {
          if (!alreadyStored.has(id)) buffers.put(storedForm(entry), id);
        }
        drafts.put({ ...extracted.record, bufferIds: [...extracted.buffers.keys()] }, WORKSPACE_KEY);
        for (const id of before) {
          if (!extracted.buffers.has(id)) buffers.delete(id);
        }
      } catch (error) {
        abortWith(error);
      }
    };
  });
}

// ---------------------------------------------------------------------------
// Live buffers → immutable snapshots
// ---------------------------------------------------------------------------

/** True when both typed arrays have the same type, length and bytes. */
export function sameBytes(a, b) {
  if (a === b) return true;
  if (!a || !b || a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false;
  if (a.byteLength % 4 === 0 && a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const wordsA = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
    const wordsB = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
    for (let i = 0; i < wordsA.length; i++) if (wordsA[i] !== wordsB[i]) return false;
    return true;
  }
  const bytesA = bytesOf(a);
  const bytesB = bytesOf(b);
  for (let i = 0; i < bytesA.length; i++) if (bytesA[i] !== bytesB[i]) return false;
  return true;
}

const sameImage = (a, b) => a.width === b.width && a.height === b.height && sameBytes(a.data, b.data);

const cloneImage = (image) => {
  const data = image.data.slice();
  return typeof globalThis.ImageData === 'function'
    ? new globalThis.ImageData(data, image.width, image.height)
    : { ...image, data };
};

const cloneOverride = (override) => ({ ...override, data: override.data.slice() });

const reuseOrClone = (live, saved, same, clone) => {
  if (live == null) return live ?? null;
  return saved != null && same(live, saved) ? saved : clone(live);
};

/**
 * Immutable copy of a session whose buffers may still be edited in place.
 *
 * A buffer equal to the one in the current (immutable) history entry is replaced by that entry's
 * object, which keeps its draft id and is not written again; anything else is cloned.
 * The erase mask is dropped when empty (hydrateSession recreates it).
 */
export function snapshotLiveSession(session) {
  const entry = session.history?.[session.historyIdx];
  return {
    ...session,
    workData: reuseOrClone(session.workData, entry?.workData, sameImage, cloneImage),
    cutoutAlpha: reuseOrClone(session.cutoutAlpha, entry?.cutoutAlpha, sameBytes, (mask) => mask.slice()),
    replaceMask: reuseOrClone(session.replaceMask, entry?.replaceMask, sameBytes, (mask) => mask.slice()),
    skinOverride: reuseOrClone(
      session.skinOverride,
      entry?.skinOverride,
      (a, b) => a.width === b.width && a.height === b.height && sameBytes(a.data, b.data),
      cloneOverride
    ),
    eraseMask: session.hasEraseMask && session.eraseMask ? session.eraseMask.slice() : null,
  };
}

export function serializeSession(session) {
  const originalByCanvas = new WeakMap();
  const serializeEntry = (entry) => {
    const saved = { ...entry };
    if (entry.origCanvas) {
      // History entries can share the same unedited canvas even if the editor cloned its pixels.
      if (!originalByCanvas.has(entry.origCanvas)) {
        originalByCanvas.set(entry.origCanvas, entry.origData);
      }
      saved.origData = originalByCanvas.get(entry.origCanvas);
    }
    delete saved.origCanvas;
    delete saved.eraseMaskCanvas;
    if (entry.bgState) {
      saved.bgState = { ...entry.bgState };
      delete saved.bgState.customBgImg;
      delete saved.bgState.customBgUrl;
    }
    if (entry.logoConfig) {
      saved.logoConfig = { ...entry.logoConfig };
      delete saved.logoConfig.img;
      delete saved.logoConfig.url;
    }
    return saved;
  };

  const saved = serializeEntry(session);
  saved.history = session.history?.map(serializeEntry) ?? [];
  return saved;
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function restoreEraseMaskCanvas(workData, eraseMask, hasEraseMask) {
  const { width, height } = workData;
  const canvas = makeCanvas(width, height);
  if (hasEraseMask && eraseMask?.length === width * height) {
    const context = canvas.getContext('2d');
    const image = context.createImageData(width, height);
    for (let i = 0; i < eraseMask.length; i++) {
      if (!eraseMask[i]) continue;
      const pixel = i * 4;
      image.data[pixel] = 239;
      image.data[pixel + 1] = 68;
      image.data[pixel + 2] = 68;
      image.data[pixel + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }
  return canvas;
}

async function decodeImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export async function hydrateSession(session, loadImage = decodeImage) {
  const originalCanvases = new WeakMap();
  const imagePromises = new WeakMap();
  const getOriginalCanvas = (original) => {
    if (!originalCanvases.has(original)) {
      const canvas = makeCanvas(original.width, original.height);
      canvas.getContext('2d').putImageData(original, 0, 0);
      originalCanvases.set(original, canvas);
    }
    return originalCanvases.get(original);
  };
  const getImage = (blob) => {
    if (!(blob instanceof Blob)) return null;
    if (!imagePromises.has(blob)) {
      const decoded = (async () => {
        const url = URL.createObjectURL(blob);
        try {
          return await loadImage(url);
        } catch {
          // An unreadable overlay can be replaced without losing the edited photo.
          return null;
        } finally {
          URL.revokeObjectURL(url);
        }
      })();
      imagePromises.set(blob, decoded);
    }
    return imagePromises.get(blob);
  };
  const hydrateEntry = async (saved) => {
    const [backgroundImage, logoImage] = await Promise.all([
      getImage(saved.bgState?.customBgBlob),
      getImage(saved.logoConfig?.blob),
    ]);
    return {
      ...saved,
      origCanvas: getOriginalCanvas(saved.origData),
      bgState: { ...saved.bgState, customBgUrl: null, customBgImg: backgroundImage },
      logoConfig: { ...saved.logoConfig, url: null, img: logoImage },
    };
  };

  const [current, history] = await Promise.all([
    hydrateEntry(session),
    Promise.all((session.history ?? []).map(hydrateEntry)),
  ]);
  const eraseMask = session.eraseMask ?? new Uint8Array(current.workData.width * current.workData.height);
  return {
    ...current,
    history,
    eraseMask,
    eraseMaskCanvas: restoreEraseMaskCanvas(current.workData, eraseMask, session.hasEraseMask),
  };
}
