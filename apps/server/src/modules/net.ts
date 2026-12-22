/**
 * Saída HTTP dos módulos (capacidade `net`): só https, só para os hosts que o
 * manifesto declarou e o mestre aprovou, nunca para endereços internos (o
 * IP é conferido na resolução de DNS que a própria conexão usa, contra DNS
 * rebinding). Sem seguir redirecionamentos, com prazo e limite de resposta.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { hostAllowed } from '@vttrpg/shared';

export const NET_TIMEOUT_MS = 5_000;
export const NET_MAX_RESPONSE = 256 * 1024;
export const NET_MAX_BODY = 64 * 1024;

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Cabeçalhos que o módulo não escolhe. */
const BLOCKED_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'cookie',
  'proxy-authorization',
  'upgrade',
]);

const internal = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  internal.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  internal.addSubnet(net, prefix, 'ipv6');
}

/** Endereço interno, de loopback, link-local, multicast ou reservado. */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return internal.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return internal.check(mapped[1]!, 'ipv4');
    return internal.check(address, 'ipv6');
  }
  return true;
}

export class NetError extends Error {}

export interface NetRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface NetResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Resolve só para endereços públicos; a conexão usa exatamente o IP conferido. */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 4);
    const list = addresses as unknown as { address: string; family: number }[];
    const ok = list.find((a) => !isInternalAddress(a.address));
    if (!ok || list.some((a) => isInternalAddress(a.address))) {
      return callback(new NetError(`'${hostname}' aponta para um endereço interno`), '', 4);
    }
    if ((options as { all?: boolean }).all) {
      (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
        ok,
      ]);
    } else callback(null, ok.address, ok.family);
  });
};

export async function moduleFetch(
  url: string,
  init: NetRequest,
  hosts: readonly string[],
): Promise<NetResponse> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new NetError('Endereço inválido');
  }
  if (target.protocol !== 'https:') throw new NetError('Só https é permitido');
  if (target.username || target.password) throw new NetError('Endereço com credenciais');
  if (target.port && target.port !== '443') throw new NetError('Só a porta 443');
  const host = target.hostname.toLowerCase();
  if (isIP(host)) throw new NetError('Use um nome de host, não um IP');
  if (!hostAllowed(host, hosts)) throw new NetError(`Host '${host}' não aprovado para o módulo`);

  const method = (init.method ?? 'GET').toUpperCase();
  if (!METHODS.has(method)) throw new NetError(`Método '${method}' não permitido`);
  const body = init.body === undefined ? undefined : String(init.body);
  if (body && Buffer.byteLength(body) > NET_MAX_BODY) throw new NetError('Corpo grande demais');
  const headers: Record<string, string> = { 'user-agent': 'mesa-de-rpg-module' };
  for (const [k, v] of Object.entries(init.headers ?? {})) {
    const key = k.toLowerCase();
    if (BLOCKED_HEADERS.has(key) || !/^[a-z0-9-]{1,64}$/.test(key)) continue;
    headers[key] = String(v).slice(0, 2000);
  }
  if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));

  return new Promise<NetResponse>((resolve, reject) => {
    const req = request(
      target,
      { method, headers, lookup: safeLookup, timeout: NET_TIMEOUT_MS },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > NET_MAX_RESPONSE) {
            req.destroy(new NetError('Resposta grande demais'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const out: Record<string, string> = {};
          for (const k of ['content-type', 'location', 'retry-after']) {
            const v = res.headers[k];
            if (typeof v === 'string') out[k] = v;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: out,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new NetError('A chamada demorou demais')));
    req.on('error', (err) => reject(err instanceof NetError ? err : new NetError(err.message)));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/**
 * Baixa um arquivo binário (catálogo de pacotes): só https na 443, sem IP
 * literal nem endereço interno (conferido no DNS), até 3 redirecionamentos,
 * cada um conferido de novo, e com tamanho máximo.
 */
export async function safeDownload(
  url: string,
  maxBytes: number,
  timeoutMs = 30_000,
  redirects = 3,
): Promise<Buffer> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new NetError('Endereço inválido');
  }
  if (target.protocol !== 'https:') throw new NetError('Só https é permitido');
  if (target.username || target.password) throw new NetError('Endereço com credenciais');
  if (target.port && target.port !== '443') throw new NetError('Só a porta 443');
  if (isIP(target.hostname)) throw new NetError('Use um nome de host, não um IP');

  return new Promise<Buffer>((resolve, reject) => {
    const req = request(
      target,
      {
        method: 'GET',
        headers: { 'user-agent': 'mesa-de-rpg-catalog' },
        lookup: safeLookup,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(new NetError('Redirecionamentos demais'));
          const next = new URL(res.headers.location, target).toString();
          safeDownload(next, maxBytes, timeoutMs, redirects - 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          return reject(new NetError(`Resposta ${status}`));
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > maxBytes) {
          req.destroy(new NetError('Arquivo grande demais'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(new NetError('Arquivo grande demais'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new NetError('O download demorou demais')));
    req.on('error', (err) => reject(err instanceof NetError ? err : new NetError(err.message)));
    req.end();
  });
}
