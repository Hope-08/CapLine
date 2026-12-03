import { zipSync, unzipSync } from 'fflate';
import type { ZipEntry } from './types';

/** 同名文件自动去重：photo.jpg → photo_2.jpg → photo_3.jpg。 */
export function uniqueEntryName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let index = 2;
  let candidate = `${base}_${index}${ext}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${base}_${index}${ext}`;
  }
  used.add(candidate);
  return candidate;
}

/** 用 fflate 同步打包为 ZIP Blob，批量结果可直接下载。 */
export async function createZipBlob(entries: ZipEntry[]): Promise<Blob> {
  const used = new Set<string>();
  const files: Record<string, Uint8Array> = {};
  for (const entry of entries) {
    const name = uniqueEntryName(entry.name, used);
    files[name] = new Uint8Array(await entry.blob.arrayBuffer());
  }
  const zipped = zipSync(files, { level: 6 });
  return new Blob([zipped as unknown as BlobPart], { type: 'application/zip' });
}

/** 单元测试与校验辅助：解压 ZIP 得到文件名 → 字节。 */
export function readZip(blob: Blob): Promise<Record<string, Uint8Array>> {
  return blob.arrayBuffer().then((buffer) => unzipSync(new Uint8Array(buffer)));
}
