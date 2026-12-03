import UPNG from 'upng-js';
import type {
  CaplineCodec,
  OutputFormat,
  RenderOptions,
  RenderSurface,
  SourceImage,
} from './types';

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type AnyContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const ALPHA_MIME = new Set(['image/png', 'image/webp', 'image/avif']);

export interface CodecOptions {
  /** true 时强制使用 OffscreenCanvas（Worker），false 时强制 HTMLCanvasElement（主线程降级）。 */
  offscreen: boolean;
}

function createCanvas(width: number, height: number, offscreen: boolean): AnyCanvas {
  if (offscreen) {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('当前环境不支持 OffscreenCanvas');
    }
    return new OffscreenCanvas(width, height);
  }
  if (typeof document === 'undefined') {
    throw new Error('当前环境没有 DOM，无法创建 Canvas');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function getContext(canvas: AnyCanvas): AnyContext {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法获取 2D 绘图上下文');
  return ctx as AnyContext;
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败，文件可能已损坏或格式不受支持'));
    image.src = url;
  });
}

async function decodeWithImageElement(blob: Blob): Promise<SourceImage> {
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadHtmlImage(url);
    return {
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      hasAlpha: ALPHA_MIME.has(blob.type),
      handle: image,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createBrowserCodec(options: CodecOptions): CaplineCodec {
  return {
    async decode(blob: Blob): Promise<SourceImage> {
      if (typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
          return {
            width: bitmap.width,
            height: bitmap.height,
            hasAlpha: ALPHA_MIME.has(blob.type),
            handle: bitmap,
          };
        } catch {
          // 某些浏览器对个别格式的 createImageBitmap 支持不完整，降级到 <img>。
        }
      }
      return decodeWithImageElement(blob);
    },

    async render(source: SourceImage, renderOptions: RenderOptions): Promise<RenderSurface> {
      const { width, height, crop, whiteBackground } = renderOptions;
      const canvas = createCanvas(width, height, options.offscreen);
      const ctx = getContext(canvas);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (whiteBackground) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
      }

      const image = source.handle as CanvasImageSource;
      if (crop) {
        // 居中裁切：保持目标宽高比，再从源图中央取景。
        const sourceAspect = source.width / source.height;
        const targetAspect = width / height;
        let sx = 0;
        let sy = 0;
        let sw = source.width;
        let sh = source.height;
        if (sourceAspect > targetAspect) {
          sw = source.height * targetAspect;
          sx = (source.width - sw) / 2;
        } else if (sourceAspect < targetAspect) {
          sh = source.width / targetAspect;
          sy = (source.height - sh) / 2;
        }
        ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
      } else {
        ctx.drawImage(image, 0, 0, source.width, source.height, 0, 0, width, height);
      }

      return { width, height, handle: canvas };
    },

    async encode(surface: RenderSurface, format: OutputFormat, quality: number): Promise<Blob> {
      const canvas = surface.handle as AnyCanvas;
      if ('convertToBlob' in canvas) {
        return canvas.convertToBlob({ type: format, quality });
      }
      const htmlCanvas = canvas as HTMLCanvasElement;
      return new Promise<Blob>((resolve, reject) => {
        htmlCanvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error(`浏览器无法编码 ${format}`));
              return;
            }
            resolve(blob);
          },
          format,
          quality,
        );
      });
    },

    async encodePng(surface: RenderSurface, maxColors: number): Promise<Blob> {
      const canvas = surface.handle as AnyCanvas;
      const ctx = getContext(canvas);
      const imageData = ctx.getImageData(0, 0, surface.width, surface.height);
      const encoded = UPNG.encode(
        [imageData.data.buffer as ArrayBuffer],
        surface.width,
        surface.height,
        maxColors,
      );
      return new Blob([encoded], { type: 'image/png' });
    },
  };
}
