import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { i18n } from '../i18n/index.js';
import {
  canEditToken,
  type ActorDto,
  type ActorPatch,
  type ChangeLogEntryDto,
  type CreateActorInput,
  type DuplicateActorInput,
  type ActorTypeView,
  type RunActionResultDto,
  type SheetValue,
  type SheetValues,
  type SystemConfig,
  type SystemStateDto,
  type Ack,
  type ChatMessageDto,
  type CreateSceneInput,
  type CreateTokenInput,
  type FogOp,
  type JoinResultDto,
  type MessageVisibility,
  type PresenceMemberDto,
  type SceneDto,
  type SceneStateDto,
  type SceneSummaryDto,
  type ServerToClientEvents,
  type TokenDto,
  type UpdateTokenInput,
} from '@vttrpg/shared';

export class SocketError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly current?: unknown,
  ) {
    super(message);
    this.name = 'SocketError';
  }
}

type Point = { x: number; y: number };
/** O que uma janela de ficha mostra: um ator, ou um token não vinculado. */
export type SheetTarget = { kind: 'actor'; id: number } | { kind: 'token'; id: number };
/** Cliente → servidor: todo evento é `(payload, ack)`; o formato é validado no servidor. */
type ClientEvents = Record<string, (payload: unknown, ack: (res: unknown) => void) => void>;
type TableSocket = Socket<ServerToClientEvents, ClientEvents>;
export type PingEvent = Parameters<ServerToClientEvents['ping']>[0];
export type RulerEvent = Parameters<ServerToClientEvents['ruler']>[0];

