const read = (call) => new Promise(call);

async function filesIn(folder) {
  const reader = folder.createReader(), entries = [];
  // Chrome gives 100 at a time, then an empty list.
  for (let part; (part = await read((done, fail) => reader.readEntries(done, fail))).length;) entries.push(...part);
  const files = await Promise.all(entries.filter((entry) => entry.isFile && !entry.name.startsWith('.'))
    .map((entry) => read((done) => entry.file(done, () => done(null))))); // one that cannot be read keeps none of the others out
  return files.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * The files of a drop, with those inside a dropped folder.
 * shortcut: not those of folders inside it, walk down if they are wanted.
 */
export async function droppedFiles({ items }) {
  // Both are only there during the event.
  const dropped = Array.from(items).filter((item) => item.kind === 'file').map((item) => [item.getAsFile(), item.webkitGetAsEntry()]);
  return (await Promise.all(dropped.map(async ([file, entry]) => {
    const files = entry?.isDirectory ? await filesIn(entry).catch(() => []) : [];
    return files.length ? files : [file]; // a folder without files is named as something that is no photo
  }))).flat();
}
