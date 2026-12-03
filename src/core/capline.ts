import type {
  CaplineCodec,
  CompressHooks,
  CompressInput,
  CompressResult,
  CompressRule,
  FixAction,
  OutputFormat,
  ResizeRule,
  SourceImage,
} from './types';
import { buildOutputName, mimeFromName } from './presets';

const MIN_QUALITY = 0.4;
const MAX_QUALITY = 0.96;
const EARLY_STOP_RATIO = 0.96;
const MAX_SHRINK_ROUNDS = 4;
const LOW_QUALITY_THRESHOLD = 0.55;
const LOW_SCALE_THRESHOLD = 0.5;
const PNG_PALETTE_STEPS = [0, 256, 128, 64, 32, 16] as const;

interface Dims {
  width: number;
  height: number;
}

interface TargetDims extends Dims {
  crop: boolean;
}

interface EncodedAttempt {
  blob: Blob;
  size: number;
  quality: number | null;
  colors: number | null;
}

interface SearchResult {
  best: EncodedAttempt | null;
  min: EncodedAttempt;
}

function normalizeMime(mime: string): string {
  if (mime === 'image/jpg') return 'image/jpeg';
  if (mime === 'image/x-png') return 'image/png';
  return mime;
}

function formatMatches(mime: string, format: OutputFormat): boolean {
  return normalizeMime(mime) === format;
}

function computeTargetDims(source: Dims, resize: ResizeRule): TargetDims {
  const { width: sw, height: sh } = source;
  switch (resize.mode) {
    case 'original':
      return { width: sw, height: sh, crop: false };
    case 'maxEdge': {
      const factor = Math.min(1, resize.maxEdge / Math.max(sw, sh));
      return {
        width: Math.max(1, Math.round(sw * factor)),
        height: Math.max(1, Math.round(sh * factor)),
        crop: false,
      };
    }
    case 'maxWidth': {
      const factor = Math.min(1, resize.maxWidth / sw);
      return {
        width: Math.max(1, Math.round(sw * factor)),
        height: Math.max(1, Math.round(sh * factor)),
        crop: false,
      };
    }
    case 'exact':
      return { width: resize.width, height: resize.height, crop: true };
    case 'fit': {
      const factor = Math.min(1, resize.width / sw, resize.height / sh);
      return {
        width: Math.max(1, Math.round(sw * factor)),
        height: Math.max(1, Math.round(sh * factor)),
        crop: false,
      };
    }
  }
}

function dimsConform(source: Dims, resize: ResizeRule): boolean {
  switch (resize.mode) {
    case 'original':
      return true;
    case 'maxEdge':
      return Math.max(source.width, source.height) <= resize.maxEdge;
    case 'maxWidth':
      return source.width <= resize.maxWidth;
    case 'exact':
      return source.width === resize.width && source.height === resize.height;
    case 'fit':
      return source.width <= resize.width && source.height <= resize.height;
  }
}

async function searchLossy(
  codec: CaplineCodec,
  surface: Awaited<ReturnType<CaplineCodec['render']>>,
  format: OutputFormat,
  targetBytes: number,
): Promise<SearchResult> {
  // 先试质量上限：多数场景（尤其是已缩小到证件照尺寸）可直接以最高质量达标。
  const ceilingBlob = await codec.encode(surface, format, MAX_QUALITY);
  const ceiling: EncodedAttempt = {
    blob: ceilingBlob,
    size: ceilingBlob.size,
    quality: MAX_QUALITY,
    colors: null,
  };
  if (ceiling.size <= targetBytes) {
    return { best: ceiling, min: ceiling };
  }

  // 质量下限仍超限：无需继续二分。
  const floorBlob = await codec.encode(surface, format, MIN_QUALITY);
  const floor: EncodedAttempt = {
    blob: floorBlob,
    size: floorBlob.size,
    quality: MIN_QUALITY,
    colors: null,
  };
  if (floor.size > targetBytes) {
    return { best: null, min: ceiling.size < floor.size ? ceiling : floor };
  }

  let best = floor;
  let min = ceiling.size < floor.size ? ceiling : floor;
  let lo = MIN_QUALITY;
  let hi = MAX_QUALITY;

  // 共 2 次锚点 + 最多 6 轮二分，合计不超过 8 轮。
  for (let round = 0; round < 6; round += 1) {
    const quality = (lo + hi) / 2;
    const blob = await codec.encode(surface, format, quality);
    const attempt: EncodedAttempt = {
      blob,
      size: blob.size,
      quality,
      colors: null,
    };
    if (blob.size <= targetBytes) {
      best = attempt;
      // 已进入红线下方 96% 区间，继续二分收益很小，提前终止。
      if (blob.size >= targetBytes * EARLY_STOP_RATIO) break;
      lo = quality;
    } else {
      if (blob.size < min.size) min = attempt;
      hi = quality;
    }
  }

  return { best, min };
}

