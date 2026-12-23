// ag-psd 34.2.8 understands a fixed set of Camera Raw keys. Keep the original
// encoded entries for other keys (including nested descriptors and lists).
// Keep ordinary PSD descriptors and the library's known field codecs intact.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const version = require('ag-psd/package.json').version;
if (version !== '34.2.8') throw new Error('Review Camera Raw descriptor preservation for ag-psd ' + version);
const marker = '// len-mau-camera-raw-v1';
const slot = "Symbol.for('len-mau.camera-raw-entries')";
const replacements = {
  descriptor: [
    ['const struct = readClassStructure(reader);', `const struct = readClassStructure(reader);
    const raw = struct.classID === exports.cameraRawFilterClassID ? [] : null;`],
    ['const key = readAsciiStringOrClassId(reader);', `const start = reader.offset;
        const key = readAsciiStringOrClassId(reader);`],
    ['const data = readOSType(reader, type, includeClass, depth + 1);',
      `const data = readOSType(reader, type, includeClass, depth + 1);
        if (raw && reader.offset > start && reader.offset <= reader.view.byteLength) {
            if (!raw.length) object[${slot}] = raw;
            raw.push({ key, start, size: reader.offset - start });
        }`],
    ['(0, psdWriter_1.writeUint32)(writer, keys.length);',
      `const raw = classId === exports.cameraRawFilterClassID && value[${slot}] || [];
    (0, psdWriter_1.writeUint32)(writer, keys.length + raw.length);
    for (const entry of raw) (0, psdWriter_1.writeBytes)(writer, entry);`],
  ],
  additionalInfo: [
    ['    return settings;', `    const entries = desc[${slot}] || [];
    for (const entry of entries) {
        if (cameraRawSettings.some(setting => setting[1] === entry.key)) continue;
        (0, psdReader_1.consumeMemory)(reader, entry.size);
        if (!settings._rawPsdEntries) settings._rawPsdEntries = [];
        settings._rawPsdEntries.push(new Uint8Array(reader.view.buffer, reader.view.byteOffset + entry.start, entry.size).slice());
    }
    return settings;`],
    ["const desc = { _name: '', _classID: descriptor_1.cameraRawFilterClassID };",
      `const desc = { _name: '', _classID: descriptor_1.cameraRawFilterClassID };
    if (settings._rawPsdEntries) desc[${slot}] = settings._rawPsdEntries;`],
  ],
};

// Validate every insertion point before changing either distribution.
const updates = [];
for (const folder of ['dist', 'dist-es']) {
  for (const [name, edits] of Object.entries(replacements)) {
    const path = require.resolve(`ag-psd/${folder}/${name}.js`);
    let source = readFileSync(path, 'utf8');
    if (source.includes(marker)) continue;
    for (const [from, to] of edits) {
      if (source.split(from).length !== 2) throw new Error('Unexpected ag-psd implementation in ' + path + ' at ' + from);
      source = source.replace(from, () => to);
    }
    updates.push([path, source + '\n' + marker + '\n']);
  }
}
for (const [path, contents] of updates) writeFileSync(path, contents);
