import { DEFAULT_ADJUSTMENTS, DEFAULT_HSL } from './imagePipeline.js';

export const PRESET_FILE_FORMAT = 'lk-magic-presets';
export const MAX_PRESET_FILE_BYTES = 1024 * 1024;
export const MAX_IMPORTED_PRESETS = 200;
export const PRESET_CATEGORIES = [
  { id: 'all', name: 'Tất cả' },
  { id: 'portrait', name: 'Chân dung' },
  { id: 'wedding', name: 'Ảnh cưới' },
  { id: 'film', name: 'Film' },
  { id: 'creative', name: 'Sáng tạo' },
  { id: 'personal', name: 'Cá nhân' },
  { id: 'favorites', name: 'Yêu thích' },
];

const CATEGORIES = {
  'studio-clean': 'portrait', 'bright-portrait': 'portrait',
  'korean-wedding': 'wedding', 'golden-hour': 'wedding',
  'classic-film': 'film', 'cool-cyber': 'creative', 'artistic-bw': 'creative',
};
const POSITIVE = new Set(['fade', 'grain', 'sharpen', 'vignette']);

export function presetCategory(preset) {
  return CATEGORIES[preset.id] || (preset.id === 'original' ? 'all' : 'personal');
}

export function normalizePresetValues(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Thông số preset không hợp lệ.');
  const result = { ...DEFAULT_ADJUSTMENTS, hsl: {} };
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(DEFAULT_ADJUSTMENTS, key)) throw new Error(`Thông số không hỗ trợ: ${key}.`);
  }
  for (const key of Object.keys(DEFAULT_ADJUSTMENTS)) {
    if (key === 'hsl') continue;
    const value = Object.hasOwn(values, key) ? values[key] : 0;
    const min = POSITIVE.has(key) ? 0 : key === 'clarity' ? -50 : -100;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > 100) {
      throw new Error(`Thông số ${key} phải nằm trong ${min}…100.`);
    }
    result[key] = value;
  }
  const hsl = Object.hasOwn(values, 'hsl') ? values.hsl : {};
  if (!hsl || typeof hsl !== 'object' || Array.isArray(hsl)) throw new Error('HSL không hợp lệ.');
  for (const key of Object.keys(hsl)) {
    if (!Object.hasOwn(DEFAULT_HSL, key)) throw new Error(`Kênh HSL không hỗ trợ: ${key}.`);
  }
  for (const key of Object.keys(DEFAULT_HSL)) {
    const band = Object.hasOwn(hsl, key) ? hsl[key] : [0, 0, 0];
    if (!Array.isArray(band) || band.length !== 3 || band.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < -100 || v > 100)) {
      throw new Error(`Kênh HSL ${key} phải có ba giá trị trong -100…100.`);
    }
    result.hsl[key] = [...band];
  }
  return result;
}

export function validatePreset(preset) {
  if (!preset || typeof preset !== 'object' || typeof preset.name !== 'string' || !preset.name.trim() || preset.name.trim().length > 80) {
    throw new Error('Tên preset phải có từ 1 đến 80 ký tự.');
  }
  return { name: preset.name.trim(), values: normalizePresetValues(preset.values) };
}

export function parsePresetFile(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_PRESET_FILE_BYTES) throw new Error('Tệp preset tối đa 1 MB.');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Tệp JSON không hợp lệ.'); }
  if (data?.format !== PRESET_FILE_FORMAT || data?.version !== 1) throw new Error('Chỉ hỗ trợ bộ preset LK Magic JSON phiên bản 1.');
  if (!Array.isArray(data.presets) || !data.presets.length || data.presets.length > MAX_IMPORTED_PRESETS) throw new Error('Mỗi bộ cần có từ 1 đến 200 preset.');
  return data.presets.map(validatePreset);
}

export function serializePresetFile(presets) {
  const text = JSON.stringify({ format: PRESET_FILE_FORMAT, version: 1, presets: presets.map(validatePreset) }, null, 2);
  parsePresetFile(text);
  return text;
}

export function matchesPresetSearch(preset, search) {
  const normalize = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  return normalize(preset.name).includes(normalize(search.trim()));
}
