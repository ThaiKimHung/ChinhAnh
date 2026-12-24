import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hydrateSession,
  loadDraft,
  sameBytes,
  saveDraft,
  serializeSession,
  snapshotBuffers,
  snapshotLiveSession,
} from '../src/engine/drafts.js';
import { invalidateSkinMask } from '../src/engine/skinMask.js';

function pixelData() {
  return { data: new Uint8ClampedArray([12, 34, 56, 255, 78, 90, 12, 255]), width: 2, height: 1 };
}

test('draft sessions keep cloneable pixels and assets while omitting live canvas and image elements', () => {
  const canvas = { draw() {} };
  const original = pixelData();
  const work = pixelData();
  const bgBlob = new Blob(['test backdrop']);
  const logoBlob = new Blob(['test logo']);
  const session = {
    origData: original,
    workData: work,
    eraseMaskCanvas: canvas,
    bgState: { mode: 'image', customBgBlob: bgBlob, customBgImg: canvas, customBgUrl: 'blob:backdrop' },
    logoConfig: { enabled: true, blob: logoBlob, img: canvas, url: 'blob:logo' },
    history: [{ origData: original, workData: work }],
  };

  const saved = serializeSession(session);
  assert.equal(saved.eraseMaskCanvas, undefined);
  assert.equal(saved.bgState.customBgImg, undefined);
  assert.equal(saved.bgState.customBgUrl, undefined);
  assert.equal(saved.logoConfig.img, undefined);
  assert.equal(saved.logoConfig.url, undefined);
  assert.equal(saved.origData, original);
  assert.equal(saved.history[0].origData, original);
  assert.equal(saved.workData, work);
  assert.equal(saved.history[0].workData, work);
  assert.equal(saved.bgState.customBgBlob, bgBlob);
  assert.equal(saved.logoConfig.blob, logoBlob);
  assert.doesNotThrow(() => structuredClone(saved));
  assert.equal(session.eraseMaskCanvas, canvas);
});

test('draft hydration restores canvas dimensions, erase mask, and shared history assets', async (t) => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement() {
      const canvas = {};
      canvas.getContext = () => ({
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: (image) => { canvas.image = image; },
      });
      return canvas;
    },
  };

  const origData = pixelData();
  const workData = pixelData();
  const blob = new Blob(['shared asset']);
  const bgState = { mode: 'image', customBgBlob: blob };
  const logoConfig = { enabled: true, blob };
  const loadedUrls = [];
  const restored = await hydrateSession({
    origData,
    workData,
    bgState,
    logoConfig,
    hasEraseMask: true,
    eraseMask: new Uint8Array([0, 1]),
    history: [{ origData, workData, bgState, logoConfig }],
  }, async (url) => {
    loadedUrls.push(url);
    return { src: url };
  });

  assert.equal(loadedUrls.length, 1);
  assert.equal(restored.eraseMaskCanvas.width, 2);
  assert.equal(restored.eraseMaskCanvas.height, 1);
  assert.equal(restored.bgState.customBgImg, restored.history[0].bgState.customBgImg);
  assert.equal(restored.logoConfig.img, restored.bgState.customBgImg);
  assert.deepEqual([...restored.eraseMaskCanvas.image.data], [0, 0, 0, 0, 239, 68, 68, 255]);
});

test('an unreadable old overlay does not prevent recovering the photo or other overlays', async (t) => {
  const previousDocument = globalThis.document;
  t.after(() => { globalThis.document = previousDocument; });
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ putImageData() {} }) }),
  };
  const origData = pixelData();
  const workData = pixelData();
  const valid = new Blob(['valid']);
  const broken = new Blob(['broken']);
  const session = {
    origData,
    workData,
    logoConfig: { enabled: true, blob: valid },
    history: [{ origData, workData, bgState: { mode: 'image', customBgBlob: broken } }],
  };
  const recovered = await hydrateSession(session, async (url) => {
    const file = await (await fetch(url)).text();
    if (file === 'broken') throw new Error('Decode failed');
    return { file };
  });
  assert.deepEqual(recovered.logoConfig.img, { file: 'valid' });
  assert.equal(recovered.workData, workData);
  assert.equal(recovered.history[0].bgState.customBgImg, null);
  assert.equal(recovered.history[0].bgState.customBgBlob, broken);
  assert.equal(recovered.history.length, 1);
});

