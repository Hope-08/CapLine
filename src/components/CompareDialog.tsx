import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { CompressStatus } from '../core/types';
import { formatLabel, formatSize } from '../core/presets';
import { AlertIcon, CheckIcon, CloseIcon, ZoomInIcon } from './Icons';
import type { ResultItem } from './ResultList';

interface CompareDialogProps {
  item: ResultItem | null;
  onClose: () => void;
}

interface DragState {
  mode: 'split' | 'pan';
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function statusText(status: CompressStatus): string {
  if (status === 'passthrough') return '原图直通';
  if (status === 'ok') return '严格达标';
  if (status === 'ok_low_quality') return '达标 · 画质复核';
  return '未达标';
}

export function CompareDialog({ item, onClose }: CompareDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const open = Boolean(item);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setSplit(50);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    // 不支持 closedby="any" 时，点击遮罩区域关闭。
    const handleClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const outside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (outside) dialog.close();
    };
    dialog.addEventListener('click', handleClick);
    return () => dialog.removeEventListener('click', handleClick);
  }, []);

  const setSplitFromClientX = (clientX: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    if (rect.width === 0) return;
    setSplit(clamp(((clientX - rect.left) / rect.width) * 100, 0, 100));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const target = event.target as HTMLElement;
    const onHandle = Boolean(target.closest('[data-compare-handle]'));

    if (onHandle || zoom === 1) {
      dragRef.current = {
        mode: 'split',
        startX: event.clientX,
        startY: event.clientY,
        originX: 0,
        originY: 0,
      };
      setSplitFromClientX(event.clientX);
    } else {
      dragRef.current = {
        mode: 'pan',
        startX: event.clientX,
        startY: event.clientY,
        originX: pan.x,
        originY: pan.y,
      };
    }
    viewport.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === 'split') {
      setSplitFromClientX(event.clientX);
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const maxX = ((zoom - 1) * rect.width) / 2;
    const maxY = ((zoom - 1) * rect.height) / 2;
    setPan({
      x: clamp(drag.originX + (event.clientX - drag.startX), -maxX, maxX),
      y: clamp(drag.originY + (event.clientY - drag.startY), -maxY, maxY),
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    const viewport = viewportRef.current;
    if (viewport?.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
  };

  const stageTransform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
  const clipPath = `inset(0 ${100 - split}% 0 0)`;
  const result = item?.result;
  const aspect = result ? result.width / result.height : 4 / 3;

  return (
    <dialog
      ref={dialogRef}
      className="compare-dialog"
      aria-labelledby="compare-title"
      onClose={onClose}
      data-testid="compare-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {item ? (
        <div className="compare-shell">
          <header className="compare-header">
            <div className="compare-title-block">
              <h1 id="compare-title">画质对比</h1>
              <p className="compare-subtitle" title={item.name}>
                {item.name}
              </p>
            </div>
            <button
              type="button"
              className="icon-button compare-close"
              onClick={onClose}
              aria-label="关闭对比"
              data-testid="compare-close"
            >
              <CloseIcon size={16} />
            </button>
          </header>

          <div className="compare-toolbar">
            <div className="zoom-group" role="group" aria-label="放大倍率">
              <button
                type="button"
                className={zoom === 1 ? 'is-active' : ''}
                aria-pressed={zoom === 1}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                <ZoomInIcon size={14} />
                100%
              </button>
              <button
                type="button"
                className={zoom === 2 ? 'is-active' : ''}
                aria-pressed={zoom === 2}
                onClick={() => setZoom(2)}
                data-testid="zoom-200"
              >
                <ZoomInIcon size={14} />
                200%
              </button>
            </div>
            <label className="compare-range-label">
              <span>分割线</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(split)}
                onChange={(event) => setSplit(Number(event.target.value))}
                data-testid="compare-range"
              />
              <span className="num split-readout">{Math.round(split)}%</span>
            </label>
          </div>

          <div
            ref={viewportRef}
            className={`compare-viewport${zoom > 1 ? ' is-zoomed' : ''}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            data-testid="compare-viewport"
            data-split={Math.round(split)}
            data-zoom={zoom}
            style={{ '--compare-ar': String(aspect) } as CSSProperties}
          >
            <div className="compare-pan" style={{ transform: stageTransform }}>
              <img
                className="compare-image"
                src={item.originalUrl}
                alt="原图"
                draggable={false}
              />
            </div>

            <div className="compare-clip" style={{ clipPath }}>
              <div className="compare-pan" style={{ transform: stageTransform }}>
                <img
                  className="compare-image"
                  src={item.resultUrl ?? item.originalUrl}
                  alt="压缩后"
                  draggable={false}
                />
              </div>
            </div>

            <div className="compare-divider" style={{ left: `${split}%` }} aria-hidden="true">
              <button type="button" className="compare-handle" data-compare-handle aria-label="拖动对比分割线" />
            </div>

            <span className="compare-tag compare-tag-after num">压缩后</span>
            <span className="compare-tag compare-tag-before num">原图</span>
          </div>

          <footer className="compare-footer">
            <div className="compare-info num">
              <span>
                {formatSize(item.size)} → <strong>{result ? formatSize(result.bytes) : '—'}</strong>
              </span>
              {result ? (
                <>
                  <span>
                    {result.width} × {result.height} px
                  </span>
                  <span>{formatLabel(result.format)}</span>
                  {result.quality !== null ? <span>q {result.quality.toFixed(2)}</span> : null}
                </>
              ) : null}
            </div>
            {result ? (
              <span className={`compare-status ${result.status === 'over_limit' ? 'is-danger' : result.status === 'ok_low_quality' ? 'is-warn' : 'is-pass'}`}>
                {result.status === 'ok' || result.status === 'passthrough' ? (
                  <CheckIcon size={13} />
                ) : (
                  <AlertIcon size={13} />
                )}
                {statusText(result.status)}
              </span>
            ) : null}
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
