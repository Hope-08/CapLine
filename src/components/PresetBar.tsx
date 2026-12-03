import type { CustomSettings, RuleSelection } from '../core/types';
import { PRESETS } from '../core/presets';
import { RefreshIcon, SlidersIcon } from './Icons';

interface PresetBarProps {
  selection: RuleSelection;
  onChange: (next: RuleSelection) => void;
  onRecompressAll: () => void;
  hasItems: boolean;
  busy: boolean;
}

interface ToggleRowProps {
  label: string;
  desc: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function ToggleRow({ label, desc, checked, onChange }: ToggleRowProps) {
  return (
    <div className="toggle-row">
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        <span className="toggle-desc">{desc}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`switch${checked ? ' is-on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  suffix,
  testId,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
  suffix?: string;
  testId?: string;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="field-control">
        <input
          className="text-input num"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          data-testid={testId}
          onChange={(event) => {
            const next = event.target.valueAsNumber;
            onChange(Number.isFinite(next) ? next : 0);
          }}
        />
        {suffix ? <span className="field-suffix">{suffix}</span> : null}
      </span>
    </label>
  );
}

export function PresetBar({ selection, onChange, onRecompressAll, hasItems, busy }: PresetBarProps) {
  const updateCustom = (patch: Partial<CustomSettings>) => {
    onChange({ ...selection, custom: { ...selection.custom, ...patch } });
  };
  const activePreset =
    selection.presetId === 'custom'
      ? null
      : PRESETS.find((preset) => preset.id === selection.presetId);

  return (
    <section className="panel preset-panel" aria-labelledby="preset-heading">
      <div className="panel-heading">
        <h2 id="preset-heading">
          <SlidersIcon size={15} />
          压缩规则
        </h2>
      </div>

      <div className="preset-list" role="radiogroup" aria-label="选择卡线预设">
        {PRESETS.map((preset) => {
          const active = selection.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`preset-item${active ? ' is-active' : ''}`}
              onClick={() => onChange({ ...selection, presetId: preset.id })}
              data-preset={preset.id}
            >
              <span className="preset-main">
                <span className="preset-name">{preset.shortName}</span>
                <span className="preset-caps num">{preset.capLabel}</span>
              </span>
              <span className="preset-meta">
                {preset.resize.mode === 'exact'
                  ? `${preset.resize.width} × ${preset.resize.height} px`
                  : preset.resize.mode === 'maxEdge'
                    ? `最长边 ≤ ${preset.resize.maxEdge} px`
                    : preset.resize.mode === 'maxWidth'
                      ? `宽 ≤ ${preset.resize.maxWidth} px`
                      : '保持原尺寸'}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={selection.presetId === 'custom'}
          className={`preset-item${selection.presetId === 'custom' ? ' is-active' : ''}`}
          onClick={() => onChange({ ...selection, presetId: 'custom' })}
          data-preset="custom"
        >
          <span className="preset-main">
            <span className="preset-name">自定义卡线</span>
            <span className="preset-caps num">自由红线</span>
          </span>
          <span className="preset-meta">KB / MB · JPG / WebP / PNG</span>
        </button>
      </div>

      <p className="preset-scenario" data-testid="preset-scenario">
        {activePreset ? activePreset.scenario : '按指定上限与尺寸压缩'}
      </p>

      {selection.presetId === 'kaobian' ? (
        <div className="preset-detail">
          <div className="segmented" role="group" aria-label="考编尺寸策略">
            <button
              type="button"
              className={selection.kaobianMode === 'crop' ? 'is-active' : ''}
              aria-pressed={selection.kaobianMode === 'crop'}
              onClick={() => onChange({ ...selection, kaobianMode: 'crop' })}
            >
              居中裁切 295 × 413
            </button>
            <button
              type="button"
              className={selection.kaobianMode === 'fit' ? 'is-active' : ''}
              aria-pressed={selection.kaobianMode === 'fit'}
              onClick={() => onChange({ ...selection, kaobianMode: 'fit' })}
            >
              等比缩放至框内
            </button>
          </div>
        </div>
      ) : null}

      {selection.presetId === 'custom' ? (
        <div className="custom-panel">
          <div className="field-row">
            <NumberField
              label="目标上限"
              value={selection.custom.amount}
              min={1}
              testId="custom-amount"
              onChange={(amount) => updateCustom({ amount })}
            />
            <label className="field">
              <span className="field-label">单位</span>
              <select
                className="select-input"
                value={selection.custom.unit}
                data-testid="custom-unit"
                onChange={(event) => updateCustom({ unit: event.target.value as CustomSettings['unit'] })}
              >
                <option value="KB">KB</option>
                <option value="MB">MB</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span className="field-label">输出格式</span>
            <select
              className="select-input"
              value={selection.custom.format}
              data-testid="custom-format"
              onChange={(event) =>
                updateCustom({ format: event.target.value as CustomSettings['format'] })
              }
            >
              <option value="image/jpeg">JPG</option>
              <option value="image/webp">WebP</option>
              <option value="image/png">PNG</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">尺寸策略</span>
            <select
              className="select-input"
              value={selection.custom.sizeMode}
              data-testid="custom-size-mode"
              onChange={(event) =>
                updateCustom({ sizeMode: event.target.value as CustomSettings['sizeMode'] })
              }
            >
              <option value="original">保持原尺寸</option>
              <option value="maxEdge">限制最长边</option>
              <option value="maxWidth">限制最大宽度</option>
              <option value="exact">指定宽高 (A × B)</option>
            </select>
          </label>

          {selection.custom.sizeMode === 'maxEdge' ? (
            <NumberField
              label="最长边"
              value={selection.custom.maxEdge}
              min={16}
              suffix="px"
              testId="custom-max-edge"
              onChange={(maxEdge) => updateCustom({ maxEdge })}
            />
          ) : null}

          {selection.custom.sizeMode === 'maxWidth' ? (
            <NumberField
              label="最大宽度"
              value={selection.custom.maxWidth}
              min={16}
              suffix="px"
              testId="custom-max-width"
              onChange={(maxWidth) => updateCustom({ maxWidth })}
            />
          ) : null}

          {selection.custom.sizeMode === 'exact' ? (
            <>
              <div className="field-row">
                <NumberField
                  label="宽"
                  value={selection.custom.width}
                  min={16}
                  suffix="px"
                  testId="custom-width"
                  onChange={(width) => updateCustom({ width })}
                />
                <NumberField
                  label="高"
                  value={selection.custom.height}
                  min={16}
                  suffix="px"
                  testId="custom-height"
                  onChange={(height) => updateCustom({ height })}
                />
              </div>
              <div className="segmented" role="group" aria-label="指定宽高处理方式">
                <button
                  type="button"
                  className={selection.custom.exactFit === 'crop' ? 'is-active' : ''}
                  aria-pressed={selection.custom.exactFit === 'crop'}
                  data-testid="custom-fit-crop"
                  onClick={() => updateCustom({ exactFit: 'crop' })}
                >
                  居中裁切
                </button>
                <button
                  type="button"
                  className={selection.custom.exactFit === 'fit' ? 'is-active' : ''}
                  aria-pressed={selection.custom.exactFit === 'fit'}
                  data-testid="custom-fit-contain"
                  onClick={() => updateCustom({ exactFit: 'fit' })}
                >
                  框内等比
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="toggle-group">
        <ToggleRow
          label="超限自动缩小尺寸"
          desc="质量压到底仍超限时，按比例缩小宽高"
          checked={selection.autoScale}
          onChange={(autoScale) => onChange({ ...selection, autoScale })}
        />
        <ToggleRow
          label="清除拍摄信息 (EXIF)"
          desc="移除拍摄地点、设备型号等相机信息"
          checked={selection.stripExif}
          onChange={(stripExif) => onChange({ ...selection, stripExif })}
        />
      </div>

      <button
        type="button"
        className="button secondary full-width"
        onClick={onRecompressAll}
        disabled={!hasItems || busy}
      >
        <RefreshIcon size={15} />
        {busy ? '正在重新压缩…' : '重新压缩'}
      </button>
    </section>
  );
}
