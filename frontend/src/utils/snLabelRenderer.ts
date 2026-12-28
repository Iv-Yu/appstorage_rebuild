/**
 * SN Label Vector Renderer & Layout Presets (Pure React SVG data, zero raw HTML)
 * - QR Code via qrcode-generator
 * - 1D Barcode (Code 128) via @zxing/library MultiFormatWriter
 * - Paper presets: A4 Sticker Grid & Small Thermal Labels
 */

import qrcode from 'qrcode-generator';

export type SnLabelCodeMode = 'qr' | 'barcode' | 'text';
export type SnLabelPaperMode = 'a4' | 'thermal';

export interface A4GridPreset {
  id: '3x8' | '3x10' | '2x6';
  label: string;
  cols: number;
  rows: number;
  marginXmm: number;
  marginYmm: number;
  gapXmm: number;
  gapYmm: number;
}

export interface ThermalPreset {
  id: '50x30' | '40x30' | '58x40' | '33x15' | 'custom';
  label: string;
  widthMm: number;
  heightMm: number;
}

export const A4_GRID_PRESETS: A4GridPreset[] = [
  { id: '3x8', label: '3 × 8 (24 label/lembar)', cols: 3, rows: 8, marginXmm: 7, marginYmm: 13, gapXmm: 3, gapYmm: 2 },
  { id: '3x10', label: '3 × 10 (30 label/lembar)', cols: 3, rows: 10, marginXmm: 7, marginYmm: 12, gapXmm: 3, gapYmm: 1.5 },
  { id: '2x6', label: '2 × 6 (12 label/lembar)', cols: 2, rows: 6, marginXmm: 8, marginYmm: 13, gapXmm: 4, gapYmm: 3 }
];

export const THERMAL_PRESETS: ThermalPreset[] = [
  { id: '50x30', label: '50 × 30 mm', widthMm: 50, heightMm: 30 },
  { id: '40x30', label: '40 × 30 mm', widthMm: 40, heightMm: 30 },
  { id: '58x40', label: '58 × 40 mm', widthMm: 58, heightMm: 40 },
  { id: '33x15', label: '33 × 15 mm (Mini)', widthMm: 33, heightMm: 15 },
  { id: 'custom', label: 'Ukuran Kustom', widthMm: 50, heightMm: 30 }
];

export const THERMAL_MIN_WIDTH_MM = 20;
export const THERMAL_MAX_WIDTH_MM = 120;
export const THERMAL_MIN_HEIGHT_MM = 12;
export const THERMAL_MAX_HEIGHT_MM = 120;

export const MAX_COPIES_PER_LABEL = 20;

export interface QrVectorData {
  size: number;
  path: string;
}

export interface BarcodeVectorData {
  width: number;
  bars: Array<{ x: number; w: number }>;
}

// Tabel lebar bar/space standar ISO/IEC 15417 Code 128 (indeks 0..106)
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

const CODE128_START_B = 104;
const CODE128_STOP = 106;
const CODE128_QUIET_ZONE = 10;

const qrCache = new Map<string, QrVectorData | null>();
const barcodeCache = new Map<string, BarcodeVectorData | null>();

/**
 * Menghasilkan path SVG vektor QR Code tajam (tanpa margin internal berlebih).
 */
export function buildQrVector(value: string): QrVectorData | null {
  const clean = String(value || '').trim();
  if (!clean) return null;
  if (qrCache.has(clean)) return qrCache.get(clean) ?? null;

  try {
    const q = qrcode(0, 'M');
    q.addData(clean);
    q.make();
    const count = q.getModuleCount();
    let path = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (q.isDark(r, c)) {
          path += `M${c} ${r}h1v1h-1z`;
        }
      }
    }
    const result: QrVectorData = { size: count, path };
    qrCache.set(clean, result);
    return result;
  } catch {
    qrCache.set(clean, null);
    return null;
  }
}

/**
 * Memeriksa apakah teks dapat dienkode oleh Code 128B standar (ASCII cetak 0x20..0x7E).
 */
export function isCode128Supported(value: string): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

/**
 * Menghasilkan batang SVG vektor Barcode 1D (Code 128B, ISO/IEC 15417) beserta checksum mod-103.
 * Mengembalikan null bila karakter di luar dukungan Code 128B.
 */
export function buildCode128Vector(value: string): BarcodeVectorData | null {
  const clean = String(value || '').trim();
  if (!clean || !isCode128Supported(clean)) return null;
  if (barcodeCache.has(clean)) return barcodeCache.get(clean) ?? null;

  const symbols: number[] = [CODE128_START_B];
  let checksum = CODE128_START_B;

  for (let i = 0; i < clean.length; i++) {
    const symVal = clean.charCodeAt(i) - 32;
    symbols.push(symVal);
    checksum += symVal * (i + 1);
  }

  symbols.push(checksum % 103);
  symbols.push(CODE128_STOP);

  const bars: Array<{ x: number; w: number }> = [];
  let cursor = CODE128_QUIET_ZONE;

  for (const sym of symbols) {
    const pattern = CODE128_PATTERNS[sym];
    if (!pattern) return null;
    for (let idx = 0; idx < pattern.length; idx++) {
      const moduleWidth = Number(pattern[idx]);
      if (idx % 2 === 0) {
        bars.push({ x: cursor, w: moduleWidth });
      }
      cursor += moduleWidth;
    }
  }

  const totalWidth = cursor + CODE128_QUIET_ZONE;
  const result: BarcodeVectorData = { width: totalWidth, bars };
  barcodeCache.set(clean, result);
  return result;
}

export function getA4CellSizeMm(preset: A4GridPreset): { widthMm: number; heightMm: number } {
  const availW = 210 - preset.marginXmm * 2 - preset.gapXmm * (preset.cols - 1);
  const availH = 297 - preset.marginYmm * 2 - preset.gapYmm * (preset.rows - 1);
  return {
    widthMm: Number((availW / preset.cols).toFixed(2)),
    heightMm: Number((availH / preset.rows).toFixed(2))
  };
}

export function isValidThermalDimension(widthMm: number, heightMm: number): boolean {
  return (
    Number.isFinite(widthMm) &&
    Number.isFinite(heightMm) &&
    widthMm >= THERMAL_MIN_WIDTH_MM &&
    widthMm <= THERMAL_MAX_WIDTH_MM &&
    heightMm >= THERMAL_MIN_HEIGHT_MM &&
    heightMm <= THERMAL_MAX_HEIGHT_MM
  );
}