async function searchPng(
  codec: CaplineCodec,
  surface: Awaited<ReturnType<CaplineCodec['render']>>,
  targetBytes: number,
): Promise<SearchResult> {
  let min: EncodedAttempt | null = null;

  for (const colors of PNG_PALETTE_STEPS) {
    const blob = await codec.encodePng(surface, colors);
    const attempt: EncodedAttempt = {
      blob,
      size: blob.size,
      quality: null,
      colors,
    };
    if (blob.size <= targetBytes) {
      return { best: attempt, min: min && min.size < attempt.size ? min : attempt };
    }
    if (!min || blob.size < min.size) min = attempt;
  }

  if (!min) throw new Error('PNG 编码失败');
  return { best: null, min };
}

function applyDownscale(
  dims: Dims,
  targetBytes: number,
  currentBytes: number,
): Dims {
  const factor = Math.min(0.92, Math.sqrt(targetBytes / currentBytes) * 0.94);
  return {
    width: Math.max(1, Math.round(dims.width * factor)),
    height: Math.max(1, Math.round(dims.height * factor)),
  };
}

function collectFixActions(rule: CompressRule): FixAction[] {
  const actions: FixAction[] = [];
  if (!rule.autoScale) actions.push('enable-auto-scale');
  if (rule.format === 'image/png') {
    actions.push('convert-jpeg', 'convert-webp');
  }
  return actions;
}

function makeResult(
  rule: CompressRule,
  input: CompressInput,
  base: {
    blob: Blob;
    quality: number | null;
    colors: number | null;
    width: number;
    height: number;
    scale: number;
    minBytes: number | null;
    status: CompressResult['status'];
    warning: string | null;
    originalWidth: number;
    originalHeight: number;
  },
  startedAt: number,
): CompressResult {
  const actions = base.status === 'over_limit' ? collectFixActions(rule) : [];
  return {
    status: base.status,
    blob: base.blob,
    bytes: base.blob.size,
    width: base.width,
    height: base.height,
    originalBytes: input.blob.size,
    originalWidth: base.originalWidth,
    originalHeight: base.originalHeight,
    targetBytes: rule.targetBytes,
    format: rule.format,
    quality: base.quality,
    colors: base.colors,
    scale: base.scale,
    outputName: buildOutputName(input.name, base.blob.size, rule.format),
    minBytes: base.minBytes,
    fixActions: actions,
    warning: base.warning,
    durationMs: Math.round(Date.now() - startedAt),
  };
}

