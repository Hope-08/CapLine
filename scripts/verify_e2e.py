#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""CapLine 真实大图端到端验收脚本。

覆盖：
- 2MB-5MB 高纹理噪点 + 文字大图（2400x1800 JPEG）与 2MB-5MB 透明通道 PNG；
- 考编 ≤200KB / 295x413、政务 ≤500KB / 最长边 ≤1600 的真实卡线；
- 透明 PNG 转 JPG 的纯白底检查；
- 原生 <dialog> 对比、滑块拖动、200% 放大与平移；
- 批量 ZIP 下载并用 Python zipfile 解压校验；
- 亮/暗双态、桌面/移动端无横向溢出、零 console.error / pageerror、零外网请求；
- 静态产物的 @layer / light-dark / color-mix(in oklab) / dialog:modal 等硬约束。

运行：python scripts/verify_e2e.py
"""

from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

# Windows 重定向输出时默认使用 GBK，检查项含 ✓ 等符号会编码失败。
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
TMP = Path(tempfile.mkdtemp(prefix="capline_e2e_"))

KB = 1024
MB = 1024 * 1024
JPEG_TARGET = 200 * KB
GOV_TARGET = 500 * KB

failures: list[str] = []
notes: list[str] = []


def check(condition: bool, message: str, detail: str = "") -> None:
    if condition:
        print(f"  [PASS] {message}")
        return
    text = f"{message}{(' — ' + detail) if detail else ''}"
    failures.append(text)
    print(f"  [FAIL] {text}")


def note(message: str) -> None:
    notes.append(message)
    print(f"  [INFO] {message}")


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def build_fixtures(directory: Path) -> tuple[Path, Path, int, int]:
    """生成真实 2MB-5MB 大图，返回 (jpeg, png, jpeg_size, png_size)。"""
    print("[fixtures] 生成 2MB-5MB 高纹理噪点 + 文字大图…")
    width, height = 2400, 1800
    base = Image.effect_noise((width, height), 64).convert("RGB")
    pixels = base.load()
    for y in range(height):
        for x in range(0, width, 7):
            r, g, b = pixels[x, y]
            pixels[x, y] = ((r + x * 7) % 256, (g + y * 3) % 256, (b + x + y) % 256)

    try:
        font = ImageFont.truetype("arial.ttf", 112)
    except OSError:
        font = ImageFont.load_default(size=112)

    draw = ImageDraw.Draw(base)
    for index in range(11):
        draw.text(
            (80, 55 + index * 145),
            f"CapLine 0123456789 ABCDEFG HIJKLMNOP {index:02d}",
            fill=(255, 255, 255),
            font=font,
            stroke_width=2,
            stroke_fill=(0, 0, 0),
        )

    jpeg_path = directory / "big_photo.jpg"
    jpeg_size = 0
    for quality in (94, 92, 90, 88, 86, 84, 82, 80, 78):
        base.save(jpeg_path, quality=quality, subsampling=0)
        jpeg_size = jpeg_path.stat().st_size
        if 2 * MB <= jpeg_size <= 5 * MB:
            break
    if not (2 * MB <= jpeg_size <= 5 * MB):
        raise RuntimeError(f"无法生成 2MB-5MB JPEG，实际 {jpeg_size} B")

    png_path = directory / "transparent.png"
    png_size = 0
    canvas_w, canvas_h = 1400, 1050
    for block_w, block_h in ((1200, 900), (1100, 800), (1000, 720), (900, 650)):
        canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        block = Image.effect_noise((block_w, block_h), 82).convert("RGB")
        block_pixels = block.load()
        for y in range(block_h):
            for x in range(0, block_w, 5):
                r, g, b = block_pixels[x, y]
                block_pixels[x, y] = ((r + 3 * x) % 256, (g + 2 * y) % 256, (b + x + y) % 256)
        offset = ((canvas_w - block_w) // 2, (canvas_h - block_h) // 2)
        canvas.paste(block.convert("RGBA"), offset)
        png_draw = ImageDraw.Draw(canvas)
        try:
            png_font = ImageFont.truetype("arial.ttf", 34)
        except OSError:
            png_font = ImageFont.load_default(size=34)
        for index in range(14):
            png_draw.text(
                (offset[0] + 40, offset[1] + 30 + index * 44),
                f"TRANSPARENT {index:02d} 0123456789 ABCDEFG",
                fill=(255, 255, 255, 255),
                font=png_font,
            )
        # 透明画布上叠一块半透明色，验证 JPG 白底合成。
        png_draw.ellipse(
            (canvas_w - 330, canvas_h - 260, canvas_w - 60, canvas_h - 40),
            fill=(210, 40, 40, 120),
        )
        canvas.save(png_path)
        png_size = png_path.stat().st_size
        if 2 * MB <= png_size <= 5 * MB:
            break
    if not (2 * MB <= png_size <= 5 * MB):
        raise RuntimeError(f"无法生成 2MB-5MB PNG，实际 {png_size} B")

    corner = Image.open(png_path).convert("RGBA").getpixel((0, 0))
    if corner[3] != 0:
        raise RuntimeError(f"透明 PNG 左上角不是透明像素：{corner}")

    print(f"  JPEG={jpeg_size / MB:.2f} MB, PNG={png_size / MB:.2f} MB")
    return jpeg_path, png_path, jpeg_size, png_size


def build_gradient_fixture(directory: Path) -> Path:
    """生成用于真实 upng-js 调色板量化的渐变图（无损 PNG 明显大于目标值）。"""
    print("[fixtures] 生成 PNG 量化测试图（1000x800 渐变 + 文字）…")
    width, height = 1000, 800
    image = Image.new("RGB", (width, height))
    pixels = image.load()
    for y in range(height):
        for x in range(width):
            pixels[x, y] = (
                (x * 255) // width,
                (y * 255) // height,
                ((x + y) * 127) // (width + height),
            )
    draw = ImageDraw.Draw(image)
    draw.rectangle([180, 180, 820, 330], fill=(250, 250, 250))
    try:
        font = ImageFont.truetype("arial.ttf", 44)
    except OSError:
        font = ImageFont.load_default(size=44)
    draw.text((210, 210), "PNG QUANTIZE 0123456789", fill=(20, 20, 20), font=font)
    draw.text((210, 270), "调色板量化 ABCDEFG", fill=(30, 30, 30), font=font)
    path = directory / "gradient.png"
    image.save(path)
    print(f"  无损 PNG={path.stat().st_size / KB:.1f} KB")
    return path


def ensure_build() -> None:
    if (DIST / "index.html").exists() and os.environ.get("CAPLINE_E2E_BUILD") != "1":
        print("[build] 复用已有 dist/ 静态产物")
        return
    print("[build] 运行 pnpm run build …")
    pnpm = shutil.which("pnpm") or "pnpm"
    subprocess.run(
        [pnpm, "run", "build"],
        cwd=ROOT,
        check=True,
        shell=(os.name == "nt"),
    )


def start_preview(port: int) -> subprocess.Popen[str]:
    node = shutil.which("node") or "node"
    vite = ROOT / "node_modules" / "vite" / "bin" / "vite.js"
    process = subprocess.Popen(
        [node, str(vite), "preview", "--port", str(port), "--strictPort"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    deadline = time.time() + 60
    last_error: Exception | None = None
    for url in (
        f"http://localhost:{port}/",
        f"http://[::1]:{port}/",
        f"http://127.0.0.1:{port}/",
    ):
        while time.time() < deadline:
            if process.poll() is not None:
                output = process.stdout.read() if process.stdout else ""
                raise RuntimeError(f"vite preview 提前退出：{output}")
            try:
                with urllib.request.urlopen(url, timeout=1) as response:
                    if response.status == 200:
                        print(f"[preview] {url}")
                        return process
            except Exception as exc:  # noqa: BLE001 - 启动探测允许失败重试
                last_error = exc
                time.sleep(0.25)
    process.terminate()
    raise RuntimeError(f"vite preview 启动超时：{last_error}")


def launch_browser(playwright):
    errors: list[str] = []
    for kwargs in ({}, {"channel": "chrome"}, {"channel": "msedge"}):
        try:
            return playwright.chromium.launch(headless=True, **kwargs)
        except PlaywrightError as exc:
            errors.append(str(exc).splitlines()[0])
    raise RuntimeError("无法启动 Chromium/Chrome/Edge：" + " | ".join(errors))


def wait_for_card(page, original_name: str, timeout: int = 120000):
    page.wait_for_function(
        """(name) => {
            const card = [...document.querySelectorAll('[data-testid=result-card]')]
                .find((el) => el.dataset.originalName === name);
            return Boolean(card) && ['ok','ok_low_quality','passthrough','over_limit','error']
                .includes(card.dataset.status);
        }""",
        arg=original_name,
        timeout=timeout,
    )
    return page.locator(
        f'[data-testid=result-card][data-original-name="{original_name}"]'
    )


def card_data(card) -> dict[str, str]:
    return card.evaluate(
        """(el) => ({
            status: el.dataset.status,
            bytes: el.dataset.bytes,
            width: el.dataset.width,
            height: el.dataset.height,
            name: el.dataset.name,
            quality: el.dataset.quality,
            colors: el.dataset.colors,
            scale: el.dataset.scale,
            duration: el.dataset.duration,
            originalBytes: el.dataset.originalBytes,
        })"""
    )


def download_card(page, card, target: Path) -> tuple[str, int]:
    with page.expect_download(timeout=30000) as info:
        card.locator("[data-testid=download-one]").click()
    download = info.value
    download.save_as(target)
    return download.suggested_filename, target.stat().st_size


def main() -> int:
    ensure_build()
    static_checks()

    jpeg_path, png_path, jpeg_size, png_size = build_fixtures(TMP)
    port = find_free_port()
    server = start_preview(port)
    server_url = f"http://localhost:{port}/"

    console_errors: list[str] = []
    page_errors: list[str] = []
    external_requests: list[str] = []
    all_requests: list[str] = []

    browser = None
    try:
        with sync_playwright() as playwright:
            browser = launch_browser(playwright)
            context = browser.new_context(
                viewport={"width": 1440, "height": 900},
                accept_downloads=True,
                locale="zh-CN",
            )
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(f"{msg.type}: {msg.text}")
                if msg.type == "error"
                else None,
            )
            page.on("pageerror", lambda error: page_errors.append(str(error)))

            def on_request(request) -> None:
                url = request.url
                all_requests.append(url)
                if url.startswith(("http://localhost:", "http://127.0.0.1:", "http://[::1]:")):
                    return
                if url.startswith(("data:", "blob:", "about:")):
                    return
                external_requests.append(url)

            page.on("request", on_request)
            page.goto(server_url, wait_until="networkidle")

            # ----------------------------------------------------------
            print("\n[1] 首屏去噪与主拖放画布")
            check("CapLine" in page.title(), "页面标题包含 CapLine", page.title())
            header_text = page.locator(".header-bar").inner_text()
            check("CapLine" in header_text, "顶栏保留 CapLine 品牌", header_text)
            check(
                page.locator(".offline-badge, .worker-badge, .header-count").count() == 0,
                "顶栏已移除离线字节胶囊 / Worker 状态 / 已处理张数",
            )
            check(
                "本地离线" not in header_text and "已上传" not in header_text,
                "顶栏无本地离线 · 已上传 0 B 文案",
                header_text,
            )
            check(
                page.locator(".theme-toggle").is_visible(),
                "顶栏仅保留亮/暗主题切换按钮",
            )

            body_text = page.locator("body").inner_text()
            for phrase in (
                "严格不超红线",
                "零后端",
                "零上传",
                "零水印",
                "所有压缩都在本机浏览器内完成",
                "不上传、不留存",
                "点击卡片也可打开对比",
                "压缩比",
            ):
                check(phrase not in body_text, f"首屏无冗余文案「{phrase}」")
            check(
                page.locator(".empty-state, .empty-points").count() == 0,
                "空状态三点卖点已移除",
            )

            heading_text = page.locator("#preset-heading").inner_text().strip()
            check("压缩规则" in heading_text, "左栏标题为「压缩规则」", heading_text)
            check(
                page.locator(".privacy-note").count() == 0,
                "左栏底部零后端声明已移除",
            )
            check(
                page.get_by_text("超限自动缩小尺寸", exact=True).count() == 1
                and page.get_by_text("清除拍摄信息 (EXIF)", exact=True).count() == 1,
                "开关仅保留干净名称",
            )
            exif_switch = page.locator('button.switch[aria-label="清除拍摄信息 (EXIF)"]')
            auto_scale_switch = page.locator('button.switch[aria-label="超限自动缩小尺寸"]')
            check(
                exif_switch.get_attribute("aria-checked") == "false",
                "清除拍摄信息 (EXIF) 首屏默认关闭",
                str(exif_switch.get_attribute("aria-checked")),
            )
            check(
                auto_scale_switch.get_attribute("aria-checked") == "true",
                "超限自动缩小尺寸首屏默认开启",
                str(auto_scale_switch.get_attribute("aria-checked")),
            )

            scenario_text = page.locator(".preset-scenario").inner_text().strip()
            check(
                "国考" in scenario_text and "教资" in scenario_text,
                "选中预设时展示一行实用使用场景",
                scenario_text,
            )
            toggle_descs = page.locator(".toggle-desc").all_inner_texts()
            check(
                len(toggle_descs) == 2
                and "按比例缩小宽高" in toggle_descs[0]
                and "相机信息" in toggle_descs[1],
                "两个开关各保留一行实用副标题",
                " / ".join(toggle_descs),
            )

            recompress_button = page.locator(".preset-panel .button.full-width")
            button_box = recompress_button.bounding_box()
            panel_box = page.locator(".preset-panel").bounding_box()
            toggle_box = page.locator(".preset-panel .toggle-group").bounding_box()
            margins = recompress_button.evaluate(
                "el => { const s = getComputedStyle(el); return [s.marginTop, s.marginBottom]; }"
            )
            check(
                margins[0] == margins[1],
                "重新压缩按钮上下外边距对称",
                str(margins),
            )
            if button_box and panel_box and toggle_box:
                top_gap = button_box["y"] - (toggle_box["y"] + toggle_box["height"])
                bottom_gap = panel_box["y"] + panel_box["height"] - (
                    button_box["y"] + button_box["height"]
                )
                check(
                    abs(top_gap - bottom_gap) <= 1,
                    "重新压缩按钮在面板底部上下留白对称",
                    f"上 {top_gap:.1f}px / 下 {bottom_gap:.1f}px",
                )
            else:
                check(False, "重新压缩按钮几何位置可测量")

            canvas = page.locator("[data-testid=dropzone]")
            check(canvas.is_visible(), "无图时主拖放画布可见")
            check(page.locator(".drop-canvas").count() == 1, "主拖放画布占据右侧主区域")
            canvas_text = canvas.inner_text()
            check("拖入图片或文件夹" in canvas_text, "主画布标题为拖入图片或文件夹", canvas_text)
            check("Ctrl+V" in canvas_text, "主画布提示 Ctrl+V 粘贴")
            check(
                "JPG · PNG · WebP · BMP · AVIF" in canvas_text,
                "主画布列出支持格式",
            )
            check(
                "选择图片" in canvas_text and "选择文件夹" in canvas_text,
                "主画布提供选择图片 / 选择文件夹",
            )
            sample_button = page.locator("[data-testid=try-sample]")
            check(
                sample_button.is_visible() and "试试示例图" in sample_button.inner_text(),
                "无图主画布提供「试试示例图」按钮",
            )
            check(
                page.locator("[data-testid=wechat-notice]").count() == 0,
                "非微信浏览器不显示微信提示条",
            )
            check(
                page.locator("[data-preset=kaobian]").is_visible(),
                "4 套预设 + 自定义入口存在",
            )
            check(
                page.locator("[data-preset]").count() == 5,
                "预设数量为 5（4 套国内预设 + 自定义）",
                str(page.locator("[data-preset]").count()),
            )

            # ----------------------------------------------------------
            print("\n[2] 考编 ≤200KB / 295x413")
            page.click("[data-preset=kaobian]")
            with page.expect_file_chooser() as chooser_info:
                page.locator("[data-testid=dropzone]").click(position={"x": 30, "y": 30})
            chooser = chooser_info.value
            check(chooser.is_multiple(), "点击拖放区打开多选文件选择器")
            chooser.set_files(str(jpeg_path))
            page.wait_for_selector("[data-testid=toast]", timeout=5000)
            toast_text = page.locator("[data-testid=toast]").inner_text().strip()
            check(toast_text == "已加入 1 张图片", "Toast 精简为已加入 N 张图片", toast_text)
            jpeg_card = wait_for_card(page, "big_photo.jpg")
            data = card_data(jpeg_card)
            print(f"  {data}")
            check(
                data["status"] in ("ok", "ok_low_quality"),
                "考编压缩状态达标（ok / ok_low_quality）",
                data["status"],
            )
            check(int(data["bytes"]) <= JPEG_TARGET, "考编 ≤ 200 KB 严格不超线", data["bytes"])
            check(
                data["width"] == "295" and data["height"] == "413",
                "考编输出精确为 295 × 413",
                f"{data['width']}x{data['height']}",
            )
            check(
                data["name"].startswith("big_photo_") and data["name"].endswith(".jpg"),
                "考编自动命名为 原文件名_体积.jpg",
                data["name"],
            )
            check(
                float(data["quality"] or 0) > 0,
                "考编输出包含质量参数",
                data["quality"],
            )
            kaobian_duration = data["duration"]
            check(
                0 <= float(data["duration"] or 0) <= 5000,
                "单张大图压缩耗时合理",
                f"{data['duration']} ms",
            )

            # 方案 A：有图后右侧切换为宽行精密队列。
            toolbar_text = page.locator(".results-toolbar").inner_text()
            check(
                "添加图片" in toolbar_text
                and "选文件夹" in toolbar_text
                and "清空" in toolbar_text
                and "打包 ZIP" in toolbar_text,
                "有图工具栏提供添加图片 / 选文件夹 / 清空 / 打包 ZIP",
                toolbar_text,
            )
            check(page.locator(".drop-canvas").count() == 0, "有图后主拖放画布切换为结果队列")
            check(
                page.locator("[data-testid=dropzone]").count() == 1,
                "整个结果区仍是可拖放容器",
            )
            thumb = jpeg_card.locator(".result-thumb")
            thumb_box = thumb.bounding_box()
            check(
                bool(thumb_box)
                and abs(thumb_box["width"] - 56) <= 1
                and abs(thumb_box["height"] - 74) <= 1,
                "缩略图为干净 56 × 74",
                str(thumb_box),
            )
            check(
                thumb.locator("[data-testid=result-stamp]").count() == 0
                and thumb.locator(".stamp").count() == 0,
                "缩略图不再叠加状态胶囊",
            )
            suffix = jpeg_card.locator("[data-testid=result-name-suffix]")
            suffix_text = suffix.inner_text().strip()
            check(
                re.match(r"_\d+(?:\.\d+)?(?:KB|MB)\.jpg$", suffix_text) is not None
                and data["name"].endswith(suffix_text),
                "成品名保留 _体积.ext 后缀",
                suffix_text,
            )
            suffix_box = suffix.bounding_box()
            card_box = jpeg_card.bounding_box()
            check(
                bool(suffix_box)
                and bool(card_box)
                and suffix_box["x"] + suffix_box["width"] <= card_box["x"] + card_box["width"] + 1,
                "体积后缀完整可见未被截断",
            )
            check(
                jpeg_card.locator("[data-testid=result-name-base]").evaluate(
                    "el => getComputedStyle(el).textOverflow"
                )
                == "ellipsis",
                "文件名基础部分可省略",
            )
            row_text = jpeg_card.inner_text()
            check(
                "压缩比" not in row_text and "点击卡片也可打开对比" not in row_text,
                "宽行移除压缩比与对比教学文案",
            )
            meta_text = jpeg_card.locator(".result-meta").inner_text()
            check(
                "×" in meta_text and "JPG" in meta_text and "q" in meta_text,
                "次行只展示尺寸 / 格式 / 质量",
                meta_text,
            )
            check("ms" not in meta_text and "压缩比" not in meta_text, "次行无 ms 与压缩比", meta_text)
            size_text = jpeg_card.locator("[data-testid=result-stamp]").inner_text()
            check(
                "→" in size_text and "KB" in size_text,
                "体积对比展示原体积 → 成品体积",
                size_text,
            )
            check(
                jpeg_card.locator("[data-testid=result-stamp].is-pass svg").count() == 1,
                "达标成品带 ✓ 标记",
            )
            check(
                bool(card_box) and card_box["width"] >= 600,
                "有图时使用通栏宽行队列",
                str(card_box),
            )
            check(
                page.locator(".result-list").evaluate(
                    "el => getComputedStyle(el).flexDirection"
                )
                == "column",
                "结果队列为单列宽行布局",
            )

            gov_download = TMP / "download_kaobian.jpg"
            suggested, downloaded_size = download_card(page, jpeg_card, gov_download)
            check(suggested == data["name"], "单张下载文件名与成品命名一致", suggested)
            check(downloaded_size == int(data["bytes"]), "单张下载字节数与卡片一致")
            with Image.open(gov_download) as image:
                check(image.size == (295, 413), "下载的考编成品实际尺寸 295 × 413", str(image.size))
                check(image.format == "JPEG", "考编成品为 JPG", str(image.format))
                check(gov_download.stat().st_size <= JPEG_TARGET, "下载成品体积 ≤ 200 KB")

            # ----------------------------------------------------------
            print("\n[3] 政务 ≤500KB / 最长边 ≤1600")
            page.click("[data-preset=zhengwu]")
            scenario_text = page.locator(".preset-scenario").inner_text().strip()
            check(
                "医保" in scenario_text and "学信网" in scenario_text,
                "切换到政务预设后场景说明同步更新",
                scenario_text,
            )
            page.get_by_role("button", name=re.compile("重新压缩")).click()
            page.wait_for_function(
                """(name) => {
                    const card = [...document.querySelectorAll('[data-testid=result-card]')]
                        .find((el) => el.dataset.originalName === name);
                    return Boolean(card) && card.dataset.width === '1600'
                        && ['ok','ok_low_quality','passthrough','over_limit']
                            .includes(card.dataset.status);
                }""",
                arg="big_photo.jpg",
                timeout=120000,
            )
            data = card_data(jpeg_card)
            print(f"  {data}")
            check(
                data["status"] in ("ok", "ok_low_quality"),
                "政务压缩状态达标",
                data["status"],
            )
            check(int(data["bytes"]) <= GOV_TARGET, "政务 ≤ 500 KB 严格不超线", data["bytes"])
            check(
                max(int(data["width"]), int(data["height"])) <= 1600,
                "政务最长边 ≤ 1600 px",
                f"{data['width']}x{data['height']}",
            )
            zhengwu_duration = data["duration"]
            gov_download = TMP / "download_zhengwu.jpg"
            suggested, downloaded_size = download_card(page, jpeg_card, gov_download)
            check(suggested == data["name"], "政务下载文件名一致", suggested)
            check(downloaded_size == int(data["bytes"]), "政务下载字节数一致")
            with Image.open(gov_download) as image:
                check(
                    max(image.size) <= 1600,
                    "下载的政务成品最长边 ≤ 1600",
                    str(image.size),
                )
                check(image.format == "JPEG", "政务成品为 JPG", str(image.format))

            # ----------------------------------------------------------
            print("\n[4] 透明 PNG → JPG 白底")
            page.set_input_files("[data-testid=file-input]", str(png_path))
            page.wait_for_function(
                """() => document.querySelectorAll('[data-testid=result-card]').length >= 2""",
                timeout=30000,
            )
            png_card = wait_for_card(page, "transparent.png")
            png_data = card_data(png_card)
            print(f"  {png_data}")
            check(
                png_data["status"] in ("ok", "ok_low_quality"),
                "透明 PNG 转换状态达标",
                png_data["status"],
            )
            check(png_data["name"].endswith(".jpg"), "透明 PNG 输出 JPG", png_data["name"])
            check(int(png_data["bytes"]) <= GOV_TARGET, "透明 PNG 成品 ≤ 500 KB", png_data["bytes"])
            check(
                max(int(png_data["width"]), int(png_data["height"])) <= 1600,
                "透明 PNG 成品最长边 ≤ 1600",
                f"{png_data['width']}x{png_data['height']}",
            )
            png_download = TMP / "download_png_to_jpg.jpg"
            suggested, _ = download_card(page, png_card, png_download)
            check(suggested.endswith(".jpg"), "透明 PNG 下载扩展名为 .jpg", suggested)
            with Image.open(png_download) as image:
                rgb = image.convert("RGB")
                width, height = rgb.size
                corners = [
                    rgb.getpixel((0, 0)),
                    rgb.getpixel((width - 1, 0)),
                    rgb.getpixel((0, height - 1)),
                    rgb.getpixel((width - 1, height - 1)),
                    rgb.getpixel((width // 2, 2)),
                ]
                whiteness = min(min(pixel) for pixel in corners)
                check(
                    whiteness >= 245,
                    "透明 PNG 转 JPG 四角铺纯白底（无黑底）",
                    str(corners),
                )

            # ----------------------------------------------------------
            print("\n[5] 批量 ZIP")
            page.wait_for_function(
                """() => [...document.querySelectorAll('[data-testid=result-card]')]
                    .every((el) => ['ok','ok_low_quality','passthrough','over_limit'].includes(el.dataset.status))""",
                timeout=30000,
            )
            zip_download = TMP / "capline_batch.zip"
            with page.expect_download(timeout=30000) as info:
                page.get_by_role("button", name=re.compile("打包 ZIP")).click()
            info.value.save_as(zip_download)
            check(zip_download.stat().st_size > 0, "ZIP 下载体积大于 0")
            name_pattern = re.compile(r"^.+_\d+(?:\.\d+)?(?:KB|MB)\.(?:jpg|png|webp)$")
            with zipfile.ZipFile(zip_download) as archive:
                names = archive.namelist()
                print(f"  ZIP 内文件：{names}")
                check(len(names) == 2, "ZIP 内包含 2 张成品", str(len(names)))
                check(len(set(names)) == 2, "ZIP 内文件名自动去重")
                check(all(name_pattern.match(name) for name in names), "ZIP 文件名符合 原文件名_体积.ext")
                for name in names:
                    data_bytes = archive.read(name)
                    check(len(data_bytes) > 0, f"ZIP 条目 {name} 非空")
                    check(
                        data_bytes[:2] == b"\xff\xd8",
                        f"ZIP 条目 {name} 是合法 JPEG 数据",
                    )
                check(archive.testzip() is None, "ZIP CRC 校验通过")

            # ----------------------------------------------------------
            print("\n[5a] 结果区继续添加：Ctrl+V 粘贴与拖拽加图")
            cards_before = page.locator("[data-testid=result-card]").count()
            page.evaluate(
                """async () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 48;
                    canvas.height = 64;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#c62828';
                    ctx.fillRect(0, 0, 48, 64);
                    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                    const file = new File([blob], 'paste_test.png', { type: 'image/png' });
                    const transfer = new DataTransfer();
                    transfer.items.add(file);
                    window.dispatchEvent(new ClipboardEvent('paste', {
                        clipboardData: transfer,
                        bubbles: true,
                        cancelable: true,
                    }));
                }"""
            )
            page.wait_for_function(
                "(before) => document.querySelectorAll('[data-testid=result-card]').length > before",
                arg=cards_before,
                timeout=15000,
            )
            toast_text = page.locator("[data-testid=toast]").inner_text().strip()
            check(toast_text == "已加入 1 张图片", "Ctrl+V 粘贴继续加图", toast_text)

            page.evaluate(
                """async () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 64;
                    canvas.height = 48;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#1b6e3a';
                    ctx.fillRect(0, 0, 64, 48);
                    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                    const file = new File([blob], 'drop_test.png', { type: 'image/png' });
                    const transfer = new DataTransfer();
                    transfer.items.add(file);
                    const zone = document.querySelector('[data-testid=dropzone]');
                    zone.dispatchEvent(new DragEvent('drop', {
                        dataTransfer: transfer,
                        bubbles: true,
                        cancelable: true,
                    }));
                }"""
            )
            page.wait_for_function(
                "(before) => document.querySelectorAll('[data-testid=result-card]').length > before + 1",
                arg=cards_before,
                timeout=15000,
            )
            check(
                page.locator("[data-testid=result-card]").count() == cards_before + 2,
                "拖拽继续加图",
                str(page.locator("[data-testid=result-card]").count()),
            )

            # ----------------------------------------------------------
            print("\n[5b] 自定义 PNG 调色板量化（真实 upng-js）")
            gradient_path = build_gradient_fixture(TMP)
            page.click("[data-preset=custom]")
            check(
                page.locator(".preset-scenario").inner_text().strip() == "按指定上限与尺寸压缩",
                "自定义模式展示简短尺寸说明",
            )
            size_mode_value = page.locator("[data-testid=custom-size-mode]").input_value()
            check(
                size_mode_value == "original",
                "切换到自定义卡线时尺寸策略默认保持原尺寸",
                size_mode_value,
            )
            check(
                page.locator("[data-testid=custom-max-edge]").count() == 0,
                "保持原尺寸时不显示最长边输入框",
            )
            page.fill("[data-testid=custom-amount]", "25")
            page.select_option("[data-testid=custom-format]", "image/png")
            page.wait_for_timeout(200)
            page.set_input_files("[data-testid=file-input]", str(gradient_path))
            gradient_card = wait_for_card(page, "gradient.png")
            gradient_data = card_data(gradient_card)
            print(f"  {gradient_data}")
            check(gradient_data["status"] == "ok", "PNG 量化后严格达标", gradient_data["status"])
            check(
                int(gradient_data["bytes"]) <= 25 * KB,
                "自定义 PNG ≤ 25 KB 严格不超线",
                gradient_data["bytes"],
            )
            check(
                gradient_data["name"].endswith(".png"),
                "自定义 PNG 输出 .png 成品",
                gradient_data["name"],
            )
            check(
                gradient_data["colors"].isdigit()
                and 0 < int(gradient_data["colors"]) <= 256,
                "PNG 使用 upng-js 调色板量化（颜色数 ≤ 256）",
                gradient_data["colors"],
            )
            check(
                gradient_data["width"] == "1000" and gradient_data["height"] == "800",
                "自定义 PNG 保持原尺寸 1000 × 800",
                f"{gradient_data['width']}x{gradient_data['height']}",
            )
            png_out = TMP / "download_quantized.png"
            suggested, _ = download_card(page, gradient_card, png_out)
            check(suggested.endswith(".png"), "PNG 单张下载扩展名正确", suggested)
            with Image.open(png_out) as image:
                check(image.format == "PNG", "下载成品为真实 PNG", str(image.format))
                check(image.size == (1000, 800), "下载 PNG 尺寸 1000 × 800", str(image.size))
                check(png_out.stat().st_size <= 25 * KB, "下载 PNG 体积 ≤ 25 KB")

            # ----------------------------------------------------------
            print("\n[5c] 自定义尺寸：限制最大宽度 / 指定宽高 × 框内等比")
            page.select_option("[data-testid=custom-size-mode]", "maxWidth")
            check(
                page.locator("[data-testid=custom-max-width]").is_visible(),
                "选择限制最大宽度后显示最大宽度输入框",
            )
            page.fill("[data-testid=custom-max-width]", "1000")
            page.fill("[data-testid=custom-amount]", "1")
            page.select_option("[data-testid=custom-unit]", "MB")
            page.select_option("[data-testid=custom-format]", "image/jpeg")
            page.get_by_role("button", name=re.compile("重新压缩")).click()
            page.wait_for_function(
                """(name) => {
                    const card = [...document.querySelectorAll('[data-testid=result-card]')]
                        .find((el) => el.dataset.originalName === name);
                    return Boolean(card) && card.dataset.width === '1000'
                        && card.dataset.height === '750'
                        && ['ok','ok_low_quality','over_limit','passthrough']
                            .includes(card.dataset.status);
                }""",
                arg="big_photo.jpg",
                timeout=120000,
            )
            max_width_data = card_data(jpeg_card)
            check(
                max_width_data["width"] == "1000" and max_width_data["height"] == "750",
                "限制最大宽度按比例输出 1000 × 750",
                f"{max_width_data['width']}x{max_width_data['height']}",
            )
            check(
                int(max_width_data["bytes"]) <= 1 * MB,
                "限制最大宽度成品 ≤ 1 MB",
                max_width_data["bytes"],
            )

            page.select_option("[data-testid=custom-size-mode]", "exact")
            check(
                page.locator("[data-testid=custom-width]").is_visible()
                and page.locator("[data-testid=custom-height]").is_visible(),
                "指定宽高显示宽 / 高输入框",
            )
            page.fill("[data-testid=custom-width]", "500")
            page.fill("[data-testid=custom-height]", "500")
            check(
                page.locator("[data-testid=custom-fit-crop]").get_attribute("aria-pressed")
                == "true",
                "指定宽高默认使用居中裁切",
            )
            page.click("[data-testid=custom-fit-contain]")
            check(
                page.locator("[data-testid=custom-fit-contain]").get_attribute("aria-pressed")
                == "true"
                and page.locator("[data-testid=custom-fit-crop]").get_attribute("aria-pressed")
                == "false",
                "可在居中裁切与框内等比之间切换",
            )
            page.get_by_role("button", name=re.compile("重新压缩")).click()
            page.wait_for_function(
                """(name) => {
                    const card = [...document.querySelectorAll('[data-testid=result-card]')]
                        .find((el) => el.dataset.originalName === name);
                    return Boolean(card) && card.dataset.width === '500'
                        && card.dataset.height === '375'
                        && ['ok','ok_low_quality','over_limit','passthrough']
                            .includes(card.dataset.status);
                }""",
                arg="big_photo.jpg",
                timeout=120000,
            )
            fit_data = card_data(jpeg_card)
            check(
                fit_data["width"] == "500" and fit_data["height"] == "375",
                "框内等比保留原比例输出 500 × 375（不裁切）",
                f"{fit_data['width']}x{fit_data['height']}",
            )
            page.wait_for_function(
                """() => [...document.querySelectorAll('[data-testid=result-card]')]
                    .every((el) => ['ok','ok_low_quality','passthrough','over_limit']
                        .includes(el.dataset.status))""",
                timeout=180000,
            )

            # ----------------------------------------------------------
            print("\n[6] CompareDialog 原生对话框 / 滑块 / 200% 放大")
            jpeg_card.click()
            page.wait_for_selector("dialog[open]", timeout=10000)
            dialog = page.locator("[data-testid=compare-dialog]")
            check(dialog.is_visible(), "原生 <dialog> 通过 showModal() 打开")
            check(
                dialog.get_attribute("closedby") == "any",
                "dialog 含 closedby=\"any\"",
                str(dialog.get_attribute("closedby")),
            )
            check(
                page.evaluate(
                    """() => {
                        const d = document.querySelector('dialog');
                        const id = d?.getAttribute('aria-labelledby');
                        return Boolean(id && document.getElementById(id));
                    }"""
                ),
                "dialog aria-labelledby 指向有效标题",
            )
            check(
                page.evaluate("() => document.querySelector('dialog h1')?.textContent === '画质对比'"),
                "dialog 内使用 <h1> 主标题",
            )
            check(
                page.locator(".compare-hint").count() == 0
                and "拖动分割线对比前后" not in dialog.inner_text(),
                "对比弹窗底部操作说明书已移除",
            )

            viewport = page.locator("[data-testid=compare-viewport]")
            box = viewport.bounding_box()
            if not box:
                raise RuntimeError("对比视口不可见")
            page.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
            page.mouse.down()
            page.mouse.move(box["x"] + box["width"] * 0.72, box["y"] + box["height"] * 0.5, steps=8)
            page.mouse.up()
            split = int(viewport.get_attribute("data-split") or 0)
            check(64 <= split <= 80, "拖拽分割线改变前后对比比例", f"{split}%")

            page.click("[data-testid=zoom-200]")
            check(
                viewport.get_attribute("data-zoom") == "2",
                "点击 200% 切换到局部放大",
                str(viewport.get_attribute("data-zoom")),
            )
            transform_before = page.locator(".compare-pan").first.evaluate(
                "el => el.style.transform"
            )
            check("scale(2)" in transform_before, "对比画面应用 2 倍缩放", transform_before)

            page.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
            page.mouse.down()
            page.mouse.move(
                box["x"] + box["width"] * 0.5 + 70,
                box["y"] + box["height"] * 0.5 + 50,
                steps=8,
            )
            page.mouse.up()
            transform_after = page.locator(".compare-pan").first.evaluate(
                "el => el.style.transform"
            )
            check(
                transform_after != transform_before and "scale(2)" in transform_after,
                "200% 下拖拽画面可平移",
                transform_after,
            )
            page.screenshot(path=str(TMP / "compare_dialog.png"))

            page.click("[data-testid=compare-close]")
            page.wait_for_function(
                "() => !document.querySelector('dialog')?.open",
                timeout=10000,
            )
            check(
                page.locator("[data-testid=compare-dialog]").is_visible() is False,
                "显式关闭按钮可关闭 dialog",
            )

            # ----------------------------------------------------------
            print("\n[7] 亮/暗双态与无横向溢出")
            body_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            check(body_bg == "rgb(245, 245, 247)", "亮色主题画布色 #F5F5F7", body_bg)
            page.click(".theme-toggle")
            page.wait_for_timeout(150)
            theme = page.evaluate("() => document.documentElement.dataset.theme")
            body_bg_dark = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            check(theme == "dark", "点击切换为暗色主题", theme)
            check(body_bg_dark == "rgb(22, 22, 24)", "暗色主题画布色 #161618", body_bg_dark)
            check(
                page.evaluate("() => localStorage.getItem('capline-theme')") == "dark",
                "主题偏好写入 localStorage",
            )
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "桌面暗色态无横向溢出",
                f"overflow={overflow}px",
            )
            page.screenshot(path=str(TMP / "desktop_dark.png"), full_page=True)

            page.click(".theme-toggle")
            page.wait_for_timeout(120)
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "桌面亮色态无横向溢出",
                f"overflow={overflow}px",
            )
            page.screenshot(path=str(TMP / "desktop_light.png"), full_page=True)

            # ----------------------------------------------------------
            print("\n[8] 移动端（390x844）与 1024px 桌面边界")
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(250)
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "移动端亮色态无横向溢出",
                f"overflow={overflow}px",
            )
            page.screenshot(path=str(TMP / "mobile_light.png"), full_page=True)

            page.click(".theme-toggle")
            page.wait_for_timeout(150)
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "移动端暗色态无横向溢出",
                f"overflow={overflow}px",
            )
            page.screenshot(path=str(TMP / "mobile_dark.png"), full_page=True)

            # 移动端打开对比弹窗，确认全屏 dialog 不产生横向滚动。
            page.locator("[data-testid=result-card]").first.click()
            page.wait_for_selector("dialog[open]", timeout=10000)
            overflow_dialog = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow_dialog <= 1,
                "移动端对比弹窗无横向溢出",
                f"overflow={overflow_dialog}px",
            )
            page.screenshot(path=str(TMP / "mobile_dialog.png"), full_page=False)
            page.click("[data-testid=compare-close]")

            page.set_viewport_size({"width": 1024, "height": 800})
            page.wait_for_timeout(250)
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "1024px 桌面边界无横向溢出",
                f"overflow={overflow}px",
            )
            page.screenshot(path=str(TMP / "desktop_1024.png"), full_page=True)

            # 移动端空状态主画布：确认无图时画布本身也不横向溢出。
            mobile_context = browser.new_context(
                viewport={"width": 390, "height": 844},
                locale="zh-CN",
            )
            mobile_page = mobile_context.new_page()
            mobile_page.on(
                "console",
                lambda msg: console_errors.append(f"{msg.type}: {msg.text}")
                if msg.type == "error"
                else None,
            )
            mobile_page.on("pageerror", lambda error: page_errors.append(str(error)))
            mobile_page.goto(server_url, wait_until="networkidle")
            check(
                mobile_page.locator(".drop-canvas").is_visible(),
                "移动端无图时主拖放画布可见",
            )
            overflow = mobile_page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "移动端空状态主画布无横向溢出",
                f"overflow={overflow}px",
            )
            mobile_context.close()

            # ----------------------------------------------------------
            print("\n[8c] 单张移除、一键清空与异步队列竞态")
            page.set_viewport_size({"width": 1440, "height": 900})
            page.wait_for_timeout(250)
            desktop_cards = page.locator("[data-testid=result-card]")
            check(
                desktop_cards.count() >= 3,
                "移除测试前队列中存在多张结果",
                str(desktop_cards.count()),
            )

            desktop_actions_ok = True
            for index in range(desktop_cards.count()):
                card = desktop_cards.nth(index)
                card_box = card.bounding_box()
                actions = card.locator(".result-actions")
                actions_box = actions.bounding_box()
                if not card_box or not actions_box:
                    desktop_actions_ok = False
                    break
                if (
                    actions.evaluate("el => getComputedStyle(el).flexDirection") != "row"
                    or actions_box["x"] + actions_box["width"]
                    > card_box["x"] + card_box["width"] + 1
                    or actions.locator("[data-testid=compare-one]").count() != 1
                    or actions.locator("[data-testid=download-one]").count() != 1
                    or actions.locator("[data-testid=remove-one]").count() != 1
                ):
                    desktop_actions_ok = False
                    break
            check(
                desktop_actions_ok,
                "桌面每行右侧 对比 / 下载 / 移除 三按钮对齐且不溢出卡片",
            )

            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(250)
            mobile_cards = page.locator("[data-testid=result-card]")
            mobile_actions_ok = True
            for index in range(mobile_cards.count()):
                card = mobile_cards.nth(index)
                card_box = card.bounding_box()
                actions = card.locator(".result-actions")
                actions_box = actions.bounding_box()
                if not card_box or not actions_box:
                    mobile_actions_ok = False
                    break
                if (
                    actions.evaluate("el => getComputedStyle(el).flexDirection") != "column"
                    or actions_box["x"] + actions_box["width"]
                    > card_box["x"] + card_box["width"] + 1
                ):
                    mobile_actions_ok = False
                    break
            check(mobile_actions_ok, "390px 移动端三按钮纵向排列且不溢出卡片")
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "390px 移动端三按钮布局无横向溢出",
                f"overflow={overflow}px",
            )

            # 连续加入两张真实大图：第二张排队期间可被移除，第一张处理中被清空。
            page.click("[data-preset=kaobian]")
            count_before = page.locator("[data-testid=result-card]").count()
            page.set_input_files(
                "[data-testid=file-input]",
                [str(jpeg_path), str(jpeg_path)],
            )
            page.wait_for_function(
                "(before) => document.querySelectorAll('[data-testid=result-card]').length === before + 2",
                arg=count_before,
                timeout=15000,
            )
            page.wait_for_function(
                """() => document.querySelectorAll(
                    '[data-testid=result-card][data-status=queued]'
                ).length >= 1""",
                timeout=10000,
            )
            queued_card = page.locator("[data-testid=result-card]").last
            check(
                queued_card.locator("[data-testid=remove-one]").is_enabled(),
                "排队中的条目移除按钮可点击",
            )
            queued_card.locator("[data-testid=remove-one]").click()
            page.wait_for_function(
                "(before) => document.querySelectorAll('[data-testid=result-card]').length === before + 1",
                arg=count_before,
                timeout=10000,
            )
            check(
                page.locator("dialog[open]").count() == 0,
                "点击移除不会误触对比弹窗",
            )

            page.locator("[data-testid=clear-all]").click()
            page.wait_for_function(
                "() => document.querySelectorAll('[data-testid=result-card]').length === 0",
                timeout=10000,
            )
            check(page.locator(".drop-canvas").is_visible(), "清空后回到无图主拖放画布")
            check(
                page.locator("[data-testid=dropzone].drop-canvas").count() == 1,
                "清空后仅保留主拖放画布",
            )
            check(
                page.locator(".results-toolbar").count() == 0,
                "清空后结果工具栏与清空按钮一并消失",
            )
            check(
                page.locator("dialog[open]").count() == 0,
                "清空后对比 / 保存弹窗关闭",
            )
            overflow = page.evaluate(
                "() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth"
            )
            check(
                overflow <= 1,
                "清空后移动端主画布无横向溢出",
                f"overflow={overflow}px",
            )

            # 等待后台 worker 完成剩余压缩，确认已移除条目的结果不会写回列表。
            page.wait_for_timeout(6000)
            check(
                page.locator("[data-testid=result-card]").count() == 0
                and page.locator(".drop-canvas").is_visible(),
                "清空后后台压缩完成不会写回已移除条目",
            )

            # ----------------------------------------------------------
            print("\n[8b] 试试示例图 与 微信内置浏览器兜底")
            wechat_context = browser.new_context(
                viewport={"width": 390, "height": 844},
                accept_downloads=True,
                locale="zh-CN",
                user_agent=(
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                    "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 "
                    "MicroMessenger/8.0.47(0x18002f2c) NetType/WIFI Language/zh_CN"
                ),
            )
            wechat_page = wechat_context.new_page()
            wechat_page.on(
                "console",
                lambda msg: console_errors.append(f"{msg.type}: {msg.text}")
                if msg.type == "error"
                else None,
            )
            wechat_page.on("pageerror", lambda error: page_errors.append(str(error)))
            wechat_page.on("request", on_request)
            wechat_downloads: list[str] = []
            wechat_page.on(
                "download",
                lambda download: wechat_downloads.append(download.suggested_filename),
            )
            wechat_page.goto(server_url, wait_until="networkidle")

            wechat_notice = wechat_page.locator("[data-testid=wechat-notice]")
            check(wechat_notice.is_visible(), "微信 UA 展示微信下载提示条")
            notice_text = wechat_notice.inner_text()
            check(
                "在浏览器打开" in notice_text and "长按" in notice_text,
                "微信提示条文案完整",
                notice_text,
            )

            wechat_sample_button = wechat_page.locator("[data-testid=try-sample]")
            check(
                wechat_sample_button.is_visible(),
                "微信内无图主画布同样提供试试示例图按钮",
            )
            wechat_sample_button.click()
            sample_card = wait_for_card(wechat_page, "示例照片.jpg", timeout=180000)
            sample_data = card_data(sample_card)
            print(f"  {sample_data}")
            original_bytes = int(sample_data["originalBytes"] or 0)
            print(
                f"  示例图原始 {original_bytes / MB:.2f} MB → "
                f"{int(sample_data['bytes']) / KB:.1f} KB"
            )
            check(
                1.5 * MB <= original_bytes <= 4.5 * MB,
                "试试示例图实时合成 ≥1.5MB 高纹理大图",
                f"{original_bytes / MB:.2f} MB",
            )
            check(
                sample_data["status"] in ("ok", "ok_low_quality"),
                "示例图自动完成卡线压缩并达标",
                sample_data["status"],
            )
            check(
                int(sample_data["bytes"]) <= JPEG_TARGET,
                "示例图压缩后 ≤ 200 KB",
                sample_data["bytes"],
            )
            check(
                sample_data["width"] == "295" and sample_data["height"] == "413",
                "示例图按当前考编预设输出 295 × 413",
                f"{sample_data['width']}x{sample_data['height']}",
            )
            check(
                sample_data["name"].startswith("示例照片_") and sample_data["name"].endswith(".jpg"),
                "示例图成品命名为 示例照片_体积.jpg",
                sample_data["name"],
            )
            check(
                wechat_page.locator("[data-testid=wechat-notice]").is_visible(),
                "有图结果区仍展示微信提示条",
            )

            sample_card.locator("[data-testid=download-one]").click()
            wechat_page.wait_for_selector(
                "[data-testid=wechat-save-dialog][open]", timeout=10000
            )
            save_dialog = wechat_page.locator("[data-testid=wechat-save-dialog]")
            check(save_dialog.is_visible(), "微信内点击下载弹出长按保存预览")
            save_image = save_dialog.locator("img")
            check(save_image.is_visible(), "保存预览展示成品图片")
            check(
                save_image.get_attribute("alt") == sample_data["name"],
                "预览图片 alt 为成品文件名",
                str(save_image.get_attribute("alt")),
            )
            check(
                int(save_image.evaluate("el => el.naturalWidth") or 0) > 0,
                "预览图片实际加载成功",
            )
            pointer_events = save_image.evaluate("el => getComputedStyle(el).pointerEvents")
            check(
                pointer_events != "none",
                "预览图片可接收长按手势（pointer-events 非 none）",
                str(pointer_events),
            )
            check(
                "长按" in save_dialog.inner_text(),
                "保存预览包含长按保存提示",
            )
            check(
                not wechat_downloads,
                "微信内点击下载不触发直接下载",
                str(wechat_downloads),
            )
            wechat_page.screenshot(path=str(TMP / "wechat_save_dialog.png"))
            save_dialog.locator("[data-testid=wechat-save-close]").click()
            wechat_page.wait_for_function(
                "() => !document.querySelector('[data-testid=wechat-save-dialog]')?.open",
                timeout=10000,
            )
            check(
                save_dialog.is_visible() is False,
                "微信保存预览可正常关闭",
            )
            wechat_context.close()

            # ----------------------------------------------------------
            print("\n[9] 网络与控制台清洁度")
            check(not console_errors, "零 console.error", " | ".join(console_errors[:5]))
            check(not page_errors, "零 pageerror", " | ".join(page_errors[:5]))
            check(not external_requests, "零外网请求", " | ".join(external_requests[:5]))
            local_assets = [url for url in all_requests if "/assets/" in url]
            check(len(local_assets) >= 3, "JS / CSS / Worker 全部本地加载", str(len(local_assets)))
            check(
                any("worker-" in url for url in local_assets),
                "Worker 脚本由本地静态资源加载",
            )
            note(
                f"共 {len(all_requests)} 次请求，全部命中 localhost；"
                f"console.error={len(console_errors)}，pageerror={len(page_errors)}"
            )
            note(
                f"考编单张耗时 {kaobian_duration} ms；"
                f"政务单张耗时 {zhengwu_duration} ms"
            )

            context.close()
            browser.close()
            browser = None
    finally:
        if browser is not None:
            try:
                browser.close()
            except Exception:  # noqa: BLE001 - Playwright 上下文可能已关闭
                pass
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
        shutil.rmtree(TMP, ignore_errors=True)

    if failures:
        print("\n========== 验收失败 ==========")
        for failure in failures:
            print(f" - {failure}")
        return 1
    print("\n========== 验收通过：全部检查项 PASS ==========")
    for item in notes:
        print(f" note: {item}")
    return 0


def static_checks() -> None:
    print("[static] 检查构建产物中的 CSS / HTML / JS 硬约束")
    css_files = sorted((DIST / "assets").glob("index-*.css"))
    if not css_files:
        failures.append("未找到构建后的 CSS 产物")
        return
    css = css_files[-1].read_text(encoding="utf-8")
    html = (DIST / "index.html").read_text(encoding="utf-8")
    js_files = sorted((DIST / "assets").glob("*.js"))
    js = "\n".join(path.read_text(encoding="utf-8") for path in js_files)
    checks = [
        (
            re.search(
                r"@layer\s+reset\s*,\s*base\s*,\s*theme\s*,\s*components\s*,\s*utilities\s*;",
                css,
            )
            is not None,
            "声明完整 @layer 顺序",
        ),
        ("light-dark(" in css, "使用 light-dark() 映射亮暗令牌"),
        (re.search(r"color-mix\(\s*in oklab", css) is not None, "混色仅使用 color-mix(in oklab, …)"),
        ("oklch" not in css, "未使用 color-mix(in oklch) / oklch 中性色"),
        ("* {" not in css and "*{" not in css, "没有 * 全局重置"),
        ("forced-color-adjust" not in css, "没有 forced-color-adjust 覆盖"),
        (
            re.search(r"@media\s*\(forced-colors\s*:\s*active\)", css) is not None,
            "包含 forced-colors 兜底",
        ),
        (
            re.search(r"@media\s*\(prefers-reduced-motion\s*:\s*reduce\)", css) is not None,
            "包含 prefers-reduced-motion 兜底",
        ),
        ("dialog:modal" in css, "dialog:modal 防穿透样式存在"),
        ("dialog::backdrop" in css, "dialog::backdrop 样式存在"),
        (
            re.search(r"overscroll-behavior\s*:\s*contain", css) is not None,
            "弹窗设置 overscroll-behavior: contain",
        ),
        (re.search(r"overflow\s*:\s*hidden", css) is not None, "弹窗设置 overflow: hidden"),
        ("@import" not in css, "CSS 无 @import 外部资源"),
        ("http://" not in css and "https://" not in css, "CSS 无外部 URL"),
        (
            'src="http' not in html and 'href="http' not in html,
            "HTML 无外部资源引用（仅 data/blob 内联）",
        ),
        ("fonts.googleapis" not in html and "fonts.gstatic" not in html, "无外部字体"),
        (
            re.search(
                r'<meta name="color-scheme" content="light dark"\s*/?>\s*<script>',
                html,
            )
            is not None,
            "color-scheme meta 后紧跟同步防 FOUC 脚本",
        ),
        ("localStorage" in html, "内联脚本读写 localStorage"),
    ]

    forbidden_copy = [
        "本地离线",
        "已上传 0 B",
        "Worker 就绪",
        "严格不超红线",
        "零后端",
        "零上传",
        "零水印",
        "点击卡片也可打开对比",
        "压缩比",
        "拖动分割线对比前后",
    ]
    for phrase in forbidden_copy:
        checks.append((phrase not in js, f"构建产物已移除冗余文案「{phrase}」"))

    required_copy = [
        "拖入图片或文件夹",
        "或 Ctrl+V 粘贴",
        "选择图片",
        "选择文件夹",
        "添加图片",
        "选文件夹",
        "清空",
        "打包 ZIP",
        "重新压缩",
        "超限自动缩小尺寸",
        "清除拍摄信息 (EXIF)",
    ]
    for phrase in required_copy:
        checks.append((phrase in js, f"构建产物包含新结构文案「{phrase}」"))

    checks.append(("compare-hint" not in css, "对比弹窗底部操作说明样式已移除"))

    og_title = re.search(r'<meta\s+property="og:title"\s+content="([^"]*)"', html)
    og_description = re.search(r'<meta\s+property="og:description"\s+content="([^"]*)"', html)
    og_type = re.search(r'<meta\s+property="og:type"\s+content="website"', html)
    checks.append((og_type is not None, "index.html 含 og:type=website"))
    checks.append(
        (
            og_title is not None and bool(og_title.group(1).strip()),
            "index.html 含非空 og:title",
        )
    )
    checks.append(
        (
            og_description is not None and bool(og_description.group(1).strip()),
            "index.html 含非空 og:description",
        )
    )
    og_text = "".join(
        match.group(1) for match in (og_title, og_description) if match is not None
    )
    checks.append(
        (
            "http://" not in og_text and "https://" not in og_text,
            "OG 标题与描述不含外部 URL",
        )
    )
    image_assets = [
        path
        for path in (DIST / "assets").iterdir()
        if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}
    ]
    checks.append((not image_assets, "dist/ 未打包静态示例图片"))

    for passed, label in checks:
        check(passed, label)


if __name__ == "__main__":
    exit_code = 0
    try:
        exit_code = main()
    except Exception as exc:  # noqa: BLE001 - 顶层失败需要打印并退出非零
        print(f"\n[FATAL] {exc}")
        import traceback

        traceback.print_exc()
        exit_code = 2
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    sys.exit(exit_code)
