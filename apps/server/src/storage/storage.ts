import type { Readable } from 'node:stream';
import type { Config } from '../config.js';

/** Armazenamento de binários (mapas, imagens). S3/MinIO ou disco local. */
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Readable; size?: number } | null>;
  delete(key: string): Promise<void>;
}

export async function createStorage(config: Config): Promise<Storage> {
  if (config.STORAGE_DRIVER === 'local') {
    const { LocalStorage } = await import('./local.js');
    return new LocalStorage(config.LOCAL_STORAGE_DIR);
  }
  const { S3Storage } = await import('./s3.js');
  return new S3Storage(config);
}
