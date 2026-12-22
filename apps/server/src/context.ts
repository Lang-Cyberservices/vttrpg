import type { Redis } from 'ioredis';
import type { SessionStore } from './auth/sessions.js';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import type { Storage } from './storage/storage.js';
import type { ModuleRegistry } from './modules/registry.js';
import type { PackageManager } from './packages/manager.js';
import type { PackRegistry } from './packs/registry.js';
import type { SystemRegistry } from './systems/registry.js';

/**
 * Avisos das rotas HTTP para quem está conectado em tempo real. Fica opcional
 * para que o HTTP funcione (e seja testável) sem Socket.IO.
 */
export interface RealtimeNotifier {
  /** Papel mudou, entrou ou saiu alguém: ajusta as salas e avisa a mesa. */
  membershipChanged(campaignId: number, userId: number): Promise<void>;
  /** Sistema ou configuração do sistema da campanha mudou: todos recarregam. */
  systemChanged(campaignId: number): Promise<void>;
  /** Executa uma operação de tempo real como `who` (API HTTP v1). */
  dispatch(
    op: string,
    payload: unknown,
    who: { userId: number; campaignId: number },
  ): Promise<unknown>;
  campaignChanged(campaign: {
    id: number;
    name: string;
    status: string;
    activeSceneId: number | null;
  }): void;
}

/** Dependências compartilhadas por rotas HTTP e handlers de tempo real. */
export interface AppContext {
  config: Config;
  db: Database;
  redis: Redis;
  sessions: SessionStore;
  storage: Storage;
  systems: SystemRegistry;
  packs: PackRegistry;
  modules: ModuleRegistry;
  /** Pacotes instalados pela administração; troca os três registries acima ao recarregar. */
  packages: PackageManager;
  realtime?: RealtimeNotifier;
}
