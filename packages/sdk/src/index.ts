/**
 * SDK de módulos do vttrpg (API pública 1.x). Só tipos e auxiliares: o
 * código do módulo roda no servidor isolado (QuickJS) ou num painel (iframe)
 * e recebe o objeto global `vtt` pronto. Use os tipos para ter autocompletar
 * e checagem com JSDoc (`// @ts-check`) ou TypeScript compilado para JS.
 */
import type {
  ActorDto,
  ApplyDamageInput,
  Capability,
  ChatMessageDto,
  CombatDto,
  ModuleEventPayloads,
  ModuleManifest,
  PublicApiName,
  RollInput,
  RunActionResultDto,
  SendChatInput,
  TokenDto,
} from '@vttrpg/shared';

export type {
  Capability,
  ModuleEvent,
  ModuleEventPayloads,
  ModuleManifest,
  PublicApiName,
} from '@vttrpg/shared';

/** Versão da API pública que este SDK descreve. */
export const SDK_API_VERSION = '1.0.0';

/**
 * Entradas e saídas das chamadas da API pública. As entradas são as mesmas
 * das operações da interface; as regras de permissão também.
 */
export interface ApiCalls {
  'actors.list': { input: Record<string, never>; output: ActorDto[] };
  'actors.get': { input: { actorId: number }; output: ActorDto };
  'actors.create': {
    input: { name: string; type?: string; imageAssetId?: number | null };
    output: ActorDto;
  };
  'actors.update': {
    input: {
      id: number;
      version: number;
      patch: {
        name?: string;
        type?: string;
        imageAssetId?: number | null;
        defaultOwnership?: string;
      };
    };
    output: ActorDto;
  };
  'sheet.update': {
    input: { actorId?: number; tokenId?: number; changes: Record<string, unknown> };
    output: unknown;
  };
  'tokens.get': { input: { sceneId: number; ids: number[] }; output: TokenDto[] };
  'tokens.update': {
    input: { id: number; version: number; patch: Record<string, unknown> };
    output: TokenDto;
  };
  'chat.send': { input: SendChatInput; output: ChatMessageDto };
  'dice.roll': { input: RollInput; output: ChatMessageDto };
  'combat.get': { input: { sceneId: number }; output: CombatDto | null };
  'actions.run': {
    input: { actorId?: number; tokenId?: number; actionId: string; locale?: string };
    output: RunActionResultDto;
  };
  'items.use': {
    input: { id: number; actionId: string; tokenId?: number; locale?: string };
    output: RunActionResultDto;
  };
  'damage.apply': { input: ApplyDamageInput; output: unknown };
  'effects.add': {
    input: {
      actorId?: number;
      tokenId?: number;
      conditionId?: string;
      name?: string;
      unit?: string;
      amount?: number;
    };
    output: unknown;
  };
}

/** Todos os nomes, para conferir contra a plataforma. */
export const API_CALLS = [
  'actors.list',
  'actors.get',
  'actors.create',
  'actors.update',
  'sheet.update',
  'tokens.get',
  'tokens.update',
  'chat.send',
  'dice.roll',
  'combat.get',
  'actions.run',
  'items.use',
  'damage.apply',
  'effects.add',
] as const satisfies readonly (keyof ApiCalls)[];

type Event<E extends keyof ModuleEventPayloads> = ModuleEventPayloads[E] & {
  campaignId: number;
  at: string;
};

export interface NetResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** O `vtt` global do código de servidor (`server.js`). */
export interface ServerVtt {
  readonly apiVersion: string;
  readonly moduleId: string;
  /** Configurações da campanha, já validadas pelos tipos do manifesto. */
  readonly settings: Readonly<Record<string, string | number | boolean>>;
  on<E extends keyof ModuleEventPayloads>(
    event: E,
    fn: (data: Event<E>) => void | Promise<void>,
  ): void;
  /** Exige a capacidade do nome; age em nome do mestre que ativou o módulo. */
  api<N extends PublicApiName>(name: N, data: ApiCalls[N]['input']): Promise<ApiCalls[N]['output']>;
  /** Exige `store`. Até 1 MB por módulo e campanha; `null` apaga. */
  readonly store: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
  };
  /** Exige `net`: só https, só os hosts do manifesto, 5 s e 256 KB. */
  readonly net: {
    fetch(
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ): Promise<NetResponse>;
  };
}

/** O `vtt` global de uma macro com script: a API com as permissões de quem roda. */
export interface MacroVtt {
  readonly apiVersion: string;
  readonly context: {
    userId: number;
    role: 'gm' | 'player' | 'observer';
    campaignId: number;
    sceneId: number | null;
    tokenId: number | null;
    actorId: number | null;
    activeCombatant: { tokenId: number; name: string } | null;
  };
  api<N extends PublicApiName>(name: N, data: ApiCalls[N]['input']): Promise<ApiCalls[N]['output']>;
}

/** O `vtt` global de um painel (`<script src="/sdk/vtt-client.js">`). */
export interface ClientVtt {
  readonly apiVersion: string;
  readonly context: PanelContext | null;
  ready(): Promise<PanelContext>;
  /** Como o usuário que vê o painel, limitado às capacidades do módulo. */
  call<N extends PublicApiName>(
    name: N,
    data: ApiCalls[N]['input'],
  ): Promise<ApiCalls[N]['output']>;
  on<E extends keyof ModuleEventPayloads>(
    event: E,
    fn: (data: ModuleEventPayloads[E]) => void,
  ): () => void;
  on(event: 'store.changed', fn: (data: { key: string }) => void): () => void;
  on(event: 'context', fn: (data: PanelContext) => void): () => void;
  readonly store: {
    get<T = unknown>(key: string): Promise<T | null>;
    /** Só o mestre grava pelo painel. */
    set(key: string, value: unknown): Promise<void>;
  };
}

export interface PanelContext {
  moduleId: string;
  panelId: string;
  userId: number;
  role: 'gm' | 'player' | 'observer';
  campaignId: number;
  sceneId: number | null;
  selectedTokenIds: number[];
  locale: string;
  theme: 'dark' | 'light';
  granted: Capability[];
}

/** Escreve o manifesto com checagem de tipos (o resultado vai para module.json). */
export function defineManifest<const M extends ModuleManifest>(m: M): M {
  return m;
}

/**
 * Organiza o código de servidor: `defineModule((vtt) => { vtt.on(...) })`.
 * Em `server.js`, chame com o `vtt` global.
 */
export function defineModule(setup: (vtt: ServerVtt) => void): (vtt: ServerVtt) => void {
  return setup;
}