test('draft writes and deletions compare revisions in the same transaction', async (t) => {
  let persisted;
  let transactions = Promise.resolve();
  const database = {
    transaction() {
      let nextValue;
      let aborted = false;
      const requests = [];
      const enqueue = (readOrWrite) => {
        const request = {};
        requests.push(() => {
          request.result = readOrWrite();
          request.onsuccess?.();
        });
        return request;
      };
      const transaction = {
        abort: () => { aborted = true; },
        objectStore: () => ({
          get: () => enqueue(() => structuredClone(nextValue)),
          put: (value) => enqueue(() => { nextValue = structuredClone(value); }),
          delete: () => enqueue(() => { nextValue = undefined; }),
        }),
      };
      transactions = transactions.then(() => {
        nextValue = persisted;
        for (const request of requests) {
          if (aborted) break;
          request();
        }
        if (aborted) {
          transaction.onabort?.();
        } else {
          persisted = nextValue;
          transaction.oncomplete?.();
        }
      });
      return transaction;
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        const request = { result: database };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    },
  });
  t.after(() => {
    database.onclose?.();
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else delete globalThis.indexedDB;
  });

  assert.equal(await loadDraft(), null);
  await saveDraft({ revision: 'initial' }, null);
  const [first, second] = await Promise.allSettled([
    saveDraft({ revision: 'first' }, 'initial'),
    saveDraft({ revision: 'second' }, 'initial'),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason.code, 'DRAFT_CONFLICT');
  await assert.rejects(saveDraft(null, null), { code: 'DRAFT_CONFLICT' });
  assert.deepEqual(await loadDraft(), { revision: 'first' });
  assert.equal(await saveDraft(null, 'first'), undefined);
  assert.equal(await loadDraft(), null);
  await saveDraft({ version: 1 }, null);
  await saveDraft({ revision: 'upgraded' }, null);
  assert.deepEqual(await loadDraft(), { revision: 'upgraded' });
});

// ---------------------------------------------------------------------------
// A more faithful fake IndexedDB: named stores, keyed values, structured clone
// on put/get, serialized transactions and atomic abort.
// ---------------------------------------------------------------------------

function installFakeIndexedDb(t, { stores = {}, version = 0 } = {}) {
  const log = [];
  const state = { version, stores: Object.fromEntries(Object.entries(stores).map(([name, map]) => [name, new Map(map)])) };
  let queue = Promise.resolve();
  const database = {
    transaction(names, mode) {
      const storeNames = [].concat(names);
      const requests = [];
      let aborted = false;
      const transaction = {
        error: null,
        abort: () => { aborted = true; },
        objectStore(name) {
          assert.ok(storeNames.includes(name), `store ${name} is not in the transaction`);
          assert.ok(state.stores[name], `store ${name} does not exist`);
          const enqueue = (kind, key, run) => {
            if (kind !== 'get') assert.equal(mode, 'readwrite');
            const request = {};
            requests.push(() => {
              log.push({ kind, store: name, key });
              request.result = run(state.stores[name]);
              request.onsuccess?.();
            });
            return request;
          };
          return {
            get: (key) => enqueue('get', key, (map) => structuredClone(map.get(key))),
            put: (value, key) => enqueue('put', key, (map) => { map.set(key, structuredClone(value)); }),
            delete: (key) => enqueue('delete', key, (map) => { map.delete(key); }),
          };
        },
      };
      queue = queue.then(() => {
        const snapshot = Object.fromEntries(storeNames.map((name) => [name, new Map(state.stores[name])]));
        for (let i = 0; i < requests.length && !aborted; i++) requests[i]();
        if (aborted) {
          for (const name of storeNames) state.stores[name] = snapshot[name];
          transaction.onabort?.();
        } else {
          transaction.oncomplete?.();
        }
      });
      return transaction;
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open(name, requestedVersion) {
        const request = {};
        queueMicrotask(() => {
          const upgrading = state.version < requestedVersion;
          request.result = {
            ...database,
            objectStoreNames: { contains: (store) => store in state.stores },
            createObjectStore: (store) => { state.stores[store] = new Map(); },
          };
          if (upgrading) request.onupgradeneeded?.();
          state.version = requestedVersion;
          request.result = database;
          request.onsuccess();
        });
        return request;
      },
    },
  });
  t.after(() => {
    database.onclose?.();
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else delete globalThis.indexedDB;
  });
  return { state, log, writes: () => log.filter((entry) => entry.kind !== 'get') };
}