/** Estado da mesa em jogo. Uma conexão Socket.IO por aba. */
export const useTableStore = defineStore('table', () => {
  const socket = shallowRef<TableSocket | null>(null);
  const connected = ref(false);
  const error = ref('');
  const notice = ref('');

  const campaign = ref<JoinResultDto['campaign'] | null>(null);
  const me = ref<JoinResultDto['me'] | null>(null);
  const members = ref<PresenceMemberDto[]>([]);
  const scenes = ref<SceneSummaryDto[]>([]);
  const scene = ref<SceneDto | null>(null);
  const tokens = ref<TokenDto[]>([]);
  const messages = ref<ChatMessageDto[]>([]);
  const selectedTokenId = ref<number | null>(null);
  const historyExhausted = ref(false);
  const system = ref<SystemStateDto | null>(null);
  const actors = ref<ActorDto[]>([]);
  /** Fichas abertas na tela (janelas flutuantes). */
  const openSheets = ref<SheetTarget[]>([]);
  /** Visibilidade das rolagens (chat e ações da ficha). */
  const rollVisibility = ref<MessageVisibility>('public');

  // Ouvintes de efêmeros (o renderer do mapa se inscreve).
  const pingListeners = new Set<(p: PingEvent) => void>();
  const rulerListeners = new Set<(r: RulerEvent) => void>();

  const isGm = computed(() => me.value?.role === 'gm');
  const viewer = computed(() => me.value ?? { userId: 0, role: 'observer' as const });
  const readOnly = computed(() => campaign.value?.status === 'archived');
  const selectedToken = computed(
    () => tokens.value.find((t) => t.id === selectedTokenId.value) ?? null,
  );
  const actorsById = computed(() => new Map(actors.value.map((a) => [a.id, a])));
  const viewingInactive = computed(
    () => isGm.value && !!scene.value && scene.value.id !== campaign.value?.activeSceneId,
  );

  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  function flash(message: string): void {
    notice.value = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.value = ''), 4000);
  }

  async function request<T>(event: string, payload: unknown = {}): Promise<T> {
    const s = socket.value;
    if (!s) throw new SocketError('disconnected', 'Sem conexão');
    const res = (await s.timeout(10_000).emitWithAck(event, payload)) as Ack<T>;
    if (!res.ok) throw new SocketError(res.error, res.message, res.current);
    return res.data;
  }

  function upsertToken(token: TokenDto): void {
    if (token.sceneId !== scene.value?.id) return;
    const i = tokens.value.findIndex((t) => t.id === token.id);
    if (i === -1) tokens.value.push(token);
    else if (tokens.value[i]!.version <= token.version) tokens.value[i] = token;
  }

  function removeToken(tokenId: number): void {
    tokens.value = tokens.value.filter((t) => t.id !== tokenId);
    if (selectedTokenId.value === tokenId) selectedTokenId.value = null;
  }

  function addMessage(message: ChatMessageDto): void {
    if (messages.value.some((m) => m.id === message.id)) return;
    messages.value.push(message);
    if (messages.value.length > 500) messages.value.splice(0, messages.value.length - 500);
  }

  function upsertActor(actor: ActorDto): void {
    if (actor.campaignId !== campaign.value?.id) return;
    const i = actors.value.findIndex((a) => a.id === actor.id);
    if (i === -1) {
      actors.value.push(actor);
      actors.value.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    } else if (actors.value[i]!.version <= actor.version) actors.value[i] = actor;
  }

  function removeActor(actorId: number): void {
    actors.value = actors.value.filter((a) => a.id !== actorId);
    openSheets.value = openSheets.value.filter((x) => !(x.kind === 'actor' && x.id === actorId));
  }

  async function loadScene(sceneId: number | null): Promise<void> {
    selectedTokenId.value = null;
    if (sceneId === null) {
      scene.value = null;
      tokens.value = [];
      return;
    }
    const state = await request<SceneStateDto>('scene:get', { sceneId });
    scene.value = state.scene;
    tokens.value = state.tokens;
  }

  async function join(campaignId: number): Promise<void> {
    const res = await request<JoinResultDto>('campaign:join', { campaignId });
    campaign.value = res.campaign;
    me.value = res.me;
    members.value = res.members;
    scenes.value = res.scenes;
    messages.value = res.chat;
    historyExhausted.value = res.chat.length < 50;
    system.value = res.system;
    actors.value = res.actors;
    // Ao reconectar, o mestre continua na cena que estava vendo.
    const keep = isGm.value && scene.value && res.scenes.some((s) => s.id === scene.value!.id);
    await loadScene(keep ? scene.value!.id : res.campaign.activeSceneId);
  }

  function connect(campaignId: number): void {
    disconnect();
    error.value = '';
    const s: TableSocket = io({ path: '/socket.io', withCredentials: true });
    socket.value = s;

    s.on('connect', () => {
      connected.value = true;
      join(campaignId).catch((err: unknown) => {
        error.value = err instanceof Error ? err.message : String(err);
      });
    });
    s.on('disconnect', () => (connected.value = false));
    s.on('connect_error', (err) => {
      connected.value = false;
      if (err.message === 'unauthorized') error.value = err.message;
    });

    s.on('member:presence', ({ userId, online }) => {
      const m = members.value.find((x) => x.userId === userId);
      if (m) m.online = online;
    });
    s.on('member:updated', (p) => {
      members.value = p.members;
      // Meu papel mudou: entra de novo para receber o que o novo papel vê.
      const mine = p.members.find((m) => m.userId === me.value?.userId);
      if (mine && me.value && mine.role !== me.value.role) {
        join(campaignId).catch((err: unknown) => {
          error.value = err instanceof Error ? err.message : String(err);
        });
      }
    });
    s.on('member:removed', () => {
      error.value = 'removed';
      scene.value = null;
      tokens.value = [];
    });
    s.on('campaign:updated', (p) => {
      if (campaign.value) Object.assign(campaign.value, p);
    });
    s.on('scene:list', (p) => (scenes.value = p.scenes));
    s.on('scene:activated', ({ sceneId }) => {
      if (!campaign.value) return;
      campaign.value.activeSceneId = sceneId;
      // Jogadores seguem a cena ativa; o mestre só é levado se não estava vendo nada.
      if (!isGm.value || !scene.value) void loadScene(sceneId);
    });
    s.on('scene:updated', (p) => {
      if (p.scene.id === scene.value?.id) scene.value = p.scene;
    });
    s.on('scene:deleted', ({ sceneId }) => {
      scenes.value = scenes.value.filter((x) => x.id !== sceneId);
      if (scene.value?.id === sceneId) void loadScene(campaign.value?.activeSceneId ?? null);
    });
    s.on('fog:updated', (p) => {
      if (scene.value && p.sceneId === scene.value.id) {
        scene.value.fog = p.fog;
        scene.value.version = p.version;
      }
    });
    s.on('token:created', (p) => upsertToken(p.token));
    s.on('token:updated', (p) => upsertToken(p.token));
    s.on('token:deleted', (p) => {
      if (p.sceneId === scene.value?.id) removeToken(p.tokenId);
    });
    s.on('chat:message', (p) => addMessage(p.message));
    s.on('actor:upserted', (p) => upsertActor(p.actor));
    s.on('actor:removed', (p) => removeActor(p.actorId));
    s.on('system:updated', (p) => {
      system.value = p.system;
      // O schema mudou o que cada um vê: recarrega atores e tokens projetados.
      void request<ActorDto[]>('actor:list').then((list) => (actors.value = list));
      if (scene.value) void loadScene(scene.value.id);
    });
    s.on('ping', (p) => {
      if (p.sceneId === scene.value?.id) pingListeners.forEach((fn) => fn(p));
    });
    s.on('ruler', (p) => {
      if (p.sceneId === scene.value?.id) rulerListeners.forEach((fn) => fn(p));
    });
  }

  function disconnect(): void {
    socket.value?.removeAllListeners();
    socket.value?.disconnect();
    socket.value = null;
    connected.value = false;
    campaign.value = null;
    me.value = null;
    scene.value = null;
    tokens.value = [];
    messages.value = [];
    scenes.value = [];
    members.value = [];
    actors.value = [];
    system.value = null;
    openSheets.value = [];
  }

  // ---------- Ações ----------

  function actorLevelOf(actorId: number | null) {
    if (isGm.value) return 'owner' as const;
    return (actorId && actorsById.value.get(actorId)?.myLevel) || 'none';
  }

  function canMove(token: TokenDto): boolean {
    return (
      !readOnly.value && canEditToken(token, viewer.value, ['x', 'y'], actorLevelOf(token.actorId))
    );
  }

  /** Valores da ficha que o token mostra (barras): do ator se vinculado, próprios se não. */
  function tokenValues(token: TokenDto): SheetValues | null {
    if (token.sheet) return token.sheet.values;
    if (token.actorLink && token.actorId)
      return actorsById.value.get(token.actorId)?.values ?? null;
    return null;
  }

  // ---------- Atores e fichas (M2) ----------

  function openSheet(target: SheetTarget): void {
    const exists = openSheets.value.some((x) => x.kind === target.kind && x.id === target.id);
    if (!exists) openSheets.value.push(target);
  }

  function closeSheet(target: SheetTarget): void {
    openSheets.value = openSheets.value.filter(
      (x) => !(x.kind === target.kind && x.id === target.id),
    );
  }

  /** Abre a ficha que o token representa: a do ator, ou a própria se não vinculado. */
  function openTokenSheet(token: TokenDto): boolean {
    if (!token.actorId) return false;
    if (token.actorLink) {
      if (!actorsById.value.has(token.actorId)) return false;
      openSheet({ kind: 'actor', id: token.actorId });
    } else {
      // Sem ver o ator base, a ficha do token não traz nada que valha abrir.
      if (!token.sheet || (!isGm.value && !actorsById.value.has(token.actorId))) return false;
      openSheet({ kind: 'token', id: token.id });
    }
    return true;
  }

  async function createActor(input: CreateActorInput): Promise<ActorDto> {
    const actor = await request<ActorDto>('actor:create', input);
    upsertActor(actor);
    return actor;
  }

  async function updateActor(id: number, patch: ActorPatch): Promise<void> {
    const before = actorsById.value.get(id);
    if (!before) return;
    try {
      upsertActor(await request<ActorDto>('actor:update', { id, version: before.version, patch }));
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict' && err.current) {
        upsertActor(err.current as ActorDto);
        flash('conflict');
      } else throw err;
    }
  }

  async function deleteActor(actorId: number): Promise<void> {
    await request('actor:delete', { actorId });
    removeActor(actorId);
  }

  async function duplicateActor(input: DuplicateActorInput): Promise<ActorDto> {
    const actor = await request<ActorDto>('actor:duplicate', input);
    upsertActor(actor);
    return actor;
  }

  /**
   * Altera valores da ficha. Aplica na hora (otimista) e troca pelo que o
   * servidor devolver, que traz os derivados recalculados.
   */
  async function updateSheet(
    target: SheetTarget,
    changes: Record<string, SheetValue | null>,
  ): Promise<void> {
    const payload =
      target.kind === 'actor' ? { actorId: target.id, changes } : { tokenId: target.id, changes };
    const actor = target.kind === 'actor' ? actorsById.value.get(target.id) : undefined;
    const token =
      target.kind === 'token' ? tokens.value.find((t) => t.id === target.id) : undefined;
    const prevActor = actor && { ...actor, values: { ...actor.values } };
    const prevToken = token && { ...token };
    const optimistic = Object.fromEntries(
      Object.entries(changes).filter((e): e is [string, SheetValue] => e[1] !== null),
    );
    if (actor) Object.assign(actor.values, optimistic);
    if (token?.sheet) Object.assign(token.sheet.values, optimistic);
    try {
      const res = await request<{ actor?: ActorDto; token?: TokenDto }>('sheet:update', payload);
      if (res.actor) upsertActor(res.actor);
      if (res.token) upsertToken(res.token);
    } catch (err) {
      if (prevActor) upsertActor(prevActor);
      if (prevToken) {
        const j = tokens.value.findIndex((t) => t.id === prevToken.id);
        if (j !== -1) tokens.value[j] = prevToken;
      }
      throw err;
    }
  }

  async function actorHistory(
    target: SheetTarget,
    beforeId?: number,
  ): Promise<ChangeLogEntryDto[]> {
    return request<ChangeLogEntryDto[]>('actor:history', {
      ...(target.kind === 'actor' ? { actorId: target.id } : { tokenId: target.id }),
      ...(beforeId ? { beforeId } : {}),
    });
  }

  async function updateSystem(config: SystemConfig): Promise<void> {
    if (!system.value) return;
    system.value = await request<SystemStateDto>('system:update', {
      version: system.value.version,
      config,
    });
  }

  /** Coloca um token do ator na cena atual, no ponto dado (encaixado na grade). */
  async function placeActor(actorId: number, at: Point): Promise<TokenDto | null> {
    if (!scene.value) return null;
    const grid = scene.value.gridSize;
    return createToken({
      actorId,
      x: Math.max(0, Math.round((at.x - grid / 2) / grid) * grid),
      y: Math.max(0, Math.round((at.y - grid / 2) / grid) * grid),
    });
  }

  /** Atualização otimista: aplica já, corrige se o servidor recusar (RNF-005). */
  async function updateToken(id: number, patch: UpdateTokenInput['patch']): Promise<void> {
    const i = tokens.value.findIndex((t) => t.id === id);
    const before = tokens.value[i];
    if (!before) return;
    tokens.value[i] = { ...before, ...patch };
    try {
      upsertToken(await request<TokenDto>('token:update', { id, version: before.version, patch }));
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict' && err.current) {
        const j = tokens.value.findIndex((t) => t.id === id);
        if (j !== -1) tokens.value[j] = err.current as TokenDto;
        flash('conflict');
      } else {
        const j = tokens.value.findIndex((t) => t.id === id);
        if (j !== -1) tokens.value[j] = before;
        flash(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function createToken(input: Omit<CreateTokenInput, 'sceneId'>): Promise<TokenDto | null> {
    if (!scene.value) return null;
    const token = await request<TokenDto>('token:create', { ...input, sceneId: scene.value.id });
    upsertToken(token);
    selectedTokenId.value = token.id;
    return token;
  }

  async function deleteToken(tokenId: number): Promise<void> {
    await request('token:delete', { tokenId });
    removeToken(tokenId);
  }

  async function createScene(input: CreateSceneInput): Promise<SceneDto> {
    const created = await request<SceneDto>('scene:create', input);
    if (!scenes.value.some((s) => s.id === created.id)) {
      scenes.value.push({ id: created.id, name: created.name, sort: created.sort });
    }
    await loadScene(created.id);
    return created;
  }

  async function updateScene(patch: Record<string, unknown>): Promise<void> {
    if (!scene.value) return;
    try {
      scene.value = await request<SceneDto>('scene:update', {
        id: scene.value.id,
        version: scene.value.version,
        patch,
      });
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict' && err.current) {
        scene.value = err.current as SceneDto;
        flash('conflict');
      } else throw err;
    }
  }

  async function deleteScene(sceneId: number): Promise<void> {
    await request('scene:delete', { sceneId });
  }

  async function activateScene(sceneId: number | null): Promise<void> {
    await request('scene:activate', { sceneId });
  }

  async function applyFog(op: FogOp): Promise<void> {
    if (!scene.value) return;
    const res = await request<{ fog: SceneDto['fog']; version: number }>('fog:apply', {
      sceneId: scene.value.id,
      op,
    });
    if (scene.value) {
      scene.value.fog = res.fog;
      scene.value.version = res.version;
    }
  }

  async function setFog(enabled: boolean, reset?: 'covered' | 'revealed'): Promise<void> {
    if (!scene.value) return;
    const res = await request<{ fog: SceneDto['fog']; version: number }>('fog:set', {
      sceneId: scene.value.id,
      enabled,
      ...(reset ? { reset } : {}),
    });
    if (scene.value) {
      scene.value.fog = res.fog;
      scene.value.version = res.version;
    }
  }

  async function sendChat(text: string, recipients: number[] = []): Promise<void> {
    addMessage(
      await request<ChatMessageDto>('chat:send', {
        text,
        visibility: recipients.length ? 'whisper' : 'public',
        recipients,
      }),
    );
  }

  /**
   * Ficha de onde vêm os `@campo` de uma rolagem do chat: o token
   * selecionado, senão o primeiro personagem de que a pessoa é dona.
   */
  function rollSource(): { actorId?: number; tokenId?: number } {
    const tk = selectedToken.value;
    if (tk?.actorId) return { tokenId: tk.id };
    const own = actors.value.find((a) => a.myLevel === 'owner' && a.createdBy === me.value?.userId);
    return own ? { actorId: own.id } : {};
  }

  async function roll(
    expression: string,
    visibility: MessageVisibility,
    label?: string,
    recipients: number[] = [],
    source?: { actorId?: number; tokenId?: number },
  ): Promise<void> {
    const ref = source ?? (expression.includes('@') ? rollSource() : {});
    addMessage(
      await request<ChatMessageDto>('roll', { expression, visibility, label, recipients, ...ref }),
    );
  }

  /** Executa uma ação declarativa da ficha; o resultado chega pelo chat. */
  async function runAction(target: SheetTarget, actionId: string): Promise<RunActionResultDto> {
    const v = rollVisibility.value;
    return request<RunActionResultDto>('action:run', {
      ...(target.kind === 'actor' ? { actorId: target.id } : { tokenId: target.id }),
      actionId,
      visibility: v === 'whisper' ? 'gm' : v,
      locale: i18n.global.locale.value,
    });
  }

  /** Tipo de ator do sistema da campanha. */
  function actorType(type: string | undefined): ActorTypeView | undefined {
    return type ? system.value?.actorTypes.find((x) => x.id === type) : undefined;
  }

  /** Tipo de ator por trás de um token (o ator precisa estar visível). */
  function tokenActorType(token: TokenDto): ActorTypeView | undefined {
    return token.actorId ? actorType(actorsById.value.get(token.actorId)?.type) : undefined;
  }

  async function updateSystemSettings(settings: Record<string, SheetValue>): Promise<void> {
    if (!system.value) return;
    system.value = await request<SystemStateDto>('system:settings', {
      version: system.value.version,
      settings,
    });
  }

  async function loadOlderMessages(): Promise<void> {
    const first = messages.value[0];
    if (!first) return;
    const older = await request<ChatMessageDto[]>('chat:history', {
      beforeId: first.id,
      limit: 50,
    });
    if (older.length < 50) historyExhausted.value = true;
    messages.value = [...older, ...messages.value];
  }

  function ping(point: Point): void {
    if (scene.value)
      void request('ping', { sceneId: scene.value.id, ...point }).catch(() => undefined);
  }

  function ruler(points: Point[] | null): void {
    if (scene.value) {
      void request('ruler', { sceneId: scene.value.id, points }).catch(() => undefined);
    }
  }

  function onPing(fn: (p: PingEvent) => void): () => void {
    pingListeners.add(fn);
    return () => pingListeners.delete(fn);
  }
  function onRuler(fn: (r: RulerEvent) => void): () => void {
    rulerListeners.add(fn);
    return () => rulerListeners.delete(fn);
  }

  return {
    connected,
    error,
    notice,
    campaign,
    me,
    members,
    scenes,
    scene,
    tokens,
    messages,
    selectedTokenId,
    selectedToken,
    historyExhausted,
    system,
    actors,
    actorsById,
    openSheets,
    actorLevelOf,
    tokenValues,
    openSheet,
    closeSheet,
    openTokenSheet,
    createActor,
    updateActor,
    deleteActor,
    duplicateActor,
    updateSheet,
    actorHistory,
    updateSystem,
    updateSystemSettings,
    runAction,
    actorType,
    tokenActorType,
    rollVisibility,
    placeActor,
    isGm,
    readOnly,
    viewingInactive,
    connect,
    disconnect,
    loadScene,
    canMove,
    updateToken,
    createToken,
    deleteToken,
    createScene,
    updateScene,
    deleteScene,
    activateScene,
    applyFog,
    setFog,
    sendChat,
    roll,
    loadOlderMessages,
    ping,
    ruler,
    onPing,
    onRuler,
    flash,
  };
});
