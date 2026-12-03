import type {
  CompressRule,
  CustomSettings,
  OutputFormat,
  Preset,
  RuleSelection,
} from './types';

const KB = 1024;
const MB = 1024 * 1024;

export const PRESETS: Preset[] = [
  {
    id: 'kaobian',
    name: '考编 / 教资报名照',
    shortName: '考编报名照',
    capLabel: '≤ 200 KB',
    targetBytes: 200 * KB,
    format: 'image/jpeg',
    resize: { mode: 'exact', width: 295, height: 413 },
    scenario: '国考、省考、教资、事业单位、四六级报名',
    defaultCrop: true,
  },
  {
    id: 'zhengwu',
    name: '政务 / 证件扫描件',
    shortName: '政务材料',
    capLabel: '≤ 500 KB',
    targetBytes: 500 * KB,
    format: 'image/jpeg',
    resize: { mode: 'maxEdge', maxEdge: 1600 },
    scenario: '医保、社保、居住证、学信网与办事材料',
    defaultCrop: false,
  },
  {
    id: 'visa',
    name: '签证 / 护照照片',
    shortName: '签证照片',
    capLabel: '≤ 300 KB',
    targetBytes: 300 * KB,
    format: 'image/jpeg',
    resize: { mode: 'exact', width: 600, height: 800 },
    scenario: '护照、签证与国际考试上传',
    defaultCrop: true,
  },
  {
    id: 'social',
    name: '小红书 / 公众号配图',
    shortName: '自媒体配图',
    capLabel: '≤ 2 MB',
    targetBytes: 2 * MB,
    format: 'image/jpeg',
    resize: { mode: 'maxWidth', maxWidth: 1200 },
    scenario: '自媒体、电商主图、长文配图',
    defaultCrop: false,
  },
];

export const DEFAULT_CUSTOM: CustomSettings = {
  amount: 500,
  unit: 'KB',
  format: 'image/jpeg',
  sizeMode: 'original',
  maxEdge: 1600,
  maxWidth: 1200,
  width: 1080,
  height: 1440,
  exactFit: 'crop',
};

export const DEFAULT_SELECTION: RuleSelection = {
  presetId: 'kaobian',
  kaobianMode: 'crop',
  custom: DEFAULT_CUSTOM,
  autoScale: true,
  stripExif: false,
};

export function getPreset(id: Preset['id']): Preset {
  const preset = PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`未知预设：${id}`);
  return preset;
}

export function buildRule(selection: RuleSelection): CompressRule {
  let rule: CompressRule;

  if (selection.presetId === 'custom') {
    const custom = selection.custom;
    const amount = Number.isFinite(custom.amount) ? Math.max(0.1, custom.amount) : 0.1;
    const targetBytes = Math.round(amount * (custom.unit === 'MB' ? MB : KB));
    const resize =
      custom.sizeMode === 'original'
        ? ({ mode: 'original' } as const)
        : custom.sizeMode === 'maxEdge'
          ? ({ mode: 'maxEdge', maxEdge: Math.max(16, Math.round(custom.maxEdge)) } as const)
          : custom.sizeMode === 'maxWidth'
            ? ({ mode: 'maxWidth', maxWidth: Math.max(16, Math.round(custom.maxWidth)) } as const)
            : custom.exactFit === 'fit'
              ? ({
                  mode: 'fit',
                  width: Math.max(16, Math.round(custom.width)),
                  height: Math.max(16, Math.round(custom.height)),
                } as const)
              : ({
                  mode: 'exact',
                  width: Math.max(16, Math.round(custom.width)),
                  height: Math.max(16, Math.round(custom.height)),
                } as const);
    rule = {
      targetBytes,
      format: custom.format,
      resize,
      autoScale: selection.autoScale,
      stripExif: selection.stripExif,
    };
  } else {
    const preset = getPreset(selection.presetId);
    const resize =
      preset.id === 'kaobian' && selection.kaobianMode === 'fit'
        ? ({ mode: 'fit', width: 295, height: 413 } as const)
        : preset.resize;
    rule = {
      targetBytes: preset.targetBytes,
      format: preset.format,
      resize,
      autoScale: selection.autoScale,
      stripExif: selection.stripExif,
    };
  }

  return rule;
}

/** 展示用体积，保留一位小数，体现卡线精密感。 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${(bytes / MB).toFixed(2)} MB`;
}

/** 文件名用紧凑体积：498KB / 1.9MB。 */
export function formatCompactSize(bytes: number): string {
  if (bytes < MB) return `${Math.round(bytes / KB)}KB`;
  return `${(bytes / MB).toFixed(1)}MB`;
}

export function extensionForFormat(format: OutputFormat): 'jpg' | 'webp' | 'png' {
  if (format === 'image/jpeg') return 'jpg';
  if (format === 'image/webp') return 'webp';
  return 'png';
}

export function formatLabel(format: OutputFormat): string {
  if (format === 'image/jpeg') return 'JPG';
  if (format === 'image/webp') return 'WebP';
  return 'PNG';
}

/** 自动命名：{原文件名}_{成品体积}.{ext}。 */
export function buildOutputName(
  originalName: string,
  bytes: number,
  format: OutputFormat,
): string {
  const withoutExt = originalName.replace(/\.[^./\\]+$/, '');
  const base =
    withoutExt.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').trim() || 'image';
  return `${base}_${formatCompactSize(bytes)}.${extensionForFormat(format)}`;
}

export function formatDimensions(width: number, height: number): string {
  return `${width} × ${height}`;
}

export function formatRatio(originalBytes: number, bytes: number): string {
  if (bytes <= 0 || originalBytes <= 0) return '—';
  const ratio = originalBytes / bytes;
  if (ratio < 1.05) return '—';
  return `${ratio.toFixed(1)}x`;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export const SUPPORTED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

export function mimeFromName(name: string): string {
  const match = /\.([^.]+)$/.exec(name);
  if (!match) return '';
  return MIME_BY_EXT[match[1].toLowerCase()] ?? '';
}

export function resolveMime(file: { name: string; type: string }): string {
  if (file.type && SUPPORTED_MIME.has(file.type)) return file.type;
  return mimeFromName(file.name) || file.type;
}