function installFakeImageData(t) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'ImageData');
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'ImageData', descriptor);
    else delete globalThis.ImageData;
  });
}

function sampleDraft(revision = 'r1') {
  const original = new ImageData(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), 2, 1);
  const work = new ImageData(new Uint8ClampedArray([9, 8, 7, 255, 6, 5, 4, 255]), 2, 1);
  const mask = new Uint8ClampedArray([0, 255]);
  const file = new Blob(['original file'], { type: 'image/jpeg' });
  return {
    revision,
    images: [{ id: 'a', name: 'a.jpg', blob: file }],
    sessions: {
      a: {
        origData: original,
        workData: work,
        cutoutAlpha: mask,
        replaceMask: mask,
        eraseMask: new Uint8Array([0, 1]),
        history: [{ origData: original, workData: original }, { origData: original, workData: work, cutoutAlpha: mask }],
        bgState: { mode: 'image', customBgBlob: file },
      },
    },
    nothing: null,
  };
}

test('a draft with ImageData, typed arrays and blobs round-trips with shared identity', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  await saveDraft(sampleDraft(), null);

  const record = fake.state.stores.drafts.get('workspace');
  assert.equal(record.sessions.a.origData.kind, 'ImageData');
  assert.equal(record.sessions.a.origData.width, 2);
  assert.equal(JSON.stringify(record).includes('original file'), false);
  assert.equal(record.bufferIds.length, 5);
  assert.equal(fake.state.stores.buffers.size, 5);

  const loaded = await loadDraft();
  const session = loaded.sessions.a;
  assert.equal(loaded.bufferIds, undefined);
  assert.equal(loaded.revision, 'r1');
  assert.equal(loaded.nothing, null);
  assert.ok(session.origData instanceof ImageData);
  assert.deepEqual([...session.origData.data], [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.equal([session.origData.width, session.origData.height].join('x'), '2x1');
  assert.ok(session.cutoutAlpha instanceof Uint8ClampedArray);
  assert.ok(session.eraseMask instanceof Uint8Array);
  assert.equal(session.eraseMask.constructor, Uint8Array);
  assert.deepEqual([...session.eraseMask], [0, 1]);
  assert.equal(session.history[0].origData, session.origData);
  assert.equal(session.history[1].origData, session.origData);
  assert.equal(session.history[1].workData, session.workData);
  assert.equal(session.cutoutAlpha, session.replaceMask);
  assert.equal(session.history[1].cutoutAlpha, session.cutoutAlpha);
  assert.equal(loaded.images[0].blob, session.bgState.customBgBlob);
  assert.equal(await loaded.images[0].blob.text(), 'original file');
  assert.equal(loaded.images[0].blob.type, 'image/jpeg');
});

test('typed array views store only their own bytes and keep their type', async (t) => {
  installFakeIndexedDb(t);
  const backing = new Uint8Array(32).map((_, i) => i);
  const view = new Float32Array(backing.buffer, 8, 2);
  const bytes = new Uint8Array(backing.buffer, 3, 5);
  await saveDraft({ revision: 'v', view, bytes }, null);
  const loaded = await loadDraft();
  assert.equal(loaded.view.constructor, Float32Array);
  assert.deepEqual(new Uint8Array(loaded.view.buffer), backing.slice(8, 16));
  assert.deepEqual([...loaded.bytes], [3, 4, 5, 6, 7]);
});

test('saving again writes only buffers that are new and removes the ones no longer used', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  const draft = sampleDraft('r1');
  await saveDraft(draft, null);
  const firstIds = new Set(fake.state.stores.buffers.keys());
  assert.equal(firstIds.size, 5);

  fake.log.length = 0;
  await saveDraft({ ...draft, revision: 'r2' }, 'r1');
  assert.deepEqual(fake.writes().filter((entry) => entry.store === 'buffers'), []);
  assert.deepEqual(new Set(fake.state.stores.buffers.keys()), firstIds);

  // A new buffer is written, a dropped one (the erase mask) is deleted.
  const edited = {
    ...draft,
    revision: 'r3',
    sessions: { a: { ...draft.sessions.a, eraseMask: undefined, cutoutAlpha: new Uint8ClampedArray([7, 7]) } },
  };
  fake.log.length = 0;
  await saveDraft(edited, 'r2');
  const bufferWrites = fake.writes().filter((entry) => entry.store === 'buffers');
  assert.equal(bufferWrites.filter((entry) => entry.kind === 'put').length, 1);
  assert.equal(bufferWrites.filter((entry) => entry.kind === 'delete').length, 1);
  assert.equal(fake.state.stores.drafts.get('workspace').bufferIds.length, 5);
  assert.equal(fake.state.stores.buffers.size, 5);
  assert.equal((await loadDraft()).sessions.a.cutoutAlpha[0], 7);

  await saveDraft(null, 'r3');
  assert.equal(fake.state.stores.drafts.size, 0);
  assert.equal(fake.state.stores.buffers.size, 0);
});

