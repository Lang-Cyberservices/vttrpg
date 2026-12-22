/**
 * Eventos do núcleo (RN-112, RN-104). Emitidos depois que a operação foi
 * gravada, no processo que a executou: cada evento sai uma vez, mesmo com
 * vários processos. Ouvintes (módulos, automações) rodam fora da operação:
 * um erro neles nunca desfaz nem atrasa o que já aconteceu.
 *
 * Cada evento também é publicado no Redis para os assinantes da API HTTP
 * (SSE), com o público que pode vê-lo.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type {
  MessageVisibility,
  ModuleEvent,
  ModuleEventName,
  ModuleEventPayloads,
} from '@vttrpg/shared';

/** Quem pode receber o evento fora do servidor (SSE da API pública). */
export type EventAudience =
  | { kind: 'all' }
  | { kind: 'gm' }
  | { kind: 'message'; authorId: number; visibility: MessageVisibility; recipients: number[] };

export interface BusEvent<N extends ModuleEventName = ModuleEventName> extends ModuleEvent<N> {
  audience: EventAudience;
  /**
   * Quantos ouvintes em cadeia levaram a este evento (0 = ação de uma
   * pessoa). Módulos e automações param de reagir a partir de MAX_EVENT_DEPTH,
   * contra laços (módulo que responde ao chat escrevendo no chat).
   */
  depth: number;
  /** Causado por uma automação do sistema: não dispara outras automações. */
  fromAutomation: boolean;
}

export const MAX_EVENT_DEPTH = 3;

/** Origem das operações em andamento (ouvinte que as disparou), via contexto assíncrono. */
export const eventOrigin = new AsyncLocalStorage<{ depth: number; automation: boolean }>();

export type EventListener = (event: BusEvent) => void | Promise<void>;

export function eventChannel(env: string, campaignId: number): string {
  return `vtt-ev:${env}:${campaignId}`;
}

export class EventBus {
  private readonly listeners = new Set<EventListener>();

  constructor(
    private readonly redis: Redis | null,
    private readonly env: string,
    private readonly log: FastifyBaseLogger,
  ) {}

  on(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit<N extends ModuleEventName>(
    campaignId: number,
    name: N,
    data: ModuleEventPayloads[N],
    audience: EventAudience,
  ): void {
    const origin = eventOrigin.getStore();
    const event: BusEvent<N> = {
      name,
      campaignId,
      data,
      at: new Date().toISOString(),
      audience,
      depth: origin?.depth ?? 0,
      fromAutomation: origin?.automation ?? false,
    };
    for (const fn of this.listeners) {
      // Fora da pilha da operação: a resposta ao cliente não espera os ouvintes.
      setImmediate(() => {
        Promise.resolve()
          .then(() => fn(event as BusEvent))
          .catch((err: unknown) => this.log.warn({ err, event: name }, 'ouvinte de evento falhou'));
      });
    }
    if (this.redis) {
      this.redis
        .publish(eventChannel(this.env, campaignId), JSON.stringify(event))
        .catch((err: unknown) => this.log.warn({ err }, 'falha ao publicar evento'));
    }
  }
}
