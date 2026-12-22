/**
 * Leitura de zip em streaming com limites (fflate). Usado pelo import de
 * campanha e pelos pacotes do M8: nada é gravado pelo nome que vem no zip.
 */
import type { Readable } from 'node:stream';
import { Unzip, UnzipInflate } from 'fflate';
import { AppError, badRequest } from '../http/errors.js';

export interface ZipReadOptions {
  /** Bytes do zip recebido. */
  maxBytes: number;
  maxEntries: number;
  /** Soma dos arquivos descompactados. */
  maxTotalBytes: number;
  /**
   * Limite de um arquivo pelo nome: `null` ignora o arquivo, um `Error`
   * recusa o zip inteiro.
   */
  limitFor(name: string): number | null | Error;
  /** Chamado a cada pedaço lido; devolver um erro recusa o zip. */
  onChunk?(name: string, bytes: number): Error | void;
}

/** Descompacta em streaming, recusando nomes estranhos, excesso de arquivos e de bytes. */
export function readZipStream(
  stream: Readable,
  opts: ZipReadOptions,
): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    const out = new Map<string, Buffer>();
    let entries = 0;
    let total = 0;
    let failed = false;
    let pending = 0;
    let ended = false;
    const fail = (err: Error) => {
      if (failed) return;
      failed = true;
      stream.destroy();
      reject(err);
    };
    const finish = () => {
      if (!failed && ended && pending === 0) resolve(out);
    };

    const unzip = new Unzip((file) => {
      if (failed) return;
      if (++entries > opts.maxEntries) return fail(badRequest('Arquivos demais no zip'));
      const name = file.name;
      if (name.endsWith('/')) return; // pasta
      const limit = opts.limitFor(name);
      if (limit instanceof Error) return fail(limit);
      if (limit === null) return; // ignorado
      if (out.has(name)) return fail(badRequest(`'${name}' repetido no zip`));
      const chunks: Uint8Array[] = [];
      let size = 0;
      pending++;
      file.ondata = (err, chunk, final) => {
        if (failed) return;
        if (err) return fail(badRequest(`Zip corrompido em '${name}'`));
        size += chunk.length;
        total += chunk.length;
        if (size > limit || total > opts.maxTotalBytes) {
          return fail(new AppError(413, 'too_large', `Conteúdo grande demais ('${name}')`));
        }
        const extra = opts.onChunk?.(name, chunk.length);
        if (extra) return fail(extra);
        chunks.push(chunk);
        if (final) {
          out.set(name, Buffer.concat(chunks));
          pending--;
          finish();
        }
      };
      try {
        file.start();
      } catch {
        fail(badRequest(`Compressão não suportada em '${name}'`));
      }
    });
    unzip.register(UnzipInflate);
    let received = 0;
    stream.on('data', (chunk: Buffer) => {
      if (failed) return;
      received += chunk.length;
      if (received > opts.maxBytes) {
        return fail(new AppError(413, 'too_large', 'Arquivo maior que o permitido'));
      }
      try {
        unzip.push(chunk);
      } catch {
        fail(badRequest('Arquivo não é um zip válido'));
      }
    });
    stream.on('end', () => {
      if (failed) return;
      try {
        unzip.push(new Uint8Array(0), true);
      } catch {
        return fail(badRequest('Arquivo não é um zip válido'));
      }
      ended = true;
      finish();
    });
    stream.on('error', (err) => fail(err));
  });
}
