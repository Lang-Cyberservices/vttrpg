import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import {
  canEditToken,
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

  // Ouvintes de efêmeros (o renderer do mapa se inscreve).
  const pingListeners = new Set<(p: PingEvent) => void>();
  const rulerListeners = new Set<(r: RulerEvent) => void>();

  const isGm = computed(() => me.value?.role === 'gm');
  const viewer = computed(() => me.value ?? { userId: 0, role: 'observer' as const });
  const readOnly = computed(() => campaign.value?.status === 'archived');
  const selectedToken = computed(
    () => tokens.value.find((t) => t.id === selectedTokenId.value) ?? null,
  );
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
  }

  // ---------- Ações ----------

  function canMove(token: TokenDto): boolean {
    return !readOnly.value && canEditToken(token, viewer.value, ['x', 'y']);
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

  async function roll(
    expression: string,
    visibility: MessageVisibility,
    label?: string,
    recipients: number[] = [],
  ): Promise<void> {
    addMessage(
      await request<ChatMessageDto>('roll', { expression, visibility, label, recipients }),
    );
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
