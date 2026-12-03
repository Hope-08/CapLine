import { describe, expect, it } from 'vitest';
import { compressImage, hasPrivacyMetadata, readImageSize } from '../src/core/capline';
import {
  buildOutputName,
  buildRule,
  DEFAULT_CUSTOM,
  DEFAULT_SELECTION,
  extensionForFormat,
  formatCompactSize,
  formatSize,
} from '../src/core/presets';
import { createZipBlob, readZip, uniqueEntryName } from '../src/core/zip';
import { isWeChatBrowser } from '../src/core/wechat';
import type {
  CaplineCodec,
  CompressRule,
  CustomSettings,
  OutputFormat,
  RenderOptions,
  RenderSurface,
  RuleSelection,
  SourceImage,
} from '../src/core/types';

/** 可注入的假编码器：用确定性公式模拟编码体积，便于验证二分与降维逻辑。 */
class FakeCodec implements CaplineCodec {
  decodeCalls = 0;
  encodeCalls: Array<{ quality: number; width: number; height: number; format: OutputFormat }> = [];
  pngCalls: Array<{ colors: number; width: number; height: number }> = [];
  jpegFactor = 0.01;
  sourceWidth = 4000;
  sourceHeight = 3000;
  pngSizes = new Map<number, number>([
    [0, 5000],
    [256, 2000],
    [128, 1200],
    [64, 800],
    [32, 500],
    [16, 300],
  ]);

  async decode(): Promise<SourceImage> {
    this.decodeCalls += 1;
    return {
      width: this.sourceWidth,
      height: this.sourceHeight,
      hasAlpha: false,
      handle: { fake: true },
    };
  }

  async render(_source: SourceImage, options: RenderOptions): Promise<RenderSurface> {
    return { width: options.width, height: options.height, handle: { fake: true } };
  }

  async encode(surface: RenderSurface, format: OutputFormat, quality: number): Promise<Blob> {
    this.encodeCalls.push({
      quality,
      width: surface.width,
      height: surface.height,
      format,
    });
    const size = Math.max(
      1,
      Math.round(surface.width * surface.height * quality * this.jpegFactor),
    );
    return new Blob([new Uint8Array(size)], { type: format });
  }

  async encodePng(surface: RenderSurface, colors: number): Promise<Blob> {
    this.pngCalls.push({ colors, width: surface.width, height: surface.height });
    const known = this.pngSizes.get(colors);
    const size = known ?? 100000;
    return new Blob([new Uint8Array(size)], { type: 'image/png' });
  }
}

