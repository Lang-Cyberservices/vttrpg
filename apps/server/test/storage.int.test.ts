import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';
import type { Storage } from '../src/storage/storage.js';
import { testConfig } from './helpers.js';

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

async function exercise(storage: Storage) {
  const key = `test/${randomUUID()}.bin`;
  const data = Buffer.from('conteúdo de teste');
  await storage.put(key, data, 'application/octet-stream');
  const obj = await storage.get(key);
  expect(obj).not.toBeNull();
  expect((await readAll(obj!.body)).equals(data)).toBe(true);
  await storage.delete(key);
  expect(await storage.get(key)).toBeNull();
}

describe('storage', () => {
  it('disco local: put/get/delete', async () => {
    await exercise(new LocalStorage(await mkdtemp(join(tmpdir(), 'vtt-local-'))));
  });

  it('disco local recusa chaves que escapam da pasta', async () => {
    const s = new LocalStorage(await mkdtemp(join(tmpdir(), 'vtt-local-')));
    await expect(s.put('../fora.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow('inválida');
  });

  // O CI não sobe o MinIO (as imagens saíram do Docker Hub): SKIP_S3_TESTS=1 lá.
  it.skipIf(process.env.SKIP_S3_TESTS === '1')('S3 (MinIO de dev): put/get/delete', async () => {
    const config = await testConfig({
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
      S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? 'vttrpg',
      S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? 'vttrpg-dev-secret',
    });
    await exercise(new S3Storage(config));
  });
});