export async function compressImage(
  input: CompressInput,
  rule: CompressRule,
  codec: CaplineCodec,
  hooks: CompressHooks = {},
): Promise<CompressResult> {
  const startedAt = Date.now();
  const mime = normalizeMime(input.mime || input.blob.type || mimeFromName(input.name));

  hooks.onProgress?.('read');
  const headBytes = new Uint8Array(
    await input.blob.slice(0, Math.min(input.blob.size, 2 * 1024 * 1024)).arrayBuffer(),
  );
  const hasMeta = hasPrivacyMetadata(headBytes, mime);
  const needsStrip = rule.stripExif && hasMeta;
  const headerDims = readImageSize(headBytes, mime);
  const orientation = mime === 'image/jpeg' ? readJpegOrientation(headBytes) : null;
  const orientationNeutral = orientation === null || orientation === 1;

  if (
    input.blob.size <= rule.targetBytes &&
    formatMatches(mime, rule.format) &&
    !needsStrip &&
    orientationNeutral &&
    headerDims !== null &&
    dimsConform(headerDims, rule.resize)
  ) {
    hooks.onProgress?.('done');
    return makeResult(
      rule,
      input,
      {
        blob: input.blob,
        quality: null,
        colors: null,
        width: headerDims.width,
        height: headerDims.height,
        scale: 1,
        minBytes: null,
        status: 'passthrough',
        warning: '原图已同时满足体积、格式与尺寸要求，未重压。',
        originalWidth: headerDims.width,
        originalHeight: headerDims.height,
      },
      startedAt,
    );
  }

  hooks.onProgress?.('decode');
  const source: SourceImage = await codec.decode(input.blob);
  const initial = computeTargetDims({ width: source.width, height: source.height }, rule.resize);

  let width = initial.width;
  let height = initial.height;
  let shrinkRounds = 0;
  let appliedScale = 1;
  let last: SearchResult | null = null;

  for (;;) {
    hooks.onProgress?.('render');
    const surface = await codec.render(source, {
      width,
      height,
      crop: initial.crop,
      whiteBackground: rule.format === 'image/jpeg',
    });

    hooks.onProgress?.('encode');
    const search =
      rule.format === 'image/png'
        ? await searchPng(codec, surface, rule.targetBytes)
        : await searchLossy(codec, surface, rule.format, rule.targetBytes);
    last = search;

    if (search.best) {
      const best = search.best;
      const lowQuality =
        (best.quality !== null && best.quality < LOW_QUALITY_THRESHOLD) ||
        appliedScale < LOW_SCALE_THRESHOLD;
      hooks.onProgress?.('done');
      return makeResult(
        rule,
        input,
        {
          blob: best.blob,
          quality: best.quality,
          colors: best.colors,
          width,
          height,
          scale: appliedScale,
          minBytes: null,
          status: lowQuality ? 'ok_low_quality' : 'ok',
          warning: lowQuality
            ? '已严格压进红线，但画质压得较狠，建议点开前后对比检查文字边缘。'
            : null,
          originalWidth: source.width,
          originalHeight: source.height,
        },
        startedAt,
      );
    }

    // 精确宽高（如 295×413 报名照）是硬性要求，不允许通过降低尺寸破坏规格。
    const dimsLocked = rule.resize.mode === 'exact';
    if (!rule.autoScale || dimsLocked || shrinkRounds >= MAX_SHRINK_ROUNDS) break;

    const current = search.min.size;
    if (current <= 0) break;
    const next = applyDownscale({ width, height }, rule.targetBytes, current);
    if ((next.width >= width && next.height >= height) || next.width < 8 || next.height < 8) {
      break;
    }

    shrinkRounds += 1;
    width = next.width;
    height = next.height;
    appliedScale = width / initial.width;
    hooks.onProgress?.('shrink');
  }

  const min = last?.min;
  if (!min) throw new Error('压缩未产生任何编码结果');

  hooks.onProgress?.('done');
  return makeOverLimit(rule, input, min, width, height, appliedScale, source, startedAt);
}

function makeOverLimit(
  rule: CompressRule,
  input: CompressInput,
  min: EncodedAttempt,
  width: number,
  height: number,
  scale: number,
  source: SourceImage,
  startedAt: number,
): CompressResult {
  const fixActions = collectFixActions(rule);
  const warning = !rule.autoScale
    ? '已压到当前质量下限仍超出目标体积，可一键开启自动降分辨率。'
    : rule.format === 'image/png'
      ? 'PNG 已量化到 16 色仍超出目标体积，建议一键转为 JPG 或 WebP。'
      : '已降到最小可用尺寸仍超出目标体积，请放宽红线或改用更小的尺寸。';
  return {
    status: 'over_limit',
    blob: min.blob,
    bytes: min.blob.size,
    width,
    height,
    originalBytes: input.blob.size,
    originalWidth: source.width,
    originalHeight: source.height,
    targetBytes: rule.targetBytes,
    format: rule.format,
    quality: min.quality,
    colors: min.colors,
    scale,
    outputName: buildOutputName(input.name, min.blob.size, rule.format),
    minBytes: min.size,
    fixActions,
    warning,
    durationMs: Math.round(Date.now() - startedAt),
  };
}