test('a restored draft that is saved again without edits does not rewrite its buffers', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  await saveDraft(sampleDraft('r1'), null);
  const loaded = await loadDraft();
  fake.log.length = 0;
  await saveDraft({ ...loaded, revision: 'r2' }, 'r1');
  assert.deepEqual(fake.writes().filter((entry) => entry.store === 'buffers'), []);
  assert.equal(fake.state.stores.buffers.size, 5);
  assert.equal((await loadDraft()).revision, 'r2');
});

test('a conflicting save writes nothing, including buffers', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  await saveDraft(sampleDraft('r1'), null);
  const before = new Set(fake.state.stores.buffers.keys());
  await assert.rejects(saveDraft({ revision: 'x', fresh: new Uint8Array([1]) }, 'stale'), { code: 'DRAFT_CONFLICT' });
  await assert.rejects(saveDraft(null, 'stale'), { code: 'DRAFT_CONFLICT' });
  assert.deepEqual(new Set(fake.state.stores.buffers.keys()), before);
  assert.equal(fake.state.stores.drafts.get('workspace').revision, 'r1');
});

test('saving does not mutate the caller\'s draft', async (t) => {
  installFakeImageData(t);
  installFakeIndexedDb(t);
  const draft = sampleDraft();
  const work = draft.sessions.a.workData;
  const mask = draft.sessions.a.cutoutAlpha;
  const file = draft.images[0].blob;
  await saveDraft(draft, null);
  assert.equal(draft.sessions.a.workData, work);
  assert.ok(work instanceof ImageData);
  assert.equal(draft.sessions.a.cutoutAlpha, mask);
  assert.equal(draft.images[0].blob, file);
  assert.equal(draft.bufferIds, undefined);
  assert.equal(draft.sessions.a.history[1].workData, work);
});

test('one damaged photo does not lose the others', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  const image = () => new ImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1);
  const good = image(), bad = image();
  await saveDraft({
    revision: 'r',
    images: [{ id: 'a', blob: new Blob(['a']) }, { id: 'b', blob: new Blob(['b']) }],
    sessions: { a: { workData: good }, b: { workData: bad } },
    pendingStyles: {},
  }, null);
  const { sessions } = fake.state.stores.drafts.get('workspace');
  fake.state.stores.buffers.delete(sessions.b.workData.$ref);

  const loaded = await loadDraft();
  assert.equal(loaded.damaged, true);
  assert.deepEqual(loaded.images.map(({ id }) => id), ['a', 'b'], 'both photos still open');
  assert.deepEqual(Object.keys(loaded.sessions), ['a']);
  assert.deepEqual([...loaded.sessions.a.workData.data], [1, 2, 3, 4]);

  // Saving again drops what could not be read.
  const { damaged: _damaged, ...rest } = loaded;
  await saveDraft({ ...rest, revision: 's' }, 'r');
  assert.equal((await loadDraft()).damaged, undefined);
});

test('a missing buffer makes the draft unreadable', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  await saveDraft(sampleDraft(), null);
  fake.state.stores.buffers.delete(fake.state.stores.drafts.get('workspace').bufferIds[0]);
  await assert.rejects(loadDraft());
});

