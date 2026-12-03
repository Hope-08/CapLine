import { compressImage } from './capline';
import { createBrowserCodec } from './codec';
import type { CompressResult, CompressRule, CompressStage, WorkerResponse } from './types';

export interface CompressJob {
  blob: Blob;
  name: string;
  mime: string;
}

export type ProgressHandler = (stage: CompressStage) => void;

interface PendingJob {
  job: CompressJob;
  rule: CompressRule;
  onProgress?: ProgressHandler;
  resolve: (result: CompressResult) => void;
  reject: (error: unknown) => void;
  fellBack: boolean;
}

/**
 * 压缩客户端：优先把任务投递到 Web Worker（OffscreenCanvas），
 * Worker 不可用、创建失败或运行时要求降级时，自动回到主线程 HTMLCanvasElement。
 */
export class CompressClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private sequence = 0;
  private pending = new Map<number, PendingJob>();

  constructor() {
    this.ensureWorker();
  }

  get usesWorker(): boolean {
    return this.worker !== null;
  }

  compress(job: CompressJob, rule: CompressRule, onProgress?: ProgressHandler): Promise<CompressResult> {
    this.ensureWorker();
    if (!this.worker) return this.runOnMainThread(job, rule, onProgress);

    return new Promise<CompressResult>((resolve, reject) => {
      const id = (this.sequence += 1);
      this.pending.set(id, { job, rule, onProgress, resolve, reject, fellBack: false });
      this.worker?.postMessage({ kind: 'compress', id, blob: job.blob, name: job.name, mime: job.mime, rule });
    });
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerFailed = true;
    for (const pending of this.pending.values()) {
      pending.reject(new Error('压缩任务已取消'));
    }
    this.pending.clear();
  }

  private ensureWorker(): void {
    if (this.worker || this.workerFailed) return;
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      this.workerFailed = true;
      return;
    }
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.handleMessage(event.data);
      worker.onerror = () => this.handleWorkerCrash();
      this.worker = worker;
    } catch {
      this.workerFailed = true;
    }
  }

  private handleWorkerCrash(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerFailed = true;
    const pendings = [...this.pending.values()];
    this.pending.clear();
    for (const pending of pendings) {
      void this.fallback(pending);
    }
  }

  private handleMessage(message: WorkerResponse): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;

    if (message.kind === 'progress') {
      pending.onProgress?.(message.stage);
      return;
    }

    this.pending.delete(message.id);

    if (message.ok) {
      pending.resolve(message.result);
      return;
    }

    if (message.fallback && !pending.fellBack) {
      pending.fellBack = true;
      void this.fallback(pending);
      return;
    }

    pending.reject(new Error(message.error || '压缩失败'));
  }

  private async fallback(pending: PendingJob): Promise<void> {
    try {
      pending.resolve(await this.runOnMainThread(pending.job, pending.rule, pending.onProgress));
    } catch (error) {
      pending.reject(error);
    }
  }

  private async runOnMainThread(
    job: CompressJob,
    rule: CompressRule,
    onProgress?: ProgressHandler,
  ): Promise<CompressResult> {
    const codec = createBrowserCodec({ offscreen: false });
    return compressImage({ blob: job.blob, name: job.name, mime: job.mime }, rule, codec, { onProgress });
  }
}
