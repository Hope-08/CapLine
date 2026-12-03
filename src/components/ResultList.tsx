import type { CompressResult, CompressStage, FixAction } from '../core/types';
import { formatLabel, formatSize } from '../core/presets';
import {
  AlertIcon,
  CheckIcon,
  CompareIcon,
  DownloadIcon,
  RefreshIcon,
  TrashIcon,
} from './Icons';

export type ItemState = 'queued' | 'processing' | 'done' | 'error';

export interface ResultItem {
  id: string;
  file: File;
  name: string;
  mime: string;
  size: number;
  originalUrl: string;
  state: ItemState;
  stage?: CompressStage;
  result?: CompressResult;
  resultUrl?: string;
  error?: string;
}

export const STAGE_LABEL: Record<CompressStage, string> = {
  read: '读取文件头',
  decode: '解码与方向矫正',
  render: '缩放与铺底',
  encode: '二分卡线',
  shrink: '自动降分辨率',
  done: '完成',
};

interface ResultListProps {
  items: ResultItem[];
  onCompare: (item: ResultItem) => void;
  onDownload: (item: ResultItem) => void;
  onFix: (item: ResultItem, action: FixAction) => void;
  onRemove: (item: ResultItem) => void;
}

function statusClass(item: ResultItem): string {
  if (item.state === 'error') return 'is-danger';
  if (!item.result) return 'is-pending';
  if (item.result.status === 'over_limit') return 'is-danger';
  if (item.result.status === 'ok_low_quality') return 'is-warn';
  return 'is-pass';
}

function stateText(item: ResultItem): string {
  if (item.state === 'error') return '失败';
  if (!item.result) return item.state === 'queued' ? '排队中' : '处理中';
  if (item.result.status === 'over_limit') return '未达标';
  if (item.result.status === 'ok_low_quality') return '复核';
  return '达标';
}

function fixLabel(action: FixAction): string {
  if (action === 'enable-auto-scale') return '开启自动缩小尺寸并重压';
  if (action === 'convert-jpeg') return '转 JPG 重压';
  return '转 WebP 重压';
}

/** 成品名拆成可省略的基础部分与需完整可见的 _体积.ext 后缀。 */
function splitOutputName(name: string): { base: string; suffix: string } {
  const match = /(_\d+(?:\.\d+)?(?:KB|MB)\.(?:jpe?g|png|webp))$/i.exec(name);
  if (!match) return { base: name, suffix: '' };
  return { base: name.slice(0, name.length - match[1].length), suffix: match[1] };
}

export function ResultList({ items, onCompare, onDownload, onFix, onRemove }: ResultListProps) {
  return (
    <section className="results" aria-labelledby="results-heading">
      <h2 id="results-heading" className="visually-hidden">
        压缩队列
      </h2>

      <ul className="result-list">
        {items.map((item) => {
          const result = item.result;
          const done = Boolean(result && item.state === 'done');
          const clickable = done;
          const stamp = statusClass(item);
          const outputName = result?.outputName ?? item.name;
          const { base, suffix } = splitOutputName(outputName);

          return (
            <li
              key={item.id}
              className={`result-card${item.state === 'processing' ? ' is-busy' : ''}`}
              data-testid="result-card"
              data-status={result?.status ?? item.state}
              data-bytes={result?.bytes ?? ''}
              data-width={result?.width ?? ''}
              data-height={result?.height ?? ''}
              data-name={result?.outputName ?? ''}
              data-original-name={item.name}
              data-original-bytes={item.size}
              data-quality={result?.quality ?? ''}
              data-colors={result?.colors ?? ''}
              data-scale={result?.scale ?? ''}
              data-duration={result?.durationMs ?? ''}
              onClick={() => {
                if (clickable) onCompare(item);
              }}
              tabIndex={clickable ? 0 : -1}
              role={clickable ? 'button' : undefined}
              onKeyDown={(event) => {
                if (clickable && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault();
                  onCompare(item);
                }
              }}
            >
              <div className="result-thumb">
                <img
                  src={item.resultUrl ?? item.originalUrl}
                  alt={`${item.name} 预览`}
                  loading="lazy"
                  draggable={false}
                />
              </div>

              <div className="result-main">
                <h3 className="result-name-line" title={outputName} data-testid="result-name">
                  <span className="result-name-base" data-testid="result-name-base">
                    {base}
                  </span>
                  {suffix ? (
                    <span className="result-name-suffix num" data-testid="result-name-suffix">
                      {suffix}
                    </span>
                  ) : null}
                </h3>

                {done && result ? (
                  <>
                    <p className="result-meta num">
                      <span>
                        {result.width} × {result.height} px
                      </span>
                      <span>{formatLabel(result.format)}</span>
                      {result.quality !== null ? (
                        <span>q {result.quality.toFixed(2)}</span>
                      ) : result.colors !== null ? (
                        result.colors === 0 ? (
                          <span>无损 PNG</span>
                        ) : (
                          <span>{result.colors} 色</span>
                        )
                      ) : (
                        <span>原图直通</span>
                      )}
                    </p>

                    {result.warning &&
                    (result.status === 'ok_low_quality' || result.status === 'over_limit') ? (
                      <p className={`result-warning ${stamp}`}>{result.warning}</p>
                    ) : null}

                    {result.status === 'over_limit' && result.fixActions.length > 0 ? (
                      <div className="fix-actions">
                        {result.fixActions.map((action) => (
                          <button
                            key={action}
                            type="button"
                            className="button warn compact"
                            onClick={(event) => {
                              event.stopPropagation();
                              onFix(item, action);
                            }}
                          >
                            <RefreshIcon size={14} />
                            {fixLabel(action)}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : item.state === 'error' ? (
                  <p className="result-warning is-danger">{item.error ?? '压缩失败'}</p>
                ) : (
                  <div className="progress-block">
                    <div className="progress-track" aria-hidden="true">
                      <span className="progress-indeterminate" />
                    </div>
                    <p className="progress-label">
                      {item.state === 'queued'
                        ? '排队中，等待上一条完成'
                        : STAGE_LABEL[item.stage ?? 'read']}
                    </p>
                  </div>
                )}
              </div>

              <div className={`result-size ${stamp}`} data-testid="result-stamp">
                {done && result ? (
                  <>
                    <span className="size-old num">{formatSize(result.originalBytes)}</span>
                    <span className="size-arrow" aria-hidden="true">
                      →
                    </span>
                    <strong className="size-new num">{formatSize(result.bytes)}</strong>
                    {stamp === 'is-pass' ? (
                      <CheckIcon size={14} />
                    ) : (
                      <AlertIcon size={14} />
                    )}
                  </>
                ) : (
                  <span className="size-state num">{stateText(item)}</span>
                )}
              </div>

              <div className="result-actions">
                <button
                  type="button"
                  className="button ghost compact"
                  aria-label={`对比 ${outputName}`}
                  title="前后对比"
                  disabled={!done}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCompare(item);
                  }}
                  data-testid="compare-one"
                >
                  <CompareIcon size={14} />
                  <span className="action-label">对比</span>
                </button>
                <button
                  type="button"
                  className="button ghost compact"
                  aria-label={`下载 ${outputName}`}
                  title="下载成品"
                  disabled={!done}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDownload(item);
                  }}
                  data-testid="download-one"
                >
                  <DownloadIcon size={14} />
                  <span className="action-label">下载</span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`移除 ${item.name}`}
                  title="移除"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(item);
                  }}
                  data-testid="remove-one"
                >
                  <TrashIcon size={16} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