test('a v1 record with inline pixels still loads and is converted by the next save', async (t) => {
  installFakeImageData(t);
  const inline = {
    revision: 'old',
    images: [],
    sessions: { a: { workData: { data: new Uint8ClampedArray([1, 2, 3, 4]), width: 1, height: 1 }, mask: new Uint8Array([5]) } },
  };
  const fake = installFakeIndexedDb(t, { version: 1, stores: { drafts: new Map([['workspace', inline]]) } });
  assert.equal(fake.state.stores.buffers, undefined);

  const loaded = await loadDraft();
  assert.equal(fake.state.version, 2);
  assert.ok(fake.state.stores.buffers);
  assert.deepEqual(loaded, inline);

  await saveDraft({ ...loaded, revision: 'new' }, 'old');
  const record = fake.state.stores.drafts.get('workspace');
  assert.equal(record.bufferIds.length, 2);
  assert.equal(record.sessions.a.mask.kind, 'Uint8Array');
  assert.equal(fake.state.stores.buffers.size, 2);
  const converted = await loadDraft();
  assert.deepEqual([...converted.sessions.a.workData.data], [1, 2, 3, 4]);
  assert.deepEqual([...converted.sessions.a.mask], [5]);
});

test('sameBytes compares aligned, unaligned and mismatched arrays', () => {
  const a = new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sameBytes(a, a.slice()), true);
  assert.equal(sameBytes(a, new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 9])), false);
  assert.equal(sameBytes(a, a.slice(0, 4)), false);
  assert.equal(sameBytes(a, new Uint8Array(a)), false);
  const odd = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sameBytes(odd.subarray(1, 9), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), true);
  assert.equal(sameBytes(odd.subarray(1, 8), new Uint8Array([1, 2, 3, 4, 5, 6, 7])), true);
  assert.equal(sameBytes(odd.subarray(1, 8), new Uint8Array([1, 2, 3, 4, 5, 6, 0])), false);
  assert.equal(sameBytes(new Uint8Array(), new Uint8Array()), true);
});

test('snapshotLiveSession reuses history buffers when unchanged and clones what was edited', (t) => {
  installFakeImageData(t);
  const entryWork = new ImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1);
  const entryCutout = new Uint8ClampedArray([5, 6]);
  const entryReplace = new Uint8ClampedArray([7, 8]);
  const entrySkin = { width: 1, height: 1, data: new Uint8ClampedArray([128]) };
  const history = [{ workData: new ImageData(new Uint8ClampedArray(4), 1, 1) }, {
    workData: entryWork,
    cutoutAlpha: entryCutout,
    replaceMask: entryReplace,
    skinOverride: entrySkin,
  }];
  const live = {
    historyIdx: 1,
    history,
    workData: new ImageData(entryWork.data.slice(), 1, 1),
    cutoutAlpha: entryCutout.slice(),
    replaceMask: new Uint8ClampedArray([7, 9]),
    skinOverride: { width: 1, height: 1, data: new Uint8ClampedArray([128]) },
    hasEraseMask: true,
    eraseMask: new Uint8Array([1, 0]),
    adjustments: { exposure: 1 },
  };
  const snapshot = snapshotLiveSession(live);
  assert.equal(snapshot.workData, entryWork);
  assert.equal(snapshot.cutoutAlpha, entryCutout);
  assert.equal(snapshot.skinOverride, entrySkin);
  assert.notEqual(snapshot.replaceMask, live.replaceMask);
  assert.deepEqual([...snapshot.replaceMask], [7, 9]);
  assert.notEqual(snapshot.eraseMask, live.eraseMask);
  assert.deepEqual([...snapshot.eraseMask], [1, 0]);
  assert.equal(snapshot.adjustments, live.adjustments);
  assert.equal(snapshot.history, history);

  // A brush stroke on the live buffers must not reach the snapshot.
  live.workData.data[0] = 200;
  invalidateSkinMask(live.workData); // as every edit does
  live.skinOverride.data[0] = 0;
  const edited = snapshotLiveSession(live);
  assert.notEqual(edited.workData, entryWork);
  assert.equal(edited.workData.data[0], 200);
  assert.notEqual(edited.workData.data, live.workData.data);
  assert.notEqual(edited.skinOverride, entrySkin);
  assert.equal(edited.skinOverride.data[0], 0);
  assert.notEqual(edited.skinOverride.data, live.skinOverride.data);
  assert.equal(entryWork.data[0], 1);

  // Different dimensions are never "equal", and an empty erase mask is not saved.
  const resized = snapshotLiveSession({ ...live, workData: new ImageData(new Uint8ClampedArray(4), 2, 1), hasEraseMask: false });
  assert.notEqual(resized.workData, entryWork);
  assert.equal(resized.eraseMask, null);
  assert.equal(snapshotLiveSession({ ...live, history: [], cutoutAlpha: null }).cutoutAlpha, null);
});

