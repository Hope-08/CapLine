/**
 * 「试试示例图」：在浏览器内实时合成高纹理测试图。
 * 图片完全由 Canvas 生成，不随构建产物分发，dist/ 体积零膨胀。
 */

const SAMPLE_WIDTH = 1600;
const SAMPLE_HEIGHT = 1200;
const MIN_BYTES = 2 * 1024 * 1024;
const MAX_BYTES = 3.8 * 1024 * 1024;

/** JPEG 质量从高到低探测，取不超过上限且尽量大的编码结果。 */
const QUALITY_STEPS = [0.99, 0.97, 0.95, 0.93, 0.9, 0.86];

const FONT_STACK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

function clampChannel(value: number): number {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return value;
}

/** 渐变底 + 逐像素随机噪点 + 清晰文字，模拟真实高纹理照片。 */
function paintTexture(ctx: CanvasRenderingContext2D): void {
  const gradient = ctx.createLinearGradient(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  gradient.addColorStop(0, '#0f2027');
  gradient.addColorStop(0.42, '#2c5364');
  gradient.addColorStop(0.72, '#5a3f37');
  gradient.addColorStop(1, '#1f4037');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);

  // 文字底板、网格与色条先画，随后统一叠加噪点，保证整幅图都保留高频熵。
  ctx.fillStyle = 'rgba(8, 14, 22, 0.55)';
  ctx.fillRect(0, 0, SAMPLE_WIDTH, 560);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 0; x < SAMPLE_WIDTH; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, SAMPLE_HEIGHT);
    ctx.stroke();
  }
  for (let y = 0; y < SAMPLE_HEIGHT; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(SAMPLE_WIDTH, y + 0.5);
    ctx.stroke();
  }

  const bars = ['#e63946', '#f4a261', '#e9c46a', '#2a9d8f', '#457b9d', '#8e7dbe'];
  const barWidth = SAMPLE_WIDTH / bars.length;
  bars.forEach((color, index) => {
    ctx.fillStyle = color;
    ctx.fillRect(index * barWidth, SAMPLE_HEIGHT - 72, barWidth, 24);
  });

  const image = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const data = image.data;
  let seed = 0x9e3779b9;
  for (let index = 0; index < data.length; index += 4) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const noiseR = (seed >>> 24) & 0xff;
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const noiseG = (seed >>> 24) & 0xff;
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const noiseB = (seed >>> 24) & 0xff;

    // 25% 底色 + 75% 高频噪点：既保留渐变与文字底板层次，又提供足够熵。
    data[index] = clampChannel(data[index] * 0.25 + noiseR * 0.75);
    data[index + 1] = clampChannel(data[index + 1] * 0.25 + noiseG * 0.75);
    data[index + 2] = clampChannel(data[index + 2] * 0.25 + noiseB * 0.75);
  }
  ctx.putImageData(image, 0, 0);

  // 文字最后绘制并加柔和阴影，噪点之上仍保持清晰可读。
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 112px ${FONT_STACK}`;
  ctx.fillText('CapLine 示例测试图', 88, 84);

  ctx.fillStyle = '#d7e3ec';
  ctx.font = `600 54px ${FONT_STACK}`;
  ctx.fillText('1600 × 1200 高纹理噪点 · 用于验证卡线压缩', 92, 232);
  ctx.fillText('考编 295 × 413 · ≤ 200 KB', 92, 318);
  ctx.fillText('0123456789 ABCDEFG HIJKLMNOPQRSTUVWXYZ', 92, 404);

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 48px ${FONT_STACK}`;
  ctx.fillText('纯本地合成 · 不上传 · 刚好卡线', 88, SAMPLE_HEIGHT - 150);

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function encodeJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('示例图编码失败'));
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * 生成 1600×1200、约 2MB–3.8MB 的高纹理 JPEG，返回可直接进入压缩队列的 File。
 * 多次编码只用于挑选最贴近目标体积的质量档，不产生任何网络请求。
 */
export async function createSampleImageFile(): Promise<File> {
  if (typeof document === 'undefined') throw new Error('示例图只能在浏览器内合成');

  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D');

  paintTexture(ctx);

  let best: Blob | null = null;
  let fallback: Blob | null = null;
  for (const quality of QUALITY_STEPS) {
    const blob = await encodeJpeg(canvas, quality);
    if (blob.size > MAX_BYTES) {
      if (!fallback) fallback = blob;
      continue;
    }
    if (!best || blob.size > best.size) best = blob;
    if (blob.size >= MIN_BYTES) break;
  }

  const chosen = best ?? fallback;
  if (!chosen) throw new Error('示例图编码失败');
  return new File([chosen], '示例照片.jpg', { type: 'image/jpeg' });
}
