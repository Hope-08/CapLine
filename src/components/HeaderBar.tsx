import { BrandIcon, MoonIcon, SunIcon } from './Icons';

interface HeaderBarProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function HeaderBar({ theme, onToggleTheme }: HeaderBarProps) {
  return (
    <header className="header-bar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <BrandIcon size={18} />
        </span>
        <span className="brand-text">
          <strong>CapLine</strong>
        </span>
      </div>

      <div className="header-actions">
        <button
          type="button"
          className="icon-button theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
          title={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
        >
          {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
        </button>
      </div>
    </header>
  );
}
