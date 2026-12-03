import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CompressClient } from './core/compressClient';
import { buildRule, DEFAULT_SELECTION, resolveMime } from './core/presets';
import { createSampleImageFile } from './core/sampleImage';
import { isWeChatBrowser, WECHAT_DOWNLOAD_HINT } from './core/wechat';
import { createZipBlob } from './core/zip';
import type { CompressRule, CompressStage, FixAction, RuleSelection } from './core/types';
import { CompareDialog } from './components/CompareDialog';
import { DropZone } from './components/DropZone';
import { HeaderBar } from './components/HeaderBar';
import { PresetBar } from './components/PresetBar';
import { ResultList } from './components/ResultList';
import type { ResultItem } from './components/ResultList';
import { WechatSaveDialog } from './components/WechatSaveDialog';
import { ZipIcon } from './components/Icons';

function readTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function zipTimestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
}

export default function App() {
  const [selection, setSelection] = useState<RuleSelection>(DEFAULT_SELECTION);
  const [items, setItems] = useState<ResultItem[]>([]);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(readTheme);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [wechatSaveItem, setWechatSaveItem] = useState<ResultItem | null>(null);
  const [isWeChat] = useState(() => isWeChatBrowser(navigator.userAgent));

  const clientRef = useRef<CompressClient | null>(null);
  const itemsRef = useRef<ResultItem[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const idRef = useRef(0);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    const client = new CompressClient();
    clientRef.current = client;
    return () => {
      client.terminate();
      clientRef.current = null;
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.originalUrl);
        if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      let stored: string | null = null;
      try {
        stored = localStorage.getItem('capline-theme');
      } catch {
        stored = null;
      }
      if (stored === 'light' || stored === 'dark') return;
      const next = event.matches ? 'dark' : 'light';
      setTheme(next);
      document.documentElement.dataset.theme = next;
    };
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('capline-theme', next);
    } catch {
      // 隐私模式下 localStorage 可能不可写，主题仍在本页生效。
    }
  }, [theme]);

  const updateItem = useCallback((id: string, updater: (item: ResultItem) => ResultItem) => {
    setItems((previous) => previous.map((item) => (item.id === id ? updater(item) : item)));
  }, []);

  const processItem = useCallback(
    async (item: ResultItem, rule: CompressRule) => {
      const isAlive = () => itemsRef.current.some((current) => current.id === item.id);
      if (!isAlive()) return;

      updateItem(item.id, (current) => {
        if (current.resultUrl) URL.revokeObjectURL(current.resultUrl);
        return {
          ...current,
          state: 'processing',
          stage: 'read',
          result: undefined,
          resultUrl: undefined,
          error: undefined,
        };
      });

      const client = clientRef.current ?? (clientRef.current = new CompressClient());

      try {
        const result = await client.compress(
          { blob: item.file, name: item.name, mime: item.mime },
          rule,
          (stage: CompressStage) => {
            if (!isAlive()) return;
            updateItem(item.id, (current) => ({ ...current, stage }));
          },
        );
        const resultUrl = URL.createObjectURL(result.blob);
        if (!isAlive()) {
          // 条目已被移除或清空：丢弃新产物，避免 ObjectURL 泄漏与状态写回。
          URL.revokeObjectURL(resultUrl);
          return;
        }
        updateItem(item.id, (current) => ({
          ...current,
          state: 'done',
          stage: 'done',
          result,
          resultUrl,
        }));
      } catch (error) {
        if (!isAlive()) return;
        updateItem(item.id, (current) => ({
          ...current,
          state: 'error',
          error: error instanceof Error ? error.message : '压缩失败',
        }));
      }
    },
    [updateItem],
  );

  const enqueue = useCallback(
    (item: ResultItem, rule: CompressRule) => {
      queueRef.current = queueRef.current.then(() => processItem(item, rule)).catch(() => undefined);
    },
    [processItem],
  );

  const handleFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const rule = buildRule(selection);
      const fresh: ResultItem[] = files.map((file) => {
        idRef.current += 1;
        return {
          id: `img-${idRef.current}`,
          file,
          name: file.name || `未命名-${idRef.current}.png`,
          mime: resolveMime(file),
          size: file.size,
          originalUrl: URL.createObjectURL(file),
          state: 'queued',
        };
      });
      setItems((previous) => [...previous, ...fresh]);
      itemsRef.current = [...itemsRef.current, ...fresh];
      for (const item of fresh) enqueue(item, rule);
      setNotice(`已加入 ${fresh.length} 张图片`);
    },
    [enqueue, selection],
  );

  const handleTrySample = useCallback(async () => {
    if (sampleBusy) return;
    setSampleBusy(true);
    setNotice('正在合成示例图…');
    try {
      // 先让按钮进入「合成中」状态，再进行主线程噪点绘制与编码。
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const file = await createSampleImageFile();
      handleFiles([file]);
    } catch {
      setNotice('示例图生成失败，请直接选择图片');
    } finally {
      setSampleBusy(false);
    }
  }, [handleFiles, sampleBusy]);

  const handleRecompressAll = useCallback(() => {    const all = itemsRef.current;
    if (all.length === 0) return;
    const rule = buildRule(selection);
    for (const item of all) enqueue(item, rule);
    setNotice(`已重新压缩 ${all.length} 张图片`);
  }, [enqueue, selection]);

  const handleFix = useCallback(
    (item: ResultItem, action: FixAction) => {
      const base = buildRule(selection);
      if (action === 'enable-auto-scale') {
        setSelection((previous) => ({ ...previous, autoScale: true }));
        enqueue(item, { ...base, autoScale: true });
        setNotice('已开启自动缩小尺寸并重压该图');
        return;
      }
      const format = action === 'convert-jpeg' ? 'image/jpeg' : 'image/webp';
      setSelection((previous) => ({
        ...previous,
        custom: { ...previous.custom, format },
      }));
      enqueue(item, { ...base, format });
      setNotice(`已按 ${format === 'image/jpeg' ? 'JPG' : 'WebP'} 格式重压该图`);
    },
    [enqueue, selection],
  );

  const handleDownload = useCallback(
    (item: ResultItem) => {
      if (!item.result || item.state !== 'done') return;
      if (isWeChat) {
        setWechatSaveItem(item);
        return;
      }
      downloadBlob(item.result.blob, item.result.outputName);
    },
    [isWeChat],
  );

  const handleRemove = useCallback((item: ResultItem) => {
    URL.revokeObjectURL(item.originalUrl);
    if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    setItems((previous) => previous.filter((current) => current.id !== item.id));
    itemsRef.current = itemsRef.current.filter((current) => current.id !== item.id);
    setCompareId((current) => (current === item.id ? null : current));
    setWechatSaveItem((current) => (current?.id === item.id ? null : current));
  }, []);

  const handleClearAll = useCallback(() => {
    for (const item of itemsRef.current) {
      URL.revokeObjectURL(item.originalUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    }
    setItems([]);
    itemsRef.current = [];
    setCompareId(null);
    setWechatSaveItem(null);
    setNotice(null);
  }, []);

  const handleZip = useCallback(async () => {
    const finished = itemsRef.current.filter((item) => item.state === 'done' && item.result);
    if (finished.length === 0) return;
    setZipBusy(true);
    try {
      const blob = await createZipBlob(
        finished.map((item) => ({
          name: item.result?.outputName ?? item.name,
          blob: item.result?.blob ?? item.file,
        })),
      );
      downloadBlob(blob, `CapLine_${zipTimestamp()}.zip`);
      setNotice(`已打包 ${finished.length} 张成品`);
    } catch (error) {
      setNotice(error instanceof Error ? `ZIP 打包失败：${error.message}` : 'ZIP 打包失败');
    } finally {
      setZipBusy(false);
    }
  }, []);

  const compareItem = useMemo(
    () => items.find((item) => item.id === compareId) ?? null,
    [items, compareId],
  );

  const busy = items.some((item) => item.state === 'processing' || item.state === 'queued');
  const doneItems = items.filter((item) => item.state === 'done' && item.result);
  const overLimit = doneItems.filter((item) => item.result?.status === 'over_limit').length;

  return (
    <div className="app-shell">
      <HeaderBar theme={theme} onToggleTheme={toggleTheme} />

      <main className="workspace">
        <aside className="sidebar">
          <PresetBar
            selection={selection}
            onChange={setSelection}
            onRecompressAll={handleRecompressAll}
            hasItems={items.length > 0}
            busy={busy}
          />
        </aside>

        <div className="content">
          {isWeChat ? (
            <p className="wechat-notice" role="note" data-testid="wechat-notice">
              {WECHAT_DOWNLOAD_HINT}
            </p>
          ) : null}

          {items.length === 0 ? (
            <DropZone
              variant="canvas"
              onFiles={handleFiles}
              onTrySample={handleTrySample}
              sampleBusy={sampleBusy}
            />
          ) : (
            <DropZone
              variant="toolbar"
              onFiles={handleFiles}
              status={
                <span className="results-summary num">
                  {items.length} 张 · 达标 {doneItems.length - overLimit} · 超限 {overLimit}
                </span>
              }
              actions={
                <>
                  <button
                    type="button"
                    className="button ghost compact"
                    data-testid="clear-all"
                    onClick={handleClearAll}
                  >
                    清空
                  </button>
                  <button
                    type="button"
                    className="button primary compact"
                    onClick={() => void handleZip()}
                    disabled={doneItems.length === 0 || zipBusy}
                  >
                    <ZipIcon size={14} />
                    {zipBusy ? '打包中…' : `打包 ZIP (${doneItems.length})`}
                  </button>
                </>
              }
            >
              <ResultList
                items={items}
                onCompare={(item) => setCompareId(item.id)}
                onDownload={handleDownload}
                onFix={handleFix}
                onRemove={handleRemove}
              />
            </DropZone>
          )}
        </div>
      </main>

      <CompareDialog item={compareItem} onClose={() => setCompareId(null)} />
      <WechatSaveDialog item={wechatSaveItem} onClose={() => setWechatSaveItem(null)} />

      {notice ? (
        <div className="toast" role="status" data-testid="toast">
          {notice}
        </div>
      ) : null}
    </div>
  );
}
