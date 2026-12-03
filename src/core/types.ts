/** CapLine 核心类型：规则、预设、编解码抽象与压缩结果。 */

export type OutputFormat = 'image/jpeg' | 'image/webp' | 'image/png';

export type ResizeRule =
  | { mode: 'original' }
  | { mode: 'maxEdge'; maxEdge: number }
  | { mode: 'maxWidth'; maxWidth: number }
  /** 精确宽高，默认居中裁切（cover）。 */
  | { mode: 'exact'; width: number; height: number }
  /** 等比缩放至宽高盒内（contain），不裁切。 */
  | { mode: 'fit'; width: number; height: number };

export interface CompressRule {
  targetBytes: number;
  format: OutputFormat;
  resize: ResizeRule;
  /** 超限时自动等比降分辨率。 */
  autoScale: boolean;
  /** 清除 EXIF / 隐私元数据。 */
  stripExif: boolean;
}

export type CompressStatus = 'passthrough' | 'ok' | 'ok_low_quality' | 'over_limit';

export type FixAction = 'enable-auto-scale' | 'convert-jpeg' | 'convert-webp';

/** 编码器抽象：浏览器实现基于 Canvas，单元测试可注入纯 JS 假实现。 */
export interface SourceImage {
  width: number;
  height: number;
  hasAlpha: boolean;
  handle: unknown;
}

export interface RenderSurface {
  width: number;
  height: number;
  handle: unknown;
}

export interface RenderOptions {
  width: number;
  height: number;
  /** true 时按目标比例居中裁切源图（cover）。 */
  crop: boolean;
  /** JPG 输出前铺纯白底，避免透明区域变黑。 */
  whiteBackground: boolean;
}

export interface CaplineCodec {
  decode(blob: Blob): Promise<SourceImage>;
  render(source: SourceImage, options: RenderOptions): Promise<RenderSurface>;
  encode(surface: RenderSurface, format: OutputFormat, quality: number): Promise<Blob>;
  /** maxColors 为 0 时无损；否则使用 upng-js 调色板量化。 */
  encodePng(surface: RenderSurface, maxColors: number): Promise<Blob>;
}

export interface CompressInput {
  blob: Blob;
  /** 原始文件名（含扩展名）。 */
  name: string;
  /** 显式 MIME；为空时回退到 blob.type。 */
  mime?: string;
}

export interface CompressHooks {
  onProgress?: (stage: CompressStage) => void;
}

export type CompressStage = 'read' | 'decode' | 'render' | 'encode' | 'shrink' | 'done';

export interface CompressResult {
  status: CompressStatus;
  blob: Blob;
  bytes: number;
  width: number;
  height: number;
  originalBytes: number;
  originalWidth: number;
  originalHeight: number;
  targetBytes: number;
  format: OutputFormat;
  /** 最终质量；PNG 量化为 null。 */
  quality: number | null;
  /** PNG 调色板颜色数；非 PNG 为 null。 */
  colors: number | null;
  /** 相对首次预处理尺寸的缩放比，1 表示未降分辨率。 */
  scale: number;
  outputName: string;
  minBytes: number | null;
  fixActions: FixAction[];
  warning: string | null;
  durationMs: number;
}

export interface Preset {
  id: 'kaobian' | 'zhengwu' | 'visa' | 'social';
  name: string;
  shortName: string;
  capLabel: string;
  targetBytes: number;
  format: OutputFormat;
  resize: ResizeRule;
  scenario: string;
  defaultCrop: boolean;
}

export interface CustomSettings {
  amount: number;
  unit: 'KB' | 'MB';
  format: OutputFormat;
  sizeMode: 'original' | 'maxEdge' | 'maxWidth' | 'exact';
  maxEdge: number;
  maxWidth: number;
  width: number;
  height: number;
  /** 指定宽高时的处理方式：居中裁切或等比放入框内。 */
  exactFit: 'crop' | 'fit';
}

export interface RuleSelection {
  presetId: Preset['id'] | 'custom';
  /** 考编预设：居中裁切或等比缩放。 */
  kaobianMode: 'crop' | 'fit';
  custom: CustomSettings;
  autoScale: boolean;
  stripExif: boolean;
}

export interface WorkerCompressRequest {
  kind: 'compress';
  id: number;
  blob: Blob;
  name: string;
  mime: string;
  rule: CompressRule;
}

export interface WorkerProgressMessage {
  id: number;
  kind: 'progress';
  stage: CompressStage;
}

export interface WorkerDoneMessage {
  id: number;
  kind: 'done';
  ok: true;
  result: CompressResult;
}

export interface WorkerFallbackMessage {
  id: number;
  kind: 'done';
  ok: false;
  fallback: boolean;
  error: string;
}

export type WorkerResponse = WorkerProgressMessage | WorkerDoneMessage | WorkerFallbackMessage;

export interface ZipEntry {
  name: string;
  blob: Blob;
}
