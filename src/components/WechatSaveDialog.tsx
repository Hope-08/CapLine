import { useEffect, useRef } from 'react';
import { CloseIcon } from './Icons';
import type { ResultItem } from './ResultList';

interface WechatSaveDialogProps {
  item: ResultItem | null;
  onClose: () => void;
}

/** 微信内置浏览器兜底：展示干净成品图，长按即可保存到相册。 */
export function WechatSaveDialog({ item, onClose }: WechatSaveDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const result = item?.result;
  const resultUrl = item?.resultUrl;
  const open = Boolean(result && resultUrl);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="wechat-save-dialog"
      aria-labelledby="wechat-save-title"
      onClose={onClose}
      data-testid="wechat-save-dialog"
    >
      {result && resultUrl ? (
        <div className="wechat-save-shell">
          <header className="wechat-save-header">
            <h2 id="wechat-save-title">保存成品</h2>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label="关闭保存预览"
              data-testid="wechat-save-close"
            >
              <CloseIcon size={16} />
            </button>
          </header>

          <div className="wechat-save-body">
            <img
              className="wechat-save-image"
              src={resultUrl}
              alt={result.outputName}
              draggable={false}
            />
            <p className="wechat-save-tip">长按图片保存到相册</p>
          </div>

          <footer className="wechat-save-footer">
            <button type="button" className="button secondary compact" onClick={onClose}>
              关闭
            </button>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