function bytesOf(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function blobFrom(bytes: Uint8Array, type: string): Blob {
  return new Blob([bytes as unknown as BlobPart], { type });
}

/** 构造带 SOF0 尺寸的最小 JPEG 头，可选 EXIF Orientation。 */
function makeJpegHeader(
  width: number,
  height: number,
  options: { withExif?: boolean; orientation?: number } = {},
): Uint8Array {
  const parts: number[] = [0xff, 0xd8];

  if (options.withExif) {
    const orientation = options.orientation ?? 1;
    const tiff = [
      0x49,
      0x49, // II
      0x2a,
      0x00,
      0x08,
      0x00,
      0x00,
      0x00, // IFD0 offset = 8
      0x01,
      0x00, // 1 entry
      0x12,
      0x01, // tag 0x0112 Orientation
      0x03,
      0x00, // type SHORT
      0x01,
      0x00,
      0x00,
      0x00, // count 1
      orientation & 0xff,
      (orientation >> 8) & 0xff,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00, // next IFD
    ];
    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const length = payload.length + 2;
    parts.push(0xff, 0xe1, (length >> 8) & 0xff, length & 0xff, ...payload);
  }

  parts.push(
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  );
  parts.push(0xff, 0xd9);
  return bytesOf(parts);
}

function makeBlob(size: number, type = 'image/jpeg'): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

const EXACT_RULE: CompressRule = {
  targetBytes: 200 * 1024,
  format: 'image/jpeg',
  resize: { mode: 'exact', width: 295, height: 413 },
  autoScale: true,
  stripExif: true,
};

describe('体积与命名工具', () => {
  it('展示体积保留小数，文件名使用紧凑体积', () => {
    expect(formatSize(510000)).toBe('498.0 KB');
    expect(formatSize(2 * 1024 * 1024)).toBe('2.00 MB');
    expect(formatCompactSize(510000)).toBe('498KB');
    expect(formatCompactSize(1.5 * 1024 * 1024)).toBe('1.5MB');
    expect(extensionForFormat('image/jpeg')).toBe('jpg');
    expect(extensionForFormat('image/webp')).toBe('webp');
    expect(extensionForFormat('image/png')).toBe('png');
  });

  it('按「原文件名_体积.ext」自动命名并清理非法字符', () => {
    expect(buildOutputName('IMG_2847.JPG', 510000, 'image/jpeg')).toBe('IMG_2847_498KB.jpg');
    expect(buildOutputName('报名照.png', 1.5 * 1024 * 1024, 'image/webp')).toBe(
      '报名照_1.5MB.webp',
    );
    expect(buildOutputName('a/b:c.jpeg', 204800, 'image/jpeg')).toBe('a_b_c_200KB.jpg');
    expect(buildOutputName('无扩展名', 3000, 'image/png')).toBe('无扩展名_3KB.png');
  });
});

describe('默认压缩规则', () => {
  it('默认不剥离拍摄信息，需要时再手动开启', () => {
    expect(DEFAULT_SELECTION.stripExif).toBe(false);
    expect(buildRule(DEFAULT_SELECTION).stripExif).toBe(false);
  });
});

describe('自定义尺寸策略', () => {
  const customSelection = (custom: Partial<CustomSettings>): RuleSelection => ({
    ...DEFAULT_SELECTION,
    presetId: 'custom',
    custom: { ...DEFAULT_SELECTION.custom, ...custom },
  });

  it('自定义卡线默认保持原尺寸', () => {
    expect(DEFAULT_CUSTOM.sizeMode).toBe('original');
    expect(buildRule(customSelection({})).resize).toEqual({ mode: 'original' });
  });

  it('限制最大宽度映射为 maxWidth 并夹紧下限', () => {
    expect(
      buildRule(customSelection({ sizeMode: 'maxWidth', maxWidth: 1200.6 })).resize,
    ).toEqual({ mode: 'maxWidth', maxWidth: 1201 });
    expect(
      buildRule(customSelection({ sizeMode: 'maxWidth', maxWidth: 0 })).resize,
    ).toEqual({ mode: 'maxWidth', maxWidth: 16 });
  });

  it('指定宽高按 exactFit 映射为 fit 或 exact', () => {
    expect(
      buildRule(
        customSelection({
          sizeMode: 'exact',
          exactFit: 'fit',
          width: 1080,
          height: 1440,
        }),
      ).resize,
    ).toEqual({ mode: 'fit', width: 1080, height: 1440 });
    expect(
      buildRule(
        customSelection({
          sizeMode: 'exact',
          exactFit: 'crop',
          width: 1080.4,
          height: 1440.6,
        }),
      ).resize,
    ).toEqual({ mode: 'exact', width: 1080, height: 1441 });
  });
});

describe('原图直通', () => {
  it('体积、格式、尺寸均达标且无元数据时不重压', async () => {
    const codec = new FakeCodec();
    const header = makeJpegHeader(295, 413);
    const blob = blobFrom(header, 'image/jpeg');

    const result = await compressImage(
      { blob, name: '报名照.jpg', mime: 'image/jpeg' },
      EXACT_RULE,
      codec,
    );

    expect(result.status).toBe('passthrough');
    expect(result.bytes).toBe(blob.size);
    expect(result.blob).toBe(blob);
    expect(result.width).toBe(295);
    expect(result.height).toBe(413);
    expect(result.quality).toBeNull();
    expect(result.outputName).toMatch(/^报名照_\d+KB\.jpg$/);
    expect(codec.decodeCalls).toBe(0);
    expect(codec.encodeCalls).toHaveLength(0);
  });

  it('stripExif 开启且原图含 EXIF 时必须重压', async () => {
    const codec = new FakeCodec();
    const header = makeJpegHeader(4000, 3000, { withExif: true, orientation: 1 });
    const blob = blobFrom(header, 'image/jpeg');

    expect(hasPrivacyMetadata(header, 'image/jpeg')).toBe(true);

    const result = await compressImage(
      { blob, name: '手机照片.jpg', mime: 'image/jpeg' },
      { ...EXACT_RULE, targetBytes: 4 * 1024 * 1024 },
      codec,
    );

    expect(result.status).not.toBe('passthrough');
    expect(codec.decodeCalls).toBe(1);
  });

  it('stripExif 关闭且 Orientation=1 时允许直通', async () => {
    const codec = new FakeCodec();
    const header = makeJpegHeader(295, 413, { withExif: true, orientation: 1 });
    const blob = blobFrom(header, 'image/jpeg');

    const result = await compressImage(
      { blob, name: '已达标.jpg', mime: 'image/jpeg' },
      { ...EXACT_RULE, stripExif: false },
      codec,
    );

    expect(result.status).toBe('passthrough');
    expect(codec.decodeCalls).toBe(0);
  });

  it('手机竖拍 Orientation=6 时不得直通', async () => {
    const codec = new FakeCodec();
    const header = makeJpegHeader(295, 413, { withExif: true, orientation: 6 });
    const blob = blobFrom(header, 'image/jpeg');

    const result = await compressImage(
      { blob, name: '竖拍.jpg', mime: 'image/jpeg' },
      { ...EXACT_RULE, stripExif: false },
      codec,
    );

    expect(result.status).not.toBe('passthrough');
    expect(codec.decodeCalls).toBe(1);
  });
});

describe('JPG/WebP 二分卡线', () => {
  it('严格不超过 targetBytes，并尽量贴近红线', async () => {
    const codec = new FakeCodec();
    const targetBytes = 100000;
    const rule: CompressRule = {
      targetBytes,
      format: 'image/jpeg',
      resize: { mode: 'original' },
      autoScale: false,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(5 * 1024 * 1024), name: 'photo.jpg', mime: 'image/jpeg' },
      rule,
      codec,
    );

    expect(result.status).toBe('ok');
    expect(result.bytes).toBeLessThanOrEqual(targetBytes);
    expect(result.bytes).toBeGreaterThanOrEqual(targetBytes * 0.96);
    expect(result.quality).not.toBeNull();
    expect(result.quality!).toBeGreaterThan(0.4);
    expect(result.quality!).toBeLessThanOrEqual(0.96);
    expect(result.blob.size).toBe(result.bytes);
    expect(codec.encodeCalls.length).toBeLessThanOrEqual(8);

    for (const call of codec.encodeCalls) {
      expect(call.quality).toBeGreaterThanOrEqual(0.4);
      expect(call.quality).toBeLessThanOrEqual(0.96);
      expect(call.format).toBe('image/jpeg');
    }
  });

  it('质量低于 0.55 时标记 ok_low_quality', async () => {
    const codec = new FakeCodec();
    const rule: CompressRule = {
      targetBytes: 60000,
      format: 'image/jpeg',
      resize: { mode: 'original' },
      autoScale: false,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(3 * 1024 * 1024), name: 'low.jpg', mime: 'image/jpeg' },
      rule,
      codec,
    );

    expect(result.status).toBe('ok_low_quality');
    expect(result.bytes).toBeLessThanOrEqual(rule.targetBytes);
    expect(result.quality!).toBeLessThan(0.55);
    expect(result.warning).toBeTruthy();
  });
});

