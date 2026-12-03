import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { resolveMime, SUPPORTED_MIME } from '../core/presets';
import { ClipboardIcon, FolderIcon, ImageIcon, UploadIcon } from './Icons';

interface DropZoneProps {
  variant: 'canvas' | 'toolbar';
  onFiles: (files: File[]) => void;
  onTrySample?: () => void;
  sampleBusy?: boolean;
  status?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}

async function collectEntry(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    await new Promise<void>((resolve, reject) => {
      fileEntry.file(
        (file) => {
          out.push(file);
          resolve();
        },
        (error) => reject(error),
      );
    });
    return;
  }

  if (entry.isDirectory) {
    const directory = entry as FileSystemDirectoryEntry;
    const reader = directory.createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) break;
      for (const child of batch) {
        await collectEntry(child, out);
      }
    }
  }
}

export function DropZone({
  variant,
  onFiles,
  onTrySample,
  sampleBusy = false,
  status,
  actions,
  children,
}: DropZoneProps) {
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  const acceptFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const supported: File[] = [];
      const rejected: string[] = [];
      for (const file of files) {
        const mime = resolveMime(file);
        if (SUPPORTED_MIME.has(mime)) supported.push(file);
        else rejected.push(file.name);
      }

      if (rejected.length > 0) {
        const preview = rejected.slice(0, 3).join('、');
        const more = rejected.length > 3 ? ` 等 ${rejected.length} 个文件` : '';
        setError(
          `不支持 ${preview}${more}。请先转为 JPG / PNG / WebP / BMP / AVIF 后再试。`,
        );
      } else {
        setError(null);
      }

      if (supported.length > 0) onFiles(supported);
    },
    [onFiles],
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const items = event.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
      if (files.length > 0) {
        event.preventDefault();
        acceptFiles(files);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [acceptFiles]);

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);

    const transfer = event.dataTransfer;
    const entries: FileSystemEntry[] = [];
    const files: File[] = [];

    for (const item of Array.from(transfer.items)) {
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
      else {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }

    for (const entry of entries) {
      await collectEntry(entry, files);
    }

    if (files.length === 0 && transfer.files.length > 0) {
      files.push(...Array.from(transfer.files));
    }

    acceptFiles(files);
  };

  const dragHandlers = {
    onDragEnter: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      dragDepth.current += 1;
      setDragActive(true);
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragActive(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => void handleDrop(event),
  };

  const openFilePicker = () => fileInputRef.current?.click();
  const openFolderPicker = () => folderInputRef.current?.click();

  const inputs = (
    <>
      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        accept="image/jpeg,image/png,image/webp,image/bmp,image/avif,.jpg,.jpeg,.png,.webp,.bmp,.avif"
        multiple
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          acceptFiles(files);
        }}
        data-testid="file-input"
      />
      <input
        ref={folderInputRef}
        className="visually-hidden"
        type="file"
        multiple
        // React 类型未声明 webkitdirectory，用展开属性透传。
        {...({ webkitdirectory: '' } as Record<string, string>)}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          acceptFiles(files);
        }}
        data-testid="folder-input"
      />
    </>
  );

  if (variant === 'canvas') {
    return (
      <div
        className={`dropzone drop-canvas${dragActive ? ' is-drag' : ''}`}
        onClick={openFilePicker}
        {...dragHandlers}
        data-testid="dropzone"
      >
        {inputs}

        <span className="drop-icon" aria-hidden="true">
          <UploadIcon size={26} />
        </span>

        <h2 className="drop-title">拖入图片或文件夹</h2>
        <p className="drop-sub">
          <ClipboardIcon size={14} />
          <span>或 Ctrl+V 粘贴</span>
          <span className="drop-dot" aria-hidden="true" />
          <ImageIcon size={14} />
          <span>JPG · PNG · WebP · BMP · AVIF</span>
        </p>

        <div className="drop-actions">
          <button
            type="button"
            className="button primary compact"
            onClick={(event) => {
              event.stopPropagation();
              openFilePicker();
            }}
          >
            选择图片
          </button>
          <button
            type="button"
            className="button ghost compact"
            onClick={(event) => {
              event.stopPropagation();
              openFolderPicker();
            }}
          >
            <FolderIcon size={15} />
            选择文件夹
          </button>
          {onTrySample ? (
            <button
              type="button"
              className="button ghost compact"
              disabled={sampleBusy}
              onClick={(event) => {
                event.stopPropagation();
                onTrySample();
              }}
              data-testid="try-sample"
            >
              {sampleBusy ? '正在合成示例图…' : '试试示例图'}
            </button>
          ) : null}
        </div>

        {error ? (
          <p className="drop-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <section
      className={`result-drop${dragActive ? ' is-drag' : ''}`}
      {...dragHandlers}
      data-testid="dropzone"
    >
      {inputs}

      <header className="results-toolbar">
        <div className="toolbar-status">{status}</div>
        <div className="toolbar-actions">
          <button type="button" className="button ghost compact" onClick={openFilePicker}>
            <ImageIcon size={14} />
            添加图片
          </button>
          <button type="button" className="button ghost compact" onClick={openFolderPicker}>
            <FolderIcon size={14} />
            选文件夹
          </button>
          {actions}
        </div>
      </header>

      {error ? (
        <p className="drop-error" role="alert">
          {error}
        </p>
      ) : null}

      {children}

      {dragActive ? (
        <div className="drop-overlay" aria-hidden="true">
          松开即可加入图片
        </div>
      ) : null}
    </section>
  );
}