test('undo steps share the buffers that did not change', (t) => {
  installFakeImageData(t);
  const image = (...values) => new ImageData(new Uint8ClampedArray(values), 1, 1);
  const origData = image(1, 2, 3, 255);
  const live = {
    workData: image(1, 2, 3, 255),
    origData,
    cutoutAlpha: new Uint8ClampedArray([7]),
    skinOverride: { width: 1, height: 1, data: new Uint8ClampedArray([128]) },
    replaceMask: new Uint8ClampedArray(1),
  };
  const first = snapshotBuffers(live);
  assert.equal(first.workData, origData, 'no pixel edits yet');
  assert.deepEqual(first.cutoutAlpha, live.cutoutAlpha);
  assert.notEqual(first.cutoutAlpha, live.cutoutAlpha);
  assert.notEqual(first.replaceMask, live.replaceMask);

  const second = snapshotBuffers(live, first);
  for (const key of ['workData', 'cutoutAlpha', 'skinOverride', 'replaceMask']) assert.equal(second[key], first[key], key);

  live.workData.data[0] = 200;
  invalidateSkinMask(live.workData); // as every edit does
  live.replaceMask[0] = 255;
  const third = snapshotBuffers(live, second);
  assert.deepEqual([...third.workData.data], [200, 2, 3, 255]);
  assert.notEqual(third.workData, live.workData);
  assert.deepEqual([...third.replaceMask], [255]);
  assert.deepEqual([...second.replaceMask], [0], 'the earlier step is untouched');
  assert.equal(third.cutoutAlpha, second.cutoutAlpha);
  assert.equal(snapshotBuffers(live, third).workData, third.workData);

  // Same pixels, other shape: not the same picture.
  const turned = { ...live, workData: new ImageData(new Uint8ClampedArray(8), 2, 1) };
  const before = { ...third, workData: new ImageData(new Uint8ClampedArray(8), 1, 2) };
  assert.equal(snapshotBuffers(turned, before).workData.width, 2);
  assert.deepEqual(snapshotBuffers({ ...live, cutoutAlpha: null, skinOverride: null, replaceMask: null }, third),
    { workData: third.workData, cutoutAlpha: null, skinOverride: null, replaceMask: null });
});

test('a draft stores the origins of moved pixels once for all steps that share them', async (t) => {
  installFakeImageData(t);
  const fake = installFakeIndexedDb(t);
  const draft = sampleDraft();
  const originMap = new Int16Array([-480, 12, 0xffff, 0, 0, 0]);
  draft.sessions.a.originMap = originMap;
  draft.sessions.a.history[1].originMap = originMap;
  await saveDraft(draft, null);
  assert.equal(fake.state.stores.buffers.size, 6);
  const { a } = (await loadDraft()).sessions;
  assert.deepEqual(a.originMap, originMap);
  assert.equal(a.history[1].originMap, a.originMap);
  assert.equal(a.history[0].originMap, undefined);
});

test('unchanged liquify locks reuse their immutable draft buffer across color edits', () => {
  const live = { liquifyLock: new Uint8Array([0, 255, 90]), history: [] };
  const first = snapshotLiveSession(live);
  const recolored = snapshotLiveSession({ ...live, adjustments: { exposure: 12 } });
  assert.equal(first.liquifyLock, recolored.liquifyLock);
  live.liquifyLock[0] = 255;
  const second = snapshotLiveSession(live);
  assert.notEqual(second.liquifyLock, first.liquifyLock);
  assert.deepEqual([...first.liquifyLock], [0, 255, 90]);
  assert.deepEqual([...second.liquifyLock], [255, 255, 90]);
});