/* ------------------------------------------------------------------ */
/* 轻量头部解析：体积直通判定与隐私元数据检测                          */
/* ------------------------------------------------------------------ */

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && start + i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function startsWithAscii(bytes: Uint8Array, start: number, text: string): boolean {
  if (start + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[start + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

function readI32LE(bytes: Uint8Array, offset: number): number {
  const value = readU32LE(bytes, offset);
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function readImageSize(bytes: Uint8Array, mime: string): Dims | null {
  const type = normalizeMime(mime);
  if (type === 'image/png') return readPngSize(bytes);
  if (type === 'image/jpeg') return readJpegSize(bytes);
  if (type === 'image/webp') return readWebpSize(bytes);
  if (type === 'image/bmp') return readBmpSize(bytes);
  return null;
}

function readPngSize(bytes: Uint8Array): Dims | null {
  if (bytes.length < 24) return null;
  if (!startsWithAscii(bytes, 1, 'PNG')) return null;
  if (ascii(bytes, 12, 4) !== 'IHDR') return null;
  return {
    width: readU32BE(bytes, 16),
    height: readU32BE(bytes, 20),
  };
}

function readBmpSize(bytes: Uint8Array): Dims | null {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  return {
    width: Math.abs(readI32LE(bytes, 18)),
    height: Math.abs(readI32LE(bytes, 22)),
  };
}

function readJpegSize(bytes: Uint8Array): Dims | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = readU16BE(bytes, offset + 2);
    if (length < 2) break;
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof && offset + 9 <= bytes.length) {
      return {
        height: readU16BE(bytes, offset + 5),
        width: readU16BE(bytes, offset + 7),
      };
    }
    offset += 2 + length;
  }
  return null;
}

function readWebpSize(bytes: Uint8Array): Dims | null {
  if (bytes.length < 30) return null;
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
  const chunk = ascii(bytes, 12, 4);
  if (chunk === 'VP8X') {
    return {
      width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16),
      height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16),
    };
  }
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return {
      width: readU16LE(bytes, 26) & 0x3fff,
      height: readU16LE(bytes, 28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return null;
    const bits = readU32LE(bytes, 21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  return null;
}

/** 找到 EXIF APP1 段的 TIFF 起始偏移；无 EXIF 返回 null。 */
function findJpegExif(bytes: Uint8Array): number | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = readU16BE(bytes, offset + 2);
    if (length < 2) break;
    const dataStart = offset + 4;
    if (marker === 0xe1 && startsWithAscii(bytes, dataStart, 'Exif\u0000\u0000')) {
      return dataStart + 6;
    }
    offset += 2 + length;
  }
  return null;
}

/** 读取 JPEG EXIF Orientation；无 EXIF 返回 null，解析失败返回 0。 */
export function readJpegOrientation(bytes: Uint8Array): number | null {
  const tiff = findJpegExif(bytes);
  if (tiff === null) return null;
  if (tiff + 8 > bytes.length) return 0;
  const little = ascii(bytes, tiff, 2) === 'II';
  const big = ascii(bytes, tiff, 2) === 'MM';
  if (!little && !big) return 0;
  const read16 = (offset: number) => (little ? readU16LE(bytes, offset) : readU16BE(bytes, offset));
  const read32 = (offset: number) => {
    if (little) return readU32LE(bytes, offset);
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  };
  if (read16(tiff + 2) !== 42) return 0;
  const ifdOffset = read32(tiff + 4);
  const ifd = tiff + ifdOffset;
  if (ifd + 2 > bytes.length) return 0;
  const count = read16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > bytes.length) return 0;
    if (read16(entry) === 0x0112) {
      const type = read16(entry + 2);
      const valueCount = read32(entry + 4);
      if (type !== 3 || valueCount < 1) return 0;
      const value = read16(entry + 8);
      return value >= 1 && value <= 8 ? value : 0;
    }
  }
  // 有 EXIF 但未写 Orientation 时，TIFF 默认按 1（正常方向）处理。
  return 1;
}

export function hasPrivacyMetadata(bytes: Uint8Array, mime: string): boolean {
  const type = normalizeMime(mime);
  if (type === 'image/jpeg') return jpegHasMetadata(bytes);
  if (type === 'image/png') return pngHasMetadata(bytes);
  if (type === 'image/webp') return webpHasMetadata(bytes);
  return false;
}

function jpegHasMetadata(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = readU16BE(bytes, offset + 2);
    if (length < 2) break;
    const dataStart = offset + 4;
    if (marker === 0xe1) {
      if (
        startsWithAscii(bytes, dataStart, 'Exif\u0000\u0000') ||
        startsWithAscii(bytes, dataStart, 'http://ns.adobe.com/xap/1.0/\u0000')
      ) {
        return true;
      }
    }
    if (marker === 0xed || marker === 0xfe) return true;
    offset += 2 + length;
  }
  return false;
}

function pngHasMetadata(bytes: Uint8Array): boolean {
  if (bytes.length < 24 || !startsWithAscii(bytes, 1, 'PNG')) return false;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    if (type === 'IEND') break;
    if (type === 'eXIf' || type === 'tEXt' || type === 'iTXt' || type === 'zTXt' || type === 'tIME') {
      return true;
    }
    if (length > bytes.length) break;
    offset += 12 + length;
  }
  return false;
}

function webpHasMetadata(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
    return false;
  }
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourcc = ascii(bytes, offset, 4);
    const size = readU32LE(bytes, offset + 4);
    if (fourcc === 'EXIF' || fourcc === 'XMP ') return true;
    offset += 8 + size + (size % 2);
  }
  return false;
}