describe('自动降分辨率与超限', () => {
  it('开启 autoScale 时自动缩小宽高后达标', async () => {
    const codec = new FakeCodec();
    codec.jpegFactor = 0.1;
    const rule: CompressRule = {
      targetBytes: 10000,
      format: 'image/jpeg',
      resize: { mode: 'maxEdge', maxEdge: 1000 },
      autoScale: true,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(4 * 1024 * 1024), name: 'big.jpg', mime: 'image/jpeg' },
      rule,
      codec,
    );

    // 阶段 C 会一直缩到质量下限可容纳，此时质量贴近 0.4，应同时给出琥珀提醒。
    expect(result.status).toBe('ok_low_quality');
    expect(result.quality!).toBeLessThan(0.55);
    expect(result.bytes).toBeLessThanOrEqual(rule.targetBytes);
    expect(result.width).toBeLessThan(1000);
    expect(result.height).toBeLessThan(750);
    expect(result.scale).toBeLessThan(0.92);
  });

  it('关闭 autoScale 时诚实返回 over_limit 与最小可得体积', async () => {
    const codec = new FakeCodec();
    codec.jpegFactor = 0.1;
    const rule: CompressRule = {
      targetBytes: 10000,
      format: 'image/jpeg',
      resize: { mode: 'maxEdge', maxEdge: 1000 },
      autoScale: false,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(4 * 1024 * 1024), name: 'over.jpg', mime: 'image/jpeg' },
      rule,
      codec,
    );

    expect(result.status).toBe('over_limit');
    expect(result.minBytes).not.toBeNull();
    expect(result.minBytes!).toBeGreaterThan(rule.targetBytes);
    expect(result.bytes).toBe(result.minBytes);
    expect(result.fixActions).toContain('enable-auto-scale');
    expect(result.warning).toContain('自动降分辨率');
  });

  it('精确宽高是硬规格，不通过破坏尺寸来达标', async () => {
    const codec = new FakeCodec();
    codec.jpegFactor = 0.5;
    const rule: CompressRule = {
      targetBytes: 1000,
      format: 'image/jpeg',
      resize: { mode: 'exact', width: 295, height: 413 },
      autoScale: true,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(2 * 1024 * 1024), name: 'id.jpg', mime: 'image/jpeg' },
      rule,
      codec,
    );

    expect(result.status).toBe('over_limit');
    expect(result.width).toBe(295);
    expect(result.height).toBe(413);
  });
});

