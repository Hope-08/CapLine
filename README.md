# CapLine 卡线压缩

纯前端、本地离线的精准卡线图片压缩工作台。拖入图片，选择目标体积红线，在浏览器内把成品严格压到红线下方，并尽量保住最高清晰度（例如目标 `≤ 500 KB`，输出 `498.6 KB ✓`）。

所有解码、缩放与编码都在本机完成：零后端、零账号、零上传、零水印，断网也能正常使用。

## 核心功能

- **4 套国内高频预设 + 自定义**：考编 / 教资报名照（`≤ 200 KB`、`295×413`）、政务 / 证件扫描件（`≤ 500 KB`、最长边 `1600 px`）、签证 / 护照照片（`≤ 300 KB`、`600×800`）、小红书 / 公众号配图（`≤ 2 MB`、宽 `≤ 1200 px`）；自定义支持 `KB` / `MB` 目标、JPG / WebP / PNG 输出与保持原尺寸 / 限制最长边 / 限制最大宽度 / 指定宽高（`A × B`，可切换居中裁切或框内等比）。
- **Web Worker + OffscreenCanvas 精准卡线**：在 Worker 内对 `q ∈ [0.40, 0.96]` 做二分逼近，最多 8 轮编码；质量压到下限仍超限时，按 `sqrt(target / current) * 0.94` 温和降低分辨率继续逼近。不支持 `OffscreenCanvas` 的环境自动降级到主线程 Canvas。
- **PNG 量化**：使用 `upng-js` 依次尝试无损、256 / 128 / 64 / 32 / 16 色调色板量化；仍压不进时提示一键转 JPG / WebP。
- **防翻车处理**：透明图转 JPG 自动铺纯白底；解码时按 EXIF Orientation 矫正手机竖拍方向；可按需开启「清除拍摄信息 (EXIF)」剥离 EXIF / XMP 等元数据（默认关闭）。
- **原图直通**：原图同时满足体积、格式、尺寸要求且未要求去除元数据、方向正常时，直接无损放行并标记「原图直通」。
- **试试示例图**：空拖放区可一键在浏览器内合成 `1600×1200` 高纹理测试图（约 2–3.8 MB），立即体验卡线效果，不增加任何静态包体积。
- **微信浏览器兜底**：检测到 `MicroMessenger` UA 时给出克制提示；单张下载改为打开干净成品预览层，长按即可保存到相册。
- **原生 `<dialog>` 前后对比**：拖动分割线查看原图与成品差异，支持 `100% / 200%` 局部放大与平移。
- **批量打包**：多张成品可用 `fflate` 打包为 ZIP 一次下载，同名文件自动去重。
- **结果可验收**：成品按 `{原文件名}_{成品体积}.{ext}` 命名（如 `IMG_2847_498KB.jpg`），列表展示原体积 → 成品体积、最终尺寸与质量参数；支持单张移除与一键清空。
- **输入方式**：拖入单图 / 多图 / 整个文件夹、点击选择、`Ctrl+V` 粘贴剪贴板图片；支持 JPG / PNG / WebP / BMP / AVIF。

## 本地开发与测试

```bash
pnpm install        # 安装依赖
pnpm dev            # 启动本地开发服务器
pnpm run build      # 类型检查 + 构建静态产物到 dist/
pnpm run typecheck  # TypeScript 类型检查
pnpm test           # Vitest 单元测试
```

浏览器端到端验收脚本：

```bash
python scripts/verify_e2e.py
```

脚本会复用已有的 `dist/`（不存在时先执行构建），自动启动 `vite preview`，覆盖真实大图卡线、透明图白底、对比弹窗、ZIP 下载、亮暗主题与移动端布局等检查。运行前需准备 Python 3、Pillow 与 Playwright（含 Chromium）。

## 部署到 Cloudflare Pages

项目是纯静态站点，无服务端与运行时环境变量。

1. 将仓库推送到 GitHub，在 Cloudflare Pages 中关联该仓库；
2. Build command 填 `pnpm run build`；
3. Build output directory 填 `dist`。

构建产物也可直接部署到任意静态托管（Vercel、GitHub Pages 等）。

## 目录结构

```text
CapLine/
├── index.html                 # 入口页（含防 FOUC 主题内联脚本）
├── src/
│   ├── core/
│   │   ├── types.ts           # 规则、预设、结果与 Worker 消息类型
│   │   ├── presets.ts         # 国内高频预设、体积格式化与文件名工具
│   │   ├── capline.ts         # 二分搜索 + 自适应降分辨率核心算法
│   │   ├── codec.ts           # Canvas / OffscreenCanvas 编解码实现
│   │   ├── worker.ts          # Web Worker 入口
│   │   ├── compressClient.ts  # Worker 调度与主线程降级
│   │   ├── sampleImage.ts     # 示例图实时合成
│   │   ├── wechat.ts          # 微信内置浏览器检测与提示文案
│   │   └── zip.ts             # fflate 批量 ZIP 打包
│   ├── components/            # 预设栏、拖放区、结果队列、对比与微信保存弹窗
│   ├── styles/app.css         # 分层 CSS 与亮暗主题令牌
│   ├── App.tsx
│   └── main.tsx
├── tests/capline.test.ts      # 核心算法、命名、微信检测与 ZIP 单元测试
└── scripts/verify_e2e.py      # Playwright 真实大图端到端验收
```

## 相关文档

- [DESIGN.md](DESIGN.md)：产品铁律、卡线算法规格、视觉系统与目录结构
