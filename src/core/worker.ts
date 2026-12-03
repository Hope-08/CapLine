import { compressImage } from './capline';
import { createBrowserCodec } from './codec';
import type { WorkerCompressRequest, WorkerResponse } from './types';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerCompressRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const request = event.data;
  if (!request || request.kind !== 'compress') return;
  void handleRequest(request);
};

async function handleRequest(request: WorkerCompressRequest): Promise<void> {
  const post = (message: WorkerResponse) => scope.postMessage(message);

  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    post({
      id: request.id,
      kind: 'done',
      ok: false,
      fallback: true,
      error: '当前浏览器不支持 Worker 内 OffscreenCanvas',
    });
    return;
  }

  try {
    const codec = createBrowserCodec({ offscreen: true });
    const result = await compressImage(
      { blob: request.blob, name: request.name, mime: request.mime },
      request.rule,
      codec,
      {
        onProgress: (stage) => post({ id: request.id, kind: 'progress', stage }),
      },
    );
    post({ id: request.id, kind: 'done', ok: true, result });
  } catch (error) {
    post({
      id: request.id,
      kind: 'done',
      ok: false,
      fallback: false,
      error: error instanceof Error ? error.message : '压缩失败',
    });
  }
}