describe('PNG 调色板量化', () => {
  it('无损不达标时逐级量化并选择最高可容纳色数', async () => {
    const codec = new FakeCodec();
    codec.sourceWidth = 1000;
    codec.sourceHeight = 1000;
    const rule: CompressRule = {
      targetBytes: 1500,
      format: 'image/png',
      resize: { mode: 'original' },
      autoScale: false,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(2 * 1024 * 1024, 'image/png'), name: 'shot.png', mime: 'image/png' },
      rule,
      codec,
    );

    expect(result.status).toBe('ok');
    expect(result.colors).toBe(128);
    expect(result.bytes).toBeLessThanOrEqual(rule.targetBytes);
    expect(result.quality).toBeNull();
    expect(codec.pngCalls.map((call) => call.colors)).toEqual([0, 256, 128]);
  });

  it('PNG 压不进时给出转 JPG/WebP 的一键修复动作', async () => {
    const codec = new FakeCodec();
    codec.sourceWidth = 1000;
    codec.sourceHeight = 1000;
    const rule: CompressRule = {
      targetBytes: 100,
      format: 'image/png',
      resize: { mode: 'original' },
      autoScale: false,
      stripExif: true,
    };

    const result = await compressImage(
      { blob: makeBlob(2 * 1024 * 1024, 'image/png'), name: 'shot.png', mime: 'image/png' },
      rule,
      codec,
    );

    expect(result.status).toBe('over_limit');
    expect(result.fixActions).toContain('convert-jpeg');
    expect(result.fixActions).toContain('convert-webp');
    expect(result.minBytes).toBe(300);
  });
});

describe('微信内置浏览器检测', () => {
  it('识别 MicroMessenger UA（含大小写变体）', () => {
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
          '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.47(0x18002f2c) NetType/WIFI Language/zh_CN',
      ),
    ).toBe(true);
    expect(isWeChatBrowser('Mozilla/5.0 micromessenger/7.0.20')).toBe(true);
  });

  it('普通浏览器与空 UA 不误判', () => {
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      ),
    ).toBe(false);
    expect(
      isWeChatBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
          '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe(false);
    expect(isWeChatBrowser('')).toBe(false);
  });
});

describe('头部解析与 ZIP', () => {
  it('解析 JPEG/PNG 尺寸并检测元数据', () => {
    const jpeg = makeJpegHeader(295, 413);
    expect(readImageSize(jpeg, 'image/jpeg')).toEqual({ width: 295, height: 413 });
    expect(hasPrivacyMetadata(jpeg, 'image/jpeg')).toBe(false);

    const withExif = makeJpegHeader(295, 413, { withExif: true, orientation: 3 });
    expect(hasPrivacyMetadata(withExif, 'image/jpeg')).toBe(true);

    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    png.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
    png.set([0x00, 0x00, 0x02, 0x80, 0x00, 0x00, 0x03, 0x20], 16);
    expect(readImageSize(png, 'image/png')).toEqual({ width: 640, height: 800 });
  });

  it('ZIP 打包重名自动去重且可解压', async () => {
    const first = new Blob([new Uint8Array([1, 2, 3])]);
    const second = new Blob([new Uint8Array([9, 8])]);
    const zip = await createZipBlob([
      { name: '报名照_198KB.jpg', blob: first },
      { name: '报名照_198KB.jpg', blob: second },
    ]);

    expect(zip.type).toBe('application/zip');
    const entries = await readZip(zip);
    expect(Object.keys(entries).sort()).toEqual([
      '报名照_198KB.jpg',
      '报名照_198KB_2.jpg',
    ]);
    expect(Array.from(entries['报名照_198KB.jpg'])).toEqual([1, 2, 3]);
    expect(Array.from(entries['报名照_198KB_2.jpg'])).toEqual([9, 8]);
    expect(String.fromCharCode(...entries['报名照_198KB.jpg'])).toBe('\u0001\u0002\u0003');
  });

  it('重名序号跳过已占用名称', () => {
    const used = new Set(['a.jpg', 'a_2.jpg']);
    expect(uniqueEntryName('a.jpg', used)).toBe('a_3.jpg');
  });
});
