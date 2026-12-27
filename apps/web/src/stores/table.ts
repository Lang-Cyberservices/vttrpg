import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { i18n } from '../i18n/index.js';
import {
  canEditToken,
  isVisionSource,
  toSightToken,
  type CreateLightInput,
  type FloorDto,
  type LightDto,
  type WallDto,
  type WallFields,
  type WallPreset,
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
  type AddEffectInput,
  type ApplyDamageResultDto,
  type CombatDto,
  type CreateItemInput,
  type ItemDto,
  type SpotlightDto,
  type SpotlightInput,
} from '@vttrpg/shared';
import { firstBlockingHit } from '@vttrpg/vision';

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
  const walls = ref<WallDto[]>([]);
  const lights = ref<LightDto[]>([]);
  /** Andar que está na tela (RN-074). */
  const floorId = ref<number | null>(null);
  /** O jogador escolheu o andar à mão; não seguir mais o próprio token. */
  let floorPinned = false;
  /** Mestre: token cuja visão está simulando ("ver como"). */
  const viewAsTokenId = ref<number | null>(null);
  const selectedWallId = ref<number | null>(null);
  const selectedLightId = ref<number | null>(null);
  /** Tipo de parede que a ferramenta de parede desenha. */
  const wallPreset = ref<WallPreset>('wall');
  const messages = ref<ChatMessageDto[]>([]);
  const selectedTokenId = ref<number | null>(null);
  const historyExhausted = ref(false);
  const system = ref<SystemStateDto | null>(null);
  const actors = ref<ActorDto[]>([]);
  /** Fichas abertas na tela (janelas flutuantes). */
  const openSheets = ref<SheetTarget[]>([]);
  /** Visibilidade das rolagens (chat e ações da ficha). */
  const rollVisibility = ref<MessageVisibility>('public');
  /** Combate da cena na tela (RN-060). */
  const combat = ref<CombatDto | null>(null);

  // Ouvintes de efêmeros (o renderer do mapa se inscreve).
  const pingListeners = new Set<(p: PingEvent) => void>();
  const rulerListeners = new Set<(r: RulerEvent) => void>();
  const explorationListeners = new Set<(sceneId: number) => void>();
  /** Rolagens recebidas ao vivo (não o histórico), para a animação dos dados. */
  const rollListeners = new Set<(message: ChatMessageDto) => void>();

  const isGm = computed(() => me.value?.role === 'gm');
  const viewer = computed(() => me.value ?? { userId: 0, role: 'observer' as const });
  const readOnly = computed(() => campaign.value?.status === 'archived');
  const selectedToken = computed(
    () => tokens.value.find((t) => t.id === selectedTokenId.value) ?? null,
  );
  const actorsById = computed(() => new Map(actors.value.map((a) => [a.id, a])));
  const floor = computed<FloorDto | null>(
    () => scene.value?.floors.find((f) => f.id === floorId.value) ?? scene.value?.floors[0] ?? null,
  );
  const floorTokens = computed(() => tokens.value.filter((t) => t.floorId === floor.value?.id));
  const floorWalls = computed(() => walls.value.filter((w) => w.floorId === floor.value?.id));
  const floorLights = computed(() => lights.value.filter((l) => l.floorId === floor.value?.id));
  const selectedWall = computed(
    () => walls.value.find((w) => w.id === selectedWallId.value) ?? null,
  );
  const selectedLight = computed(
    () => lights.value.find((l) => l.id === selectedLightId.value) ?? null,
  );
  /** Tokens que eu controlo (sempre os vejo). */
  const myTokens = computed(() =>
    tokens.value.filter(
      (t) =>
        !isGm.value &&
        t.layer !== 'gm' &&
        (t.controlledBy.includes(viewer.value.userId) || actorLevelOf(t.actorId) === 'owner'),
    ),
  );
  /**
   * Fontes de visão desenhadas: as minhas (observador: as do grupo); o mestre
   * vê tudo, ou a visão de um token se estiver em "ver como".
   */
  const visionSourceTokens = computed(() => {
    if (isGm.value) {
      const t = tokens.value.find((x) => x.id === viewAsTokenId.value);
      return t ? [t] : null;
    }
    if (me.value?.role === 'observer') {
      return tokens.value.filter((t) => t.party && t.vision.enabled && t.layer !== 'gm');
    }
    return tokens.value.filter((t) => isVisionSource(t, viewer.value, actorLevelOf(t.actorId)));
  });
  /** Cena atual é a mesa (modo teatro): sem grade, régua, névoa nem paredes. */
  const isTheater = computed(() => scene.value?.kind === 'theater');
  /** A mesa da campanha, para o mestre voltar a ela depois de um mapa. */
  const tableScene = computed(() => scenes.value.find((x) => x.kind === 'theater') ?? null);
  /** Imagem ampliada só para mim (duplo clique num handout). */
  const localSpotlight = ref<SpotlightDto | null>(null);
  /** O destaque que o mestre mostrou a todos foi fechado por mim (até ele mostrar outro). */
  const dismissedSpotlight = ref<string | null>(null);
  const spotlight = computed<SpotlightDto | null>(() => {
    if (localSpotlight.value) return localSpotlight.value;
    const shared = scene.value?.spotlight ?? null;
    return shared && spotlightKey(shared) !== dismissedSpotlight.value ? shared : null;
  });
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
    followMyFloor();
  }

  function upsertById<T extends { id: number; version: number }>(list: T[], items: T[]): T[] {
    const next = [...list];
    for (const item of items) {
      const i = next.findIndex((x) => x.id === item.id);
      if (i === -1) next.push(item);
      else if (next[i]!.version <= item.version) next[i] = item;
    }
    return next;
  }

  /**
   * Jogador segue o andar do token selecionado, ou do primeiro que controla,
   * a menos que tenha escolhido um andar à mão.
   */
  function followMyFloor(): void {
    const sc = scene.value;
    if (!sc || isGm.value) return;
    const mine = myTokens.value;
    const selected = mine.find((t) => t.id === selectedTokenId.value);
    const target = selected ?? (floorPinned ? undefined : mine[0]);
    if (target && (selected || !mine.some((t) => t.floorId === floorId.value))) {
      floorId.value = target.floorId;
    }
    if (!sc.floors.some((f) => f.id === floorId.value)) floorId.value = sc.floors[0]?.id ?? null;
  }

  function setFloor(id: number): void {
    floorId.value = id;
    floorPinned = !isGm.value;
    selectedWallId.value = null;
    selectedLightId.value = null;
  }

  /** Lista autoritativa do que vejo: descarta o resto e busca o que falta. */
  async function applyVisible(sceneId: number, ids: number[]): Promise<void> {
    if (scene.value?.id !== sceneId) return;
    const keep = new Set(ids);
    tokens.value = tokens.value.filter((t) => keep.has(t.id));
    if (selectedTokenId.value !== null && !keep.has(selectedTokenId.value)) {
      selectedTokenId.value = null;
    }
    const have = new Set(tokens.value.map((t) => t.id));
    const missing = ids.filter((id) => !have.has(id));
    if (missing.length === 0) return;
    const fetched = await request<TokenDto[]>('token:fetch', { sceneId, ids: missing });
    fetched.forEach(upsertToken);
  }

  function removeToken(tokenId: number): void {
    tokens.value = tokens.value.filter((t) => t.id !== tokenId);
    if (selectedTokenId.value === tokenId) selectedTokenId.value = null;
  }

  function addMessage(message: ChatMessageDto): void {
    if (messages.value.some((m) => m.id === message.id)) return;
    messages.value.push(message);
    if (messages.value.length > 500) messages.value.splice(0, messages.value.length - 500);
    // Só mensagens ao vivo passam por aqui (o histórico entra direto em
    // `messages`); a deduplicação acima garante uma animação por rolagem,
    // mesmo quando o autor recebe pelo socket e pelo ack.
    if (message.kind === 'roll' && message.roll) rollListeners.forEach((fn) => fn(message));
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
      combat.value = null;
      return;
    }
    const state = await request<SceneStateDto>('scene:get', { sceneId });
    const sameScene = scene.value?.id === state.scene.id;
    scene.value = state.scene;
    tokens.value = state.tokens;
    combat.value = state.combat;
    walls.value = state.walls;
    lights.value = state.lights;
    selectedWallId.value = null;
    selectedLightId.value = null;
    if (!sameScene) {
      floorPinned = false;
      viewAsTokenId.value = null;
      floorId.value = state.scene.floors[0]?.id ?? null;
    }
    followMyFloor();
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
      if (p.scene.id !== scene.value?.id) return;
      scene.value = p.scene;
      // Fechado para todos: o próximo destaque, mesmo igual, aparece de novo.
      if (!p.scene.spotlight) dismissedSpotlight.value = null;
      // Um andar apagado leva junto o que estava nele.
      const floors = new Set(p.scene.floors.map((f) => f.id));
      tokens.value = tokens.value.filter((t) => floors.has(t.floorId));
      walls.value = walls.value.filter((w) => floors.has(w.floorId));
      lights.value = lights.value.filter((l) => floors.has(l.floorId));
      followMyFloor();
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
    s.on('tokens:visible', (p) => {
      void applyVisible(p.sceneId, p.ids).catch(() => undefined);
    });
    s.on('wall:upserted', (p) => {
      if (p.sceneId === scene.value?.id) walls.value = upsertById(walls.value, p.walls);
    });
    s.on('wall:deleted', (p) => {
      if (p.sceneId !== scene.value?.id) return;
      const gone = new Set(p.ids);
      walls.value = walls.value.filter((w) => !gone.has(w.id));
      if (selectedWallId.value !== null && gone.has(selectedWallId.value)) {
        selectedWallId.value = null;
      }
    });
    s.on('light:upserted', (p) => {
      if (p.sceneId === scene.value?.id) lights.value = upsertById(lights.value, p.lights);
    });
    s.on('light:deleted', (p) => {
      if (p.sceneId !== scene.value?.id) return;
      const gone = new Set(p.ids);
      lights.value = lights.value.filter((l) => !gone.has(l.id));
      if (selectedLightId.value !== null && gone.has(selectedLightId.value)) {
        selectedLightId.value = null;
      }
    });
    s.on('exploration:reset', (p) => explorationListeners.forEach((fn) => fn(p.sceneId)));
    s.on('chat:message', (p) => addMessage(p.message));
    s.on('actor:upserted', (p) => upsertActor(p.actor));
    s.on('combat:updated', (p) => {
      if (p.sceneId !== scene.value?.id) return;
      if (!p.combat || !combat.value || combat.value.version <= p.combat.version) {
        combat.value = p.combat;
      }
    });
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
    walls.value = [];
    lights.value = [];
    floorId.value = null;
    viewAsTokenId.value = null;
    messages.value = [];
    scenes.value = [];
    members.value = [];
    actors.value = [];
    system.value = null;
    openSheets.value = [];
    combat.value = null;
    localSpotlight.value = null;
    dismissedSpotlight.value = null;
  }

  // ---------- Modo teatro ----------

  /** Com que personagem eu (ou, sendo mestre, outro jogador) sento à mesa. */
  async function setSeat(actorId: number | null, userId?: number): Promise<void> {
    await request('member:seat', { actorId, userId });
  }

  /**
   * Mestre: solta uma imagem na mesa como handout, centrada em `at`, com a
   * proporção da imagem (2,4 unidades no lado maior).
   */
  async function createHandout(
    asset: { id: number; width: number | null; height: number | null },
    name: string,
    at: Point,
  ): Promise<TokenDto | null> {
    if (!scene.value) return null;
    const grid = scene.value.gridSize;
    const ratio = asset.width && asset.height ? asset.width / asset.height : 4 / 3;
    const side = 2.4;
    const fit = (v: number) => Math.min(30, Math.max(0.25, Math.round(v * 100) / 100));
    const width = fit(ratio >= 1 ? side : side * ratio);
    const height = fit(ratio >= 1 ? side / ratio : side);
    return createToken({
      kind: 'handout',
      name,
      imageAssetId: asset.id,
      width,
      height,
      displayBars: 'gm',
      x: Math.round(at.x - (width * grid) / 2),
      y: Math.round(at.y - (height * grid) / 2),
    });
  }

  /** Mestre: leva todos de volta à mesa. */
  async function returnToTable(): Promise<void> {
    const target = tableScene.value;
    if (!target) return;
    await activateScene(target.id);
    if (scene.value?.id !== target.id) await loadScene(target.id);
  }

  /** Mestre: mostra uma imagem em destaque para todos na cena (null fecha para todos). */
  async function showToAll(input: SpotlightInput | null): Promise<void> {
    await updateScene({ spotlight: input });
  }

  /** Amplia uma imagem só para mim. */
  function enlarge(image: SpotlightDto): void {
    localSpotlight.value = image;
  }

  /** Fecha o destaque na minha tela; o do mestre continua para os outros. */
  function closeSpotlight(): void {
    if (localSpotlight.value) localSpotlight.value = null;
    else if (scene.value?.spotlight) dismissedSpotlight.value = spotlightKey(scene.value.spotlight);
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
    const prevActor = actor && { ...actor, values: { ...actor.values }, base: { ...actor.base } };
    const prevToken = token && { ...token };
    const optimistic = Object.fromEntries(
      Object.entries(changes).filter((e): e is [string, SheetValue] => e[1] !== null),
    );
    if (actor) {
      // Campo modificado por item/efeito: a edição mexe no base, o valor final vem do servidor.
      for (const [path, v] of Object.entries(optimistic)) {
        if (typeof v === 'number' && Object.hasOwn(actor.base, path)) actor.base[path] = v;
        else actor.values[path] = v;
      }
    }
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
    const free = scene.value.gridType === 'none';
    const place = (v: number) =>
      Math.max(0, free ? Math.round(v - grid / 2) : Math.round((v - grid / 2) / grid) * grid);
    // Na mesa o token é um cartão em pé (retrato).
    const card = scene.value.kind === 'theater' ? { width: 1.2, height: 1.6 } : {};
    return createToken({ actorId, x: place(at.x), y: place(at.y), ...card });
  }

  /** Atualização otimista: aplica já, corrige se o servidor recusar (RNF-005). */
  /** RN-076: por que este movimento não pode ser feito (o servidor confere de novo). */
  function moveProblem(token: TokenDto, x: number, y: number): string | null {
    if (isGm.value || !scene.value) return null;
    if (scene.value.movement === 'locked') return i18n.global.t('game.vision.movementLocked');
    const a = toSightToken(scene.value, token);
    const half = { x: a.width / 2, y: a.height / 2 };
    const hit = firstBlockingHit(
      { x: a.x + half.x, y: a.y + half.y },
      { x: x + half.x, y: y + half.y },
      walls.value.filter((w) => w.floorId === token.floorId),
    );
    return hit ? i18n.global.t('game.vision.blocked') : null;
  }

  async function updateToken(id: number, patch: UpdateTokenInput['patch']): Promise<void> {
    const i = tokens.value.findIndex((t) => t.id === id);
    const before = tokens.value[i];
    if (!before) return;
    if (patch.x !== undefined || patch.y !== undefined) {
      const problem = moveProblem(before, patch.x ?? before.x, patch.y ?? before.y);
      if (problem) {
        // Força o renderer a devolver o token para o lugar.
        tokens.value[i] = { ...before };
        flash(problem);
        return;
      }
    }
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
        const current =
          err instanceof SocketError ? (err.current as TokenDto | undefined) : undefined;
        if (j !== -1) tokens.value[j] = current ?? { ...before };
        flash(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function createToken(input: Omit<CreateTokenInput, 'sceneId'>): Promise<TokenDto | null> {
    if (!scene.value) return null;
    const token = await request<TokenDto>('token:create', {
      floorId: floor.value?.id,
      ...input,
      sceneId: scene.value.id,
    });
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
      scenes.value.push({
        id: created.id,
        name: created.name,
        sort: created.sort,
        kind: created.kind,
      });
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

  // ---------- Andares, paredes, portas e luzes (M4) ----------

  async function createFloor(name: string, mapAssetId: number | null = null): Promise<FloorDto> {
    const created = await request<FloorDto>('floor:create', {
      sceneId: scene.value!.id,
      name,
      mapAssetId,
    });
    setFloor(created.id);
    return created;
  }

  async function updateFloor(
    id: number,
    patch: Partial<Pick<FloorDto, 'name' | 'mapAssetId' | 'sort'>>,
  ): Promise<void> {
    const f = scene.value?.floors.find((x) => x.id === id);
    if (!f) return;
    try {
      await request<FloorDto>('floor:update', { id, version: f.version, patch });
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict') flash('conflict');
      else throw err;
    }
  }

  async function deleteFloor(id: number): Promise<void> {
    await request('floor:delete', { floorId: id });
  }

  async function createWalls(
    segments: Pick<WallFields, 'x1' | 'y1' | 'x2' | 'y2'>[],
    kind: Pick<WallFields, 'sight' | 'move' | 'door'>,
  ): Promise<void> {
    if (!scene.value || !floor.value || segments.length === 0) return;
    for (let i = 0; i < segments.length; i += 200) {
      const created = await request<WallDto[]>('wall:create', {
        sceneId: scene.value.id,
        floorId: floor.value.id,
        walls: segments.slice(i, i + 200).map((s) => ({ ...s, ...kind })),
      });
      walls.value = upsertById(walls.value, created);
    }
  }

  async function updateWall(id: number, patch: Partial<WallFields>): Promise<void> {
    const w = walls.value.find((x) => x.id === id);
    if (!w) return;
    try {
      const res = await request<WallDto>('wall:update', { id, version: w.version, patch });
      walls.value = upsertById(walls.value, [res]);
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict' && err.current) {
        walls.value = upsertById(walls.value, [err.current as WallDto]);
        flash('conflict');
      } else throw err;
    }
  }

  async function deleteWalls(ids: number[]): Promise<void> {
    if (!scene.value || ids.length === 0) return;
    await request('wall:delete', { sceneId: scene.value.id, ids });
  }

  async function clearFloorWalls(): Promise<void> {
    if (!scene.value || !floor.value) return;
    await request('wall:delete', { sceneId: scene.value.id, floorId: floor.value.id });
  }

  /** Clique numa porta: abre ou fecha (o mestre também destranca). */
  async function toggleDoor(wall: WallDto): Promise<void> {
    if (readOnly.value) return;
    const state = wall.doorState === 'open' ? 'closed' : 'open';
    try {
      const res = await request<WallDto>('door:toggle', { wallId: wall.id, state });
      walls.value = upsertById(walls.value, [res]);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err));
    }
  }

  async function createLight(input: Omit<CreateLightInput, 'sceneId' | 'floorId'>): Promise<void> {
    if (!scene.value || !floor.value) return;
    const light = await request<LightDto>('light:create', {
      ...input,
      sceneId: scene.value.id,
      floorId: floor.value.id,
    });
    lights.value = upsertById(lights.value, [light]);
    selectedLightId.value = light.id;
  }

  async function updateLight(id: number, patch: Partial<Omit<LightDto, 'id'>>): Promise<void> {
    const l = lights.value.find((x) => x.id === id);
    if (!l) return;
    lights.value = upsertById(lights.value, [{ ...l, ...patch }]);
    try {
      const res = await request<LightDto>('light:update', { id, version: l.version, patch });
      lights.value = upsertById(lights.value, [res]);
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict' && err.current) {
        lights.value = upsertById(lights.value, [err.current as LightDto]);
        flash('conflict');
      } else {
        lights.value = upsertById(lights.value, [l]);
        throw err;
      }
    }
  }

  async function deleteLight(id: number): Promise<void> {
    await request('light:delete', { lightId: id });
    lights.value = lights.value.filter((l) => l.id !== id);
    if (selectedLightId.value === id) selectedLightId.value = null;
  }

  async function resetExploration(): Promise<void> {
    if (scene.value) await request('exploration:reset', { sceneId: scene.value.id });
  }

  function onExplorationReset(fn: (sceneId: number) => void): () => void {
    explorationListeners.add(fn);
    return () => explorationListeners.delete(fn);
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

  // ---------- Inventário, efeitos, combate e dano (M5) ----------

  function locale() {
    return i18n.global.locale.value;
  }
  function visibilityForActions() {
    const v = rollVisibility.value;
    return v === 'whisper' ? 'gm' : v;
  }

  async function createItem(input: CreateItemInput): Promise<void> {
    await request('item:create', input);
  }

  async function updateItem(item: ItemDto, patch: Record<string, unknown>): Promise<void> {
    try {
      await request('item:update', { id: item.id, version: item.version, patch });
    } catch (err) {
      if (err instanceof SocketError && err.code === 'conflict') flash('conflict');
      else throw err;
    }
  }

  async function deleteItem(id: number): Promise<void> {
    await request('item:delete', { id });
  }

  async function moveItem(item: ItemDto, slot: string | null): Promise<void> {
    await request('item:move', { id: item.id, version: item.version, slot });
  }

  async function useItem(item: ItemDto, actionId: string, tokenId?: number) {
    return request<RunActionResultDto>('item:use', {
      id: item.id,
      actionId,
      ...(tokenId ? { tokenId } : {}),
      visibility: visibilityForActions(),
      locale: locale(),
    });
  }

  async function addEffect(input: AddEffectInput): Promise<void> {
    await request('effect:add', input);
  }

  async function removeEffect(id: number): Promise<void> {
    await request('effect:remove', { id });
  }

  /** Aplica dano ou cura (RN-066) aos tokens dados. */
  async function applyDamage(
    tokenIds: number[],
    amount: number,
    kind: 'damage' | 'healing',
    half = false,
  ): Promise<ApplyDamageResultDto> {
    return request<ApplyDamageResultDto>('damage:apply', {
      tokenIds,
      amount,
      kind,
      half,
      locale: locale(),
    });
  }

  /** Posso aplicar dano/cura neste token? Mestre sempre; jogador se for dono. */
  function canDamage(token: TokenDto, kind: 'damage' | 'healing'): boolean {
    if (!token.actorId || readOnly.value) return false;
    if (!isGm.value && actorLevelOf(token.actorId) !== 'owner') return false;
    const type = tokenActorType(token);
    // O mestre pode não ter o ator na lista (nunca acontece); o servidor confere.
    if (!type) return isGm.value;
    return !!(kind === 'damage' ? type.damage : type.healing);
  }

  function setCombat(c: CombatDto | null) {
    if (!c || !combat.value || combat.value.version <= c.version || combat.value.id !== c.id) {
      combat.value = c;
    }
  }

  async function addToCombat(tokenIds: number[]): Promise<void> {
    if (!scene.value || tokenIds.length === 0) return;
    setCombat(await request<CombatDto>('combat:add', { sceneId: scene.value.id, tokenIds }));
  }

  async function combatAction(event: string, payload: Record<string, unknown> = {}) {
    const c = combat.value;
    if (!c) return;
    const res = await request<CombatDto | null>(event, { combatId: c.id, ...payload });
    setCombat(res);
  }

  async function combatTurn(direction: 'next' | 'prev'): Promise<void> {
    const c = combat.value;
    if (!c) return;
    try {
      await combatAction('combat:turn', {
        direction,
        expectedRound: c.round,
        expectedActiveId: c.activeCombatantId,
      });
    } catch (err) {
      // Alguém mudou o turno antes: o estado novo já chegou pelo evento.
      if (err instanceof SocketError && err.code === 'conflict') return;
      throw err;
    }
  }

  async function rollInitiative(
    which: 'ids' | 'npcs' | 'all' | 'mine',
    combatantIds: number[] = [],
    reroll = false,
  ): Promise<void> {
    await combatAction('combat:rollInitiative', { which, combatantIds, reroll, locale: locale() });
  }

  async function updateCombatant(
    combatantId: number,
    patch: { initiative?: number | null; hidden?: boolean; defeated?: boolean },
  ): Promise<void> {
    setCombat(await request<CombatDto>('combatant:update', { combatantId, patch }));
  }

  async function removeCombatant(combatantId: number): Promise<void> {
    setCombat(await request<CombatDto>('combatant:remove', { combatantId }));
  }

  async function endCombat(): Promise<void> {
    await combatAction('combat:end');
    combat.value = null;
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
  function onRoll(fn: (message: ChatMessageDto) => void): () => void {
    rollListeners.add(fn);
    return () => rollListeners.delete(fn);
  }

  return {
    socket,
    request,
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
    onRoll,
    flash,
    walls,
    lights,
    isTheater,
    tableScene,
    spotlight,
    setSeat,
    createHandout,
    returnToTable,
    showToAll,
    enlarge,
    closeSpotlight,
    floorId,
    floor,
    floorTokens,
    floorWalls,
    floorLights,
    myTokens,
    visionSourceTokens,
    viewAsTokenId,
    selectedWallId,
    selectedLightId,
    wallPreset,
    selectedWall,
    selectedLight,
    setFloor,
    createFloor,
    updateFloor,
    deleteFloor,
    createWalls,
    updateWall,
    deleteWalls,
    clearFloorWalls,
    toggleDoor,
    createLight,
    updateLight,
    deleteLight,
    resetExploration,
    onExplorationReset,
    combat,
    createItem,
    updateItem,
    deleteItem,
    moveItem,
    useItem,
    addEffect,
    removeEffect,
    applyDamage,
    canDamage,
    addToCombat,
    combatAction,
    combatTurn,
    rollInitiative,
    updateCombatant,
    removeCombatant,
    endCombat,
  };
});

const spotlightKey = (s: SpotlightDto) => `${s.imageAssetId}|${s.title}`;
