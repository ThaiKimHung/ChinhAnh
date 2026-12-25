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

// ag-psd normally converts CMYK through an RGB approximation. Keep its raw
// ink channels alongside the RGB display buffer, including black generation.
for (const folder of ['dist', 'dist-es']) {
  for (const [module, changes] of [
    ['psdReader', [
      ['function cmykToRgb(cmyk, rgb, removeMatte) {', `function cmykToRgb(cmyk, rgb, removeMatte) {
    const inks = rgb.inkData = new (cmyk.data instanceof Uint16Array ? Uint16Array : Uint8Array)(rgb.width * rgb.height * 4);`],
      ['(0, helpers_1.cmykToRgbValues)(c, m, y, k, out);', `inks[dst] = Math.round(c * srcMax);
        inks[dst + 1] = Math.round(m * srcMax);
        inks[dst + 2] = Math.round(y * srcMax);
        inks[dst + 3] = Math.round(k * srcMax);
        (0, helpers_1.cmykToRgbValues)(c, m, y, k, out);`],
    ]],
    ['psdWriter', [
      ['(0, helpers_1.rgbToCmykValues)(toNormalized(data[p]), toNormalized(data[p + 1]), toNormalized(data[p + 2]), cmyk);',
       `if (imageData.inkData) {
                const maxInk = imageData.inkData instanceof Uint16Array ? 65535 : 255;
                for (let j = 0; j < 4; j++) cmyk[j] = imageData.inkData[p + j] / maxInk;
            } else (0, helpers_1.rgbToCmykValues)(toNormalized(data[p]), toNormalized(data[p + 1]), toNormalized(data[p + 2]), cmyk);`],
    ]],
  ]) {
    const path = require.resolve(`ag-psd/${folder}/${module}.js`);
    let source = readFileSync(path, 'utf8');
    if (source.includes('// len-mau-cmyk-v1')) continue;
    for (const [from, to] of changes) {
      if (source.split(from).length !== 2) throw new Error('Unexpected CMYK implementation in ' + path);
      source = source.replace(from, () => to);
    }
    writeFileSync(path, source + '\n// len-mau-cmyk-v1\n');
  }
}

// Saving a large 16-bit document needs every picture at once, and copies the file into a buffer twice as large each
// time one is full. Let the caller compress the layers one by one (`encodeLayer`, given back as `layer.encoded`) and
// reserve the size at once (`reserve`), and write the planes of the merged picture one after the other.
for (const folder of ['dist', 'dist-es']) {
  for (const [module, changes] of [
    ['index', [[`function writePsdUint8Array(psd, options) {
    const writer = (0, psdWriter_1.createWriter)();`, `exports.encodeLayer = psdWriter_1.encodeLayer;
function writePsdUint8Array(psd, options) {
    const writer = (0, psdWriter_1.createWriter)(options && options.reserve);`]]],
    ['psdWriter', [
      ['const layersData = layers.map((l, i) => getChannels(writer, l, i === 0, options));',
       'const layersData = layers.map((l, i) => l.encoded ? Object.assign({}, l.encoded, { layer: l }) : getChannels(writer, l, i === 0, options));'],
      ['parts.push((0, helpers_1.planarToBytes)(c));', 'writeBytes(writer, (0, helpers_1.planarToBytes)(c));'],
      ['function getLayerDimentions(', `exports.encodeLayer = function (layer, background, options) {
    return getChannels({ tempBuffer: new Uint8Array(getLargestLayerSize([layer], !!options.psb)) }, layer, background, options);
};
function getLayerDimentions(`],
    ]],
  ]) {
    const path = require.resolve(`ag-psd/${folder}/${module}.js`);
    let source = readFileSync(path, 'utf8');
    if (source.includes('// len-mau-memory-v1')) continue;
    for (const [from, to] of changes) {
      if (source.split(from).length !== 2) throw new Error('Unexpected writer implementation in ' + path + ' at ' + from);
      source = source.replace(from, () => to);
    }
    writeFileSync(path, source + '\n// len-mau-memory-v1\n');
  }
}
