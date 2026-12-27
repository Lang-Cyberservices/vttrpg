import {
  Application,
  Assets,
  Container,
  Graphics,
  RenderTexture,
  Sprite,
  Text,
  type Texture,
} from 'pixi.js';
import {
  barValue,
  type FloorDto,
  type FogOp,
  type FogState,
  type LightDto,
  type SceneDto,
  type SheetValues,
  type TokenDto,
  type WallDto,
} from '@vttrpg/shared';
import { cellOf, draftFromDrag, type AlignDraft } from './grid-align.js';
import { backdropUrl } from './theater.js';
import { VisionRenderer, type VisionState } from './VisionRenderer.js';
import { wallMid, WallsRenderer } from './WallsRenderer.js';

export type Tool =
  'select' | 'ruler' | 'ping' | 'fogReveal' | 'fogHide' | 'wall' | 'light' | 'gridAlign';
type Point = { x: number; y: number };
export type Segment = { x1: number; y1: number; x2: number; y2: number };

export interface RendererCallbacks {
  canMove(token: TokenDto): boolean;
  onSelect(tokenId: number | null): void;
  onTokenMove(token: TokenDto, x: number, y: number): void;
  /** Duplo clique num token (abrir a ficha). */
  onTokenOpen(token: TokenDto): void;
  /** Valores de ficha visíveis para as barras do token (null = sem barras). */
  barsFor(token: TokenDto): SheetValues | null;
  onPing(point: Point): void;
  onRuler(points: Point[] | null): void;
  onFogRect(op: FogOp): void;
  /** Clique num ícone de porta (abrir/fechar). */
  onDoorClick(wall: WallDto): void;
  /** Mestre terminou uma polilinha com a ferramenta de parede. */
  onWallsCreate(segments: Segment[]): void;
  onWallSelect(wallId: number | null): void;
  onLightCreate(point: Point): void;
  onLightSelect(lightId: number | null): void;
  onLightMove(lightId: number, x: number, y: number): void;
  /** Mestre mediu um retângulo de células com a ferramenta de alinhar a grade. */
  onAlignRect(from: Point, to: Point): void;
}

interface TokenView {
  dto: TokenDto;
  key: string;
  view: Container;
  /** Nome e barras, que podem aparecer só ao passar o mouse (RN-075). */
  label: Container | null;
  bars: Container | null;
  /** Ícones das condições (RN-075). */
  effects: Container | null;
}

type Gesture =
  | { kind: 'pan'; start: Point; origin: Point }
  | { kind: 'drag'; view: TokenView; grab: Point; start: Point }
  | { kind: 'ruler'; from: Point; to: Point }
  | { kind: 'fog'; from: Point; to: Point; t: FogOp['t'] }
  | { kind: 'light'; light: LightDto; grab: Point; moved: boolean }
  | { kind: 'align'; from: Point; to: Point };

const FOG_COLOR = 0x0b0a10;
const MAX_FOG_TEXTURE = 2048;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const ALIGN_COLOR = '#22d3ee';

/** Cor "#rrggbb" ou "hsl(...)" para número/strings aceitas pelo Pixi. */
const color = (c: string) => c;

/**
 * Desenha a cena com PixiJS. Não conhece rede nem store: recebe estado
 * (cena, tokens) e devolve intenções por callbacks.
 */
export class MapRenderer {
  private readonly world = new Container();
  private readonly background = new Graphics();
  private mapSprite: Sprite | null = null;
  private readonly grid = new Graphics();
  private readonly layers = {
    map: new Container(),
    tokens: new Container(),
    gm: new Container(),
  };
  private readonly fogSprite = new Sprite();
  private fogTexture: RenderTexture | null = null;
  private fogScale = 1;
  private readonly overlay = new Container();
  private readonly gestureGfx = new Graphics();
  private readonly gestureLabel = new Text({ text: '', style: { fill: '#ffffff', fontSize: 16 } });
  private readonly remoteRulers = new Map<number, { gfx: Graphics; label: Text }>();
  private readonly selection = new Graphics();
  /** Grade candidata da ferramenta de alinhar a grade. */
  private readonly alignGfx = new Graphics();
  private alignDraft: AlignDraft | null = null;
  private readonly vision: VisionRenderer;
  private readonly wallsView = new WallsRenderer();

  private scene: SceneDto | null = null;
  private floor: FloorDto | null = null;
  private isGm = false;
  private walls: readonly WallDto[] = [];
  private lights: LightDto[] = [];
  private selectedWallId: number | null = null;
  private selectedLightId: number | null = null;
  /** Pontos da polilinha em construção com a ferramenta de parede. */
  private wallChain: Point[] = [];
  private hoverId: number | null = null;
  private dimmed = new Set<number>();
  private tokens = new Map<number, TokenView>();
  private selectedId: number | null = null;
  /** Token do combatente da vez (anel em volta). */
  private activeTokenId: number | null = null;
  private tool: Tool = 'select';
  private gesture: Gesture | null = null;
  private mapLoad = 0;
  /** Imagem de fundo carregada (mapa do andar ou fundo de mesa). */
  private mapUrl: string | null = null;
  private lastRulerSent = 0;
  private destroyed = false;

  private constructor(
    private readonly app: Application,
    private readonly host: HTMLElement,
    private readonly cb: RendererCallbacks,
  ) {
    this.vision = new VisionRenderer(app.renderer);
    app.stage.addChild(this.world);
    this.world.addChild(
      this.background,
      this.grid,
      this.layers.map,
      // Escuridão abaixo dos tokens: o servidor já só manda os que se veem.
      this.vision.container,
      this.layers.tokens,
      this.layers.gm,
      this.fogSprite,
      this.wallsView.lines,
      this.wallsView.icons,
      this.selection,
      this.overlay,
    );
    this.overlay.addChild(this.alignGfx, this.gestureGfx, this.gestureLabel);
    app.ticker.add(() => this.vision.update());
    this.bindInput();
  }

  static async create(host: HTMLElement, cb: RendererCallbacks): Promise<MapRenderer> {
    const app = new Application();
    await app.init({
      resizeTo: host,
      background: '#0e0d12',
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    host.appendChild(app.canvas);
    app.canvas.style.display = 'block';
    app.canvas.style.touchAction = 'none';
    return new MapRenderer(app, host, cb);
  }

  destroy(): void {
    this.vision.destroy();
    this.destroyed = true;
    this.fogTexture?.destroy(true);
    this.app.destroy(true, { children: true });
  }

  // ---------- Estado vindo de fora ----------

  setScene(scene: SceneDto | null, isGm: boolean, floor: FloorDto | null): void {
    const prev = this.scene;
    const prevFloor = this.floor;
    this.scene = scene;
    this.floor = floor;
    this.isGm = isGm;
    if (!scene) {
      this.world.visible = false;
      return;
    }
    this.world.visible = true;

    this.background
      .clear()
      .rect(0, 0, scene.width, scene.height)
      .fill(color(scene.backgroundColor));
    this.drawGrid(scene);

    const mapUrl = backdropUrl(scene, floor);
    if (!prev || mapUrl !== this.mapUrl) void this.loadMap(mapUrl);
    else this.layoutMap();
    if (prevFloor?.id !== floor?.id) this.wallChain = [];
    this.renderFog(scene.fog);
    if (
      !prev ||
      prev.id !== scene.id ||
      prev.width !== scene.width ||
      prev.height !== scene.height
    ) {
      this.centerView();
    }
    // Tamanho dos tokens depende da grade; na mesa eles viram cartões.
    if (prev && (prev.gridSize !== scene.gridSize || prev.kind !== scene.kind)) {
      for (const tv of this.tokens.values()) this.rebuildToken(tv);
    }
    this.drawSelection();
    this.drawAlign();
  }

  setTokens(list: TokenDto[]): void {
    const seen = new Set<number>();
    for (const dto of list) {
      seen.add(dto.id);
      const existing = this.tokens.get(dto.id);
      if (!existing) {
        const tv: TokenView = {
          dto,
          key: '',
          view: new Container(),
          label: null,
          bars: null,
          effects: null,
        };
        this.tokens.set(dto.id, tv);
        this.rebuildToken(tv);
        continue;
      }
      const dragging = this.gesture?.kind === 'drag' && this.gesture.view === existing;
      const prevKey = existing.key;
      existing.dto = dto;
      if (this.tokenKey(dto) !== prevKey) this.rebuildToken(existing);
      else if (!dragging) existing.view.position.set(dto.x, dto.y);
    }
    for (const [id, tv] of this.tokens) {
      if (!seen.has(id)) {
        tv.view.destroy({ children: true });
        this.tokens.delete(id);
      }
    }
    this.drawSelection();
  }

  /** Marca o token de quem está na vez no combate (RN-061). */
  setActive(id: number | null): void {
    if (id === this.activeTokenId) return;
    const prev = this.activeTokenId;
    this.activeTokenId = id;
    for (const tid of [prev, id]) {
      const tv = tid !== null ? this.tokens.get(tid) : undefined;
      if (tv) this.rebuildToken(tv);
    }
  }

  setSelected(id: number | null): void {
    const prev = this.selectedId;
    this.selectedId = id;
    for (const tid of [prev, id]) {
      const tv = tid !== null ? this.tokens.get(tid) : undefined;
      if (tv) this.applyInfoVisibility(tv);
    }
    this.drawSelection();
  }

  setTool(tool: Tool): void {
    if (this.tool === 'wall' && tool !== 'wall') this.finishWall();
    this.tool = tool;
    this.app.canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    // A grade da cena some enquanto se mede a da imagem, para não confundir.
    this.grid.visible = tool !== 'gridAlign';
  }

  /** Grade candidata sobre o mapa (null some com ela). */
  setAlignPreview(draft: AlignDraft | null): void {
    this.alignDraft = draft;
    this.drawAlign();
  }

  /** Tamanho original da imagem do andar, se houver mapa carregado. */
  get mapNaturalSize(): { width: number; height: number } | null {
    const t = this.mapSprite?.texture;
    return t ? { width: t.width, height: t.height } : null;
  }

  /** Paredes e luzes do andar na tela, e o que está selecionado. */
  setGeometry(
    walls: readonly WallDto[],
    lights: readonly LightDto[],
    selectedWallId: number | null,
    selectedLightId: number | null,
  ): void {
    this.walls = walls;
    const dragging = this.gesture?.kind === 'light' ? this.gesture.light : null;
    this.lights = lights.map((l) => (dragging && l.id === dragging.id ? dragging : l));
    this.selectedWallId = selectedWallId;
    this.selectedLightId = selectedLightId;
    this.drawWalls();
  }

  /** Visão e luz (RN-073); null = sem visão dinâmica. */
  setVision(state: VisionState | null): void {
    this.vision.set(state);
    this.drawWalls();
  }

  resetExploration(prefix: string): void {
    this.vision.resetExploration(prefix);
  }

  /** Tokens desenhados apagados (o mestre em "ver como" vê o que o token não vê). */
  setDimmed(ids: ReadonlySet<number>): void {
    this.dimmed = new Set(ids);
    for (const tv of this.tokens.values()) this.applyAlpha(tv);
  }

  /** Termina a polilinha da ferramenta de parede e cria os segmentos. */
  finishWall(): boolean {
    const chain = this.wallChain;
    this.wallChain = [];
    this.wallsView.drawPreview([], null, this.world.scale.x);
    if (chain.length < 2) return false;
    const segments: Segment[] = [];
    for (let i = 1; i < chain.length; i++) {
      const a = chain[i - 1]!;
      const b = chain[i]!;
      segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
    this.cb.onWallsCreate(segments);
    return true;
  }

  get drawingWall(): boolean {
    return this.wallChain.length > 0;
  }

  /** Centro da tela em coordenadas da cena (onde criar tokens novos). */
  /** Ponto do mundo sob um ponto da janela (soltar algo arrastado no mapa). */
  clientToWorld(clientX: number, clientY: number): Point {
    const r = this.app.canvas.getBoundingClientRect();
    return this.toWorld({ x: clientX - r.left, y: clientY - r.top });
  }

  viewCenter(): Point {
    return this.toWorld({ x: this.host.clientWidth / 2, y: this.host.clientHeight / 2 });
  }

  centerView(): void {
    const scene = this.scene;
    if (!scene) return;
    const w = this.host.clientWidth || 800;
    const h = this.host.clientHeight || 600;
    // A mesa enche a tela (como sentar diante dela); o mapa cabe inteiro.
    const fit =
      scene.kind === 'theater'
        ? Math.max(w / scene.width, h / scene.height)
        : Math.min(w / scene.width, h / scene.height) * 0.95;
    const scale = clamp(fit, MIN_ZOOM, MAX_ZOOM);
    this.world.scale.set(scale);
    this.world.position.set((w - scene.width * scale) / 2, (h - scene.height * scale) / 2);
  }

  showPing(point: Point, pingColor: string): void {
    const g = new Graphics();
    g.position.set(point.x, point.y);
    this.overlay.addChild(g);
    const radius = (this.scene?.gridSize ?? 70) * 0.8;
    let elapsed = 0;
    const tick = (t: { deltaMS: number }) => {
      elapsed += t.deltaMS;
      const p = elapsed / 1600;
      if (p >= 1 || this.destroyed) {
        this.app.ticker.remove(tick);
        g.destroy();
        return;
      }
      g.clear();
      for (const k of [0, 0.33]) {
        const q = (p + k) % 1;
        g.circle(0, 0, radius * (0.2 + q)).stroke({
          width: 4 / this.world.scale.x,
          color: pingColor,
          alpha: 1 - q,
        });
      }
    };
    this.app.ticker.add(tick);
  }

  showRemoteRuler(userId: number, points: Point[] | null, rulerColor: string): void {
    let r = this.remoteRulers.get(userId);
    if (!points) {
      r?.gfx.destroy();
      r?.label.destroy();
      this.remoteRulers.delete(userId);
      return;
    }
    if (!r) {
      r = {
        gfx: new Graphics(),
        label: new Text({ text: '', style: { fill: '#ffffff', fontSize: 16 } }),
      };
      this.overlay.addChild(r.gfx, r.label);
      this.remoteRulers.set(userId, r);
    }
    this.drawRuler(r.gfx, r.label, points, rulerColor);
  }

  // ---------- Desenho ----------

  private drawGrid(scene: SceneDto): void {
    this.grid.clear();
    if (scene.gridType === 'none') return;
    const s = scene.gridSize;
    for (let x = 0; x <= scene.width; x += s) this.grid.moveTo(x, 0).lineTo(x, scene.height);
    for (let y = 0; y <= scene.height; y += s) this.grid.moveTo(0, y).lineTo(scene.width, y);
    this.grid.stroke({ width: 1, color: color(scene.gridColor), alpha: 0.35 });
  }

  /** A imagem vai do deslocamento até o fim da cena (alinhamento da grade). */
  private layoutMap(): void {
    const scene = this.scene;
    const sprite = this.mapSprite;
    if (!scene || !sprite) return;
    sprite.position.set(scene.mapOffsetX, scene.mapOffsetY);
    sprite.width = scene.width - scene.mapOffsetX;
    sprite.height = scene.height - scene.mapOffsetY;
  }

  private drawAlign(draft = this.alignDraft): void {
    const g = this.alignGfx.clear();
    const scene = this.scene;
    if (!draft || !scene) return;
    const { w, h } = cellOf(draft);
    if (w < 2 || h < 2) return;
    const k = 1 / this.world.scale.x;
    // Cobre a área da imagem, partindo da origem medida para os dois lados.
    const x0 = Math.min(0, scene.mapOffsetX);
    const y0 = Math.min(0, scene.mapOffsetY);
    const firstX = draft.x - Math.floor((draft.x - x0) / w) * w;
    const firstY = draft.y - Math.floor((draft.y - y0) / h) * h;
    for (let x = firstX; x <= scene.width; x += w) g.moveTo(x, y0).lineTo(x, scene.height);
    for (let y = firstY; y <= scene.height; y += h) g.moveTo(x0, y).lineTo(scene.width, y);
    g.stroke({ width: k, color: ALIGN_COLOR, alpha: 0.75 });
    g.rect(draft.x, draft.y, draft.width, draft.height)
      .fill({ color: ALIGN_COLOR, alpha: 0.08 })
      .stroke({ width: 2.5 * k, color: ALIGN_COLOR });
    g.circle(draft.x, draft.y, 5 * k).fill(ALIGN_COLOR);
  }

  private drawWalls(): void {
    if (!this.scene) return;
    this.wallsView.set(
      this.walls,
      this.lights,
      this.isGm,
      this.scene.gridSize,
      (w) => this.isGm || this.vision.inSight(wallMid(w)),
      { wallId: this.selectedWallId, lightId: this.selectedLightId },
      this.world.scale.x,
    );
  }

  private async loadMap(mapUrl: string | null): Promise<void> {
    const ticket = ++this.mapLoad;
    this.mapUrl = mapUrl;
    this.mapSprite?.destroy();
    this.mapSprite = null;
    if (!mapUrl) return;
    try {
      // Fundos de mesa são SVG; mapas enviados vêm sem extensão (força o parser de textura).
      const texture = await Assets.load<Texture>(
        mapUrl.endsWith('.svg') ? mapUrl : { src: mapUrl, parser: 'texture' },
      );
      if (ticket !== this.mapLoad || this.destroyed || !texture) return;
      this.mapSprite = new Sprite(texture);
      this.layoutMap();
      this.world.addChildAt(this.mapSprite, this.world.getChildIndex(this.background) + 1);
    } catch (err) {
      console.error('falha ao carregar o mapa', err);
    }
  }

  private renderFog(fog: FogState): void {
    const scene = this.scene!;
    this.fogSprite.visible = fog.enabled;
    if (!fog.enabled) return;
    const scale = Math.min(1, MAX_FOG_TEXTURE / Math.max(scene.width, scene.height));
    const tw = Math.ceil(scene.width * scale);
    const th = Math.ceil(scene.height * scale);
    if (!this.fogTexture || this.fogTexture.width !== tw || this.fogTexture.height !== th) {
      this.fogTexture?.destroy(true);
      this.fogTexture = RenderTexture.create({ width: tw, height: th });
      this.fogSprite.texture = this.fogTexture;
    }
    this.fogScale = scale;

    // A raiz do render ignora o próprio blendMode: as formas ficam num filho.
    const root = new Container();
    const inner = new Container();
    inner.scale.set(scale);
    root.addChild(inner);
    inner.addChild(new Graphics().rect(0, 0, scene.width, scene.height).fill(FOG_COLOR));
    for (const op of fog.ops) {
      const g = new Graphics().rect(op.x, op.y, op.w, op.h).fill(FOG_COLOR);
      if (op.t === 'reveal') g.blendMode = 'erase';
      inner.addChild(g);
    }
    this.app.renderer.render({ container: root, target: this.fogTexture, clear: true });
    root.destroy({ children: true });

    this.fogSprite.scale.set(1 / this.fogScale);
    // O mestre enxerga através da névoa; jogadores não.
    this.fogSprite.alpha = this.isGm ? 0.5 : 1;
  }

  private rebuildToken(tv: TokenView): void {
    const grid = this.scene?.gridSize ?? 70;
    const { dto } = tv;
    const w = dto.width * grid;
    const h = dto.height * grid;
    tv.view.removeChildren().forEach((c) => c.destroy({ children: true }));
    tv.key = this.tokenKey(dto);

    if (dto.kind === 'handout') this.drawHandout(tv, w, h);
    else if (this.scene?.kind === 'theater') this.drawCard(tv, w, h, grid);
    else this.drawPiece(tv, w, h, grid);

    this.applyAlpha(tv);
    this.applyInfoVisibility(tv);
    tv.view.position.set(dto.x, dto.y);
    const parent = this.layers[dto.layer];
    if (tv.view.parent !== parent) parent.addChild(tv.view);
  }

  /** Carrega a imagem do token e chama `use` se ele ainda for o mesmo. */
  private withImage(tv: TokenView, url: string, use: (texture: Texture) => void): void {
    const key = tv.key;
    void Assets.load<Texture>({ src: url, parser: 'texture' }).then((texture) => {
      if (!texture || this.destroyed || tv.key !== key || tv.view.destroyed) return;
      use(texture);
    });
  }

  /** Sprite que cobre w×h sem distorcer (corta o excesso), recortado em cantos arredondados. */
  private coverSprite(texture: Texture, w: number, h: number, radius: number): Container {
    const box = new Container();
    const sprite = new Sprite(texture);
    const k = Math.max(w / texture.width, h / texture.height);
    sprite.scale.set(k);
    sprite.position.set((w - texture.width * k) / 2, (h - texture.height * k) / 2);
    const mask = new Graphics().roundRect(0, 0, w, h, radius).fill('#ffffff');
    box.addChild(sprite, mask);
    box.mask = mask;
    return box;
  }

  /**
   * Handout: uma imagem solta na mesa, com borda de papel e sombra. A imagem
   * cabe inteira no retângulo do token.
   */
  private drawHandout(tv: TokenView, w: number, h: number): void {
    const { dto } = tv;
    const pad = Math.max(4, Math.min(w, h) * 0.04);
    const shadow = new Graphics().rect(6, 8, w, h).fill({ color: '#000000', alpha: 0.35 });
    const paper = new Graphics().rect(0, 0, w, h).fill('#f3ead7').stroke({
      width: 1,
      color: '#000000',
      alpha: 0.25,
    });
    tv.view.addChild(shadow, paper);
    if (dto.imageUrl) {
      this.withImage(tv, dto.imageUrl, (texture) => {
        const iw = w - pad * 2;
        const ih = h - pad * 2;
        const k = Math.min(iw / texture.width, ih / texture.height);
        const sprite = new Sprite(texture);
        sprite.scale.set(k);
        sprite.position.set(
          pad + (iw - texture.width * k) / 2,
          pad + (ih - texture.height * k) / 2,
        );
        tv.view.addChildAt(sprite, 2);
      });
    }
    tv.bars = null;
    tv.effects = null;
    tv.label = null;
    if (dto.name) {
      const label = new Text({
        text: dto.name,
        style: {
          fill: '#ffffff',
          fontSize: 14,
          fontStyle: 'italic',
          stroke: { color: '#000000', width: 3 },
        },
      });
      label.anchor.set(0.5, 0);
      label.position.set(w / 2, h + 6);
      tv.label = label;
      tv.view.addChild(label);
    }
  }

  /** Na mesa (modo teatro), o token é um cartão: retrato emoldurado com o nome embaixo. */
  private drawCard(tv: TokenView, w: number, h: number, grid: number): void {
    const { dto } = tv;
    const r = Math.min(w, h) * 0.08;
    const frame = Math.max(3, Math.min(w, h) * 0.035);
    const shadow = new Graphics().roundRect(5, 7, w, h, r).fill({ color: '#000000', alpha: 0.4 });
    const body = new Graphics().roundRect(0, 0, w, h, r).fill(color(dto.color));
    tv.view.addChild(shadow, body);
    if (dto.imageUrl) {
      this.withImage(tv, dto.imageUrl, (texture) => {
        tv.view.addChildAt(this.coverSprite(texture, w, h, r), 2);
      });
    } else {
      const initials = new Text({
        text: initialsOf(dto.name),
        style: { fill: '#ffffff', fontSize: Math.min(w, h) * 0.32, fontWeight: '700' },
      });
      initials.anchor.set(0.5);
      initials.position.set(w / 2, h * 0.42);
      tv.view.addChild(initials);
    }
    const border = new Graphics()
      .roundRect(0, 0, w, h, r)
      .stroke({ width: frame, color: '#d9b26a', alpha: 0.95 })
      .roundRect(frame, frame, w - frame * 2, h - frame * 2, Math.max(0, r - frame))
      .stroke({ width: 1, color: '#3b2410', alpha: 0.6 });
    if (dto.id === this.activeTokenId) {
      border.roundRect(-5, -5, w + 10, h + 10, r + 4).stroke({ width: 4, color: '#facc15' });
    }
    tv.view.addChild(border);

    tv.label = null;
    const plateH = dto.name ? Math.max(18, h * 0.2) : 0;
    if (dto.name) {
      const plate = new Container();
      plate.addChild(
        new Graphics()
          .roundRect(frame, h - plateH - frame, w - frame * 2, plateH, Math.max(0, r - frame))
          .fill({ color: '#1a120b', alpha: 0.78 }),
      );
      const label = new Text({
        text: dto.name,
        style: {
          fill: '#f5e6c8',
          fontSize: Math.max(11, Math.min(plateH * 0.6, grid * 0.16)),
          fontWeight: '600',
        },
      });
      label.anchor.set(0.5);
      label.position.set(w / 2, h - frame - plateH / 2);
      // Nome comprido: encolhe para caber no cartão.
      const room = w - frame * 4;
      if (label.width > room) label.scale.set(room / label.width);
      plate.addChild(label);
      tv.label = plate;
      tv.view.addChild(plate);
    }
    // Barras logo acima da plaqueta do nome.
    this.addBars(tv, w, h - frame - plateH - 2, grid);
    this.addEffects(tv, w, grid);
  }

  /** Peça redonda do mapa tático. */
  private drawPiece(tv: TokenView, w: number, h: number, grid: number): void {
    const { dto } = tv;
    const body = new Graphics().ellipse(w / 2, h / 2, w / 2 - 2, h / 2 - 2).fill(color(dto.color));
    body
      .ellipse(w / 2, h / 2, w / 2 - 2, h / 2 - 2)
      .stroke({ width: 3, color: '#ffffff', alpha: 0.85 });
    tv.view.addChild(body);

    if (dto.imageUrl) {
      this.withImage(tv, dto.imageUrl, (texture) => {
        const sprite = new Sprite(texture);
        sprite.width = w;
        sprite.height = h;
        body.visible = false;
        tv.view.addChildAt(sprite, 0);
      });
    } else {
      const initials = new Text({
        text: initialsOf(dto.name),
        style: {
          fill: '#ffffff',
          fontSize: Math.max(12, Math.min(w, h) * 0.35),
          fontWeight: '700',
        },
      });
      initials.anchor.set(0.5);
      initials.position.set(w / 2, h / 2);
      tv.view.addChild(initials);
    }

    const label = new Text({
      text: dto.name,
      style: {
        fill: '#ffffff',
        fontSize: Math.max(11, grid * 0.2),
        stroke: { color: '#000000', width: 3 },
      },
    });
    label.anchor.set(0.5, 0);
    label.position.set(w / 2, h + 2);
    tv.label = dto.name ? label : null;
    if (dto.name) tv.view.addChild(label);
    else label.destroy();

    // Barras ligadas a recursos da ficha (RN-072/RN-075), na base do token.
    this.addBars(tv, w, h, grid);
    this.addEffects(tv, w, grid);

    if (dto.id === this.activeTokenId) {
      const ring = new Graphics()
        .ellipse(w / 2, h / 2, w / 2 + 5, h / 2 + 5)
        .stroke({ width: 4, color: '#facc15', alpha: 0.95 });
      tv.view.addChildAt(ring, 0);
    }
  }

  /** Barras empilhadas de baixo para cima, terminando em `bottom`. */
  private addBars(tv: TokenView, w: number, bottom: number, grid: number): void {
    const bars = this.tokenBars(tv.dto);
    const barH = Math.max(4, grid * 0.08);
    const barBox = new Container();
    tv.bars = barBox;
    tv.view.addChild(barBox);
    bars.forEach((bar, i) => {
      if (!bar) return;
      const ratio = bar.max > 0 ? clamp(bar.value / bar.max, 0, 1) : 0;
      const y = bottom - (i + 1) * (barH + 2);
      const g = new Graphics()
        .roundRect(4, y, w - 8, barH, barH / 2)
        .fill({ color: '#000000', alpha: 0.6 });
      if (ratio > 0) {
        g.roundRect(4, y, (w - 8) * ratio, barH, barH / 2).fill(BAR_COLORS[i]!);
      }
      barBox.addChild(g);
    });
  }

  /** Condições no alto do token. */
  private addEffects(tv: TokenView, w: number, grid: number): void {
    const { dto } = tv;
    tv.effects = null;
    if (dto.effects.length === 0) return;
    const icons = new Text({
      text: dto.effects
        .slice(0, 6)
        .map((e) => e.icon)
        .join(''),
      style: { fontSize: Math.max(12, grid * 0.24) },
    });
    icons.anchor.set(0.5, 1);
    icons.position.set(w / 2, 2);
    tv.effects = icons;
    tv.view.addChild(icons);
  }

  private applyAlpha(tv: TokenView): void {
    const base = tv.dto.layer === 'gm' ? 0.5 : 1;
    tv.view.alpha = this.dimmed.has(tv.dto.id) ? base * 0.3 : base;
  }

  private applyInfoVisibility(tv: TokenView): void {
    const focused = tv.dto.id === this.hoverId || tv.dto.id === this.selectedId;
    if (tv.label) tv.label.visible = tv.dto.displayName !== 'hover' || focused;
    if (tv.bars) tv.bars.visible = tv.dto.displayBars !== 'hover' || focused;
    if (tv.effects) tv.effects.visible = tv.dto.displayEffects !== 'hover' || focused;
  }

  private setHover(id: number | null): void {
    if (id === this.hoverId) return;
    const prev = this.hoverId;
    this.hoverId = id;
    for (const tid of [prev, id]) {
      const tv = tid !== null ? this.tokens.get(tid) : undefined;
      if (tv) this.applyInfoVisibility(tv);
    }
  }

  private tokenBars(dto: TokenDto): ({ value: number; max: number } | null)[] {
    const values = this.cb.barsFor(dto);
    return [barValue(values, dto.bar1), barValue(values, dto.bar2)];
  }

  /** Muda quando algo que exige redesenhar o token muda (posição não entra). */
  private tokenKey(t: TokenDto): string {
    const bars = this.tokenBars(t).map((b) => (b ? `${b.value}/${b.max}` : '-'));
    return [
      t.kind,
      this.scene?.kind,
      t.name,
      t.color,
      t.imageUrl,
      t.width,
      t.height,
      t.layer,
      t.displayName,
      t.displayBars,
      t.displayEffects,
      t.effects.map((e) => e.icon).join(''),
      t.id === this.activeTokenId,
      ...bars,
    ].join('|');
  }

  private drawSelection(): void {
    this.selection.clear();
    const tv = this.selectedId !== null ? this.tokens.get(this.selectedId) : undefined;
    if (!tv || !this.scene) return;
    const grid = this.scene.gridSize;
    const pad = 4;
    this.selection
      .rect(
        tv.view.x - pad,
        tv.view.y - pad,
        tv.dto.width * grid + pad * 2,
        tv.dto.height * grid + pad * 2,
      )
      .stroke({ width: 2 / this.world.scale.x, color: '#facc15' });
  }

  private drawRuler(gfx: Graphics, label: Text, points: Point[], rulerColor: string): void {
    const scene = this.scene;
    gfx.clear();
    if (!scene || points.length < 2) {
      label.text = '';
      return;
    }
    const width = 3 / this.world.scale.x;
    gfx.moveTo(points[0]!.x, points[0]!.y);
    let px = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      gfx.lineTo(b.x, b.y);
      px += Math.hypot(b.x - a.x, b.y - a.y);
    }
    gfx.stroke({ width, color: rulerColor });
    for (const p of points) gfx.circle(p.x, p.y, 5 / this.world.scale.x).fill(rulerColor);
    const distance = (px / scene.gridSize) * scene.gridDistance;
    const end = points[points.length - 1]!;
    label.text = `${formatNumber(distance)} ${scene.gridUnits}`;
    label.scale.set(1 / this.world.scale.x);
    label.position.set(end.x + 10 / this.world.scale.x, end.y + 10 / this.world.scale.x);
  }

  // ---------- Entrada ----------

  private toWorld(screen: Point): Point {
    return {
      x: (screen.x - this.world.x) / this.world.scale.x,
      y: (screen.y - this.world.y) / this.world.scale.y,
    };
  }

  private screenPoint(e: MouseEvent): Point {
    const r = this.app.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hitToken(p: Point): TokenView | null {
    const grid = this.scene?.gridSize ?? 70;
    // De cima para baixo: camada do mestre, tokens, mapa.
    const order = [this.layers.gm, this.layers.tokens, this.layers.map];
    for (const layer of order) {
      for (let i = layer.children.length - 1; i >= 0; i--) {
        const child = layer.children[i];
        const tv = [...this.tokens.values()].find((t) => t.view === child);
        if (!tv) continue;
        const { x, y } = tv.view;
        if (
          p.x >= x &&
          p.x <= x + tv.dto.width * grid &&
          p.y >= y &&
          p.y <= y + tv.dto.height * grid
        ) {
          return tv;
        }
      }
    }
    return null;
  }

  private snap(p: Point, toCenter: boolean): Point {
    const g = this.scene?.gridSize ?? 70;
    if (this.scene?.gridType === 'none') return p;
    const off = toCenter ? g / 2 : 0;
    return {
      x: Math.floor(p.x / g) * g + off,
      y: Math.floor(p.y / g) * g + off,
    };
  }

  private bindInput(): void {
    const canvas = this.app.canvas;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointercancel', () => this.cancelGesture());
    canvas.addEventListener('pointerleave', () => {
      this.setHover(null);
      if (this.tool === 'wall')
        this.wallsView.drawPreview(this.wallChain, null, this.world.scale.x);
    });
    canvas.addEventListener('dblclick', (e) => {
      if (this.tool === 'wall') {
        this.finishWall();
        return;
      }
      if (!this.scene || this.tool !== 'select') return;
      const hit = this.hitToken(this.toWorld(this.screenPoint(e)));
      if (hit) this.cb.onTokenOpen(hit.dto);
    });
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const screen = this.screenPoint(e);
    const before = this.toWorld(screen);
    const factor = Math.exp(-e.deltaY * 0.0015);
    const scale = clamp(this.world.scale.x * factor, MIN_ZOOM, MAX_ZOOM);
    this.world.scale.set(scale);
    this.world.position.set(screen.x - before.x * scale, screen.y - before.y * scale);
    this.drawSelection();
    this.drawWalls();
    this.wallsView.drawPreview(this.wallChain, null, scale);
    this.drawAlign();
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.scene) return;
    this.app.canvas.setPointerCapture(e.pointerId);
    const screen = this.screenPoint(e);
    const p = this.toWorld(screen);
    const panGesture = (): Gesture => ({
      kind: 'pan',
      start: screen,
      origin: { x: this.world.x, y: this.world.y },
    });

    if (e.button === 1 || e.button === 2) {
      this.gesture = panGesture();
      return;
    }
    if (e.button !== 0) return;

    if (e.altKey || this.tool === 'ping') {
      this.cb.onPing(p);
      return;
    }
    switch (this.tool) {
      case 'select': {
        const door = this.wallsView.hitDoor(p);
        if (door) {
          this.cb.onDoorClick(door);
          return;
        }
        const hit = this.hitToken(p);
        if (hit) {
          this.cb.onSelect(hit.dto.id);
          this.selectGeometry(null, null);
          if (this.cb.canMove(hit.dto)) {
            this.gesture = {
              kind: 'drag',
              view: hit,
              grab: { x: p.x - hit.view.x, y: p.y - hit.view.y },
              start: { x: hit.view.x, y: hit.view.y },
            };
          } else this.gesture = panGesture();
          break;
        }
        this.cb.onSelect(null);
        const light = this.wallsView.hitLight(p);
        if (light) {
          this.selectGeometry(null, light.id);
          this.gesture = {
            kind: 'light',
            light,
            grab: { x: p.x - light.x, y: p.y - light.y },
            moved: false,
          };
          break;
        }
        const wall = this.wallsView.hitWall(p, this.world.scale.x);
        this.selectGeometry(wall?.id ?? null, null);
        this.gesture = panGesture();
        break;
      }
      case 'wall': {
        const q = this.wallPoint(p, e.shiftKey);
        const last = this.wallChain[this.wallChain.length - 1];
        if (!last || last.x !== q.x || last.y !== q.y) this.wallChain.push(q);
        this.wallsView.drawPreview(this.wallChain, null, this.world.scale.x);
        break;
      }
      case 'light': {
        const light = this.wallsView.hitLight(p);
        if (light) {
          this.selectGeometry(null, light.id);
          this.gesture = {
            kind: 'light',
            light,
            grab: { x: p.x - light.x, y: p.y - light.y },
            moved: false,
          };
        } else {
          this.cb.onLightCreate(e.shiftKey ? p : this.snap(p, true));
        }
        break;
      }
      case 'ruler': {
        const from = e.shiftKey ? p : this.snap(p, true);
        this.gesture = { kind: 'ruler', from, to: from };
        break;
      }
      case 'gridAlign':
        this.gesture = { kind: 'align', from: p, to: p };
        break;
      case 'fogReveal':
      case 'fogHide': {
        const from = e.shiftKey ? p : this.snap(p, false);
        this.gesture = {
          kind: 'fog',
          from,
          to: from,
          t: this.tool === 'fogReveal' ? 'reveal' : 'hide',
        };
        break;
      }
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const g = this.gesture;
    const screen = this.screenPoint(e);
    const p = this.toWorld(screen);
    if (!g) {
      if (!this.scene) return;
      this.setHover(this.hitToken(p)?.dto.id ?? null);
      if (this.tool === 'wall' && this.wallChain.length > 0) {
        this.wallsView.drawPreview(
          this.wallChain,
          this.wallPoint(p, e.shiftKey),
          this.world.scale.x,
        );
      }
      return;
    }
    switch (g.kind) {
      case 'light': {
        const raw = { x: p.x - g.grab.x, y: p.y - g.grab.y };
        const pos = e.shiftKey ? raw : this.snap(raw, true);
        g.light = { ...g.light, x: pos.x, y: pos.y };
        g.moved = true;
        this.lights = this.lights.map((l) => (l.id === g.light.id ? g.light : l));
        this.drawWalls();
        break;
      }
      case 'pan':
        this.world.position.set(
          g.origin.x + screen.x - g.start.x,
          g.origin.y + screen.y - g.start.y,
        );
        break;
      case 'drag':
        g.view.view.position.set(p.x - g.grab.x, p.y - g.grab.y);
        this.drawSelection();
        break;
      case 'ruler': {
        g.to = e.shiftKey ? p : this.snap(p, true);
        this.drawRuler(this.gestureGfx, this.gestureLabel, [g.from, g.to], '#facc15');
        const now = performance.now();
        if (now - this.lastRulerSent > 80) {
          this.lastRulerSent = now;
          this.cb.onRuler([g.from, g.to]);
        }
        break;
      }
      case 'align': {
        g.to = p;
        const d = draftFromDrag(g.from, g.to, this.scene?.gridSize ?? 70);
        this.drawAlign(d);
        const { w, h } = cellOf(d);
        const k = 1 / this.world.scale.x;
        this.gestureLabel.text =
          `${formatNumber(d.width)} × ${formatNumber(d.height)} px\n` +
          `${d.cols} × ${d.rows} → ${formatNumber(w)} × ${formatNumber(h)} px`;
        this.gestureLabel.scale.set(k);
        this.gestureLabel.position.set(p.x + 12 * k, p.y + 12 * k);
        break;
      }
      case 'fog': {
        g.to = e.shiftKey ? p : this.snap(p, false);
        const r = fogRect(g.from, g.to, e.shiftKey ? 0 : (this.scene?.gridSize ?? 0));
        this.gestureGfx
          .clear()
          .rect(r.x, r.y, r.w, r.h)
          .fill({ color: g.t === 'reveal' ? '#22c55e' : '#ef4444', alpha: 0.2 })
          .stroke({
            width: 2 / this.world.scale.x,
            color: g.t === 'reveal' ? '#22c55e' : '#ef4444',
          });
        break;
      }
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const g = this.gesture;
    this.gesture = null;
    if (!g) return;
    switch (g.kind) {
      case 'light':
        if (g.moved) this.cb.onLightMove(g.light.id, g.light.x, g.light.y);
        break;
      case 'drag': {
        const raw = { x: g.view.view.x, y: g.view.view.y };
        // Encaixa na grade pelo centro do token (Shift solta livre).
        const grid = this.scene?.gridSize ?? 70;
        const snapped =
          e.shiftKey || this.scene?.gridType === 'none'
            ? raw
            : { x: Math.round(raw.x / grid) * grid, y: Math.round(raw.y / grid) * grid };
        g.view.view.position.set(snapped.x, snapped.y);
        this.drawSelection();
        if (snapped.x !== g.start.x || snapped.y !== g.start.y) {
          this.cb.onTokenMove(g.view.dto, snapped.x, snapped.y);
        }
        break;
      }
      case 'ruler':
        this.gestureGfx.clear();
        this.gestureLabel.text = '';
        this.cb.onRuler(null);
        break;
      case 'fog': {
        this.gestureGfx.clear();
        const r = fogRect(g.from, g.to, e.shiftKey ? 0 : (this.scene?.gridSize ?? 0));
        if (r.w >= 1 && r.h >= 1) this.cb.onFogRect({ t: g.t, ...r });
        break;
      }
      case 'align': {
        this.gestureLabel.text = '';
        this.drawAlign();
        if (Math.abs(g.to.x - g.from.x) >= 4 && Math.abs(g.to.y - g.from.y) >= 4) {
          this.cb.onAlignRect(g.from, g.to);
        }
        break;
      }
      case 'pan':
        break;
    }
  }

  private selectGeometry(wallId: number | null, lightId: number | null): void {
    if (wallId !== this.selectedWallId) this.cb.onWallSelect(wallId);
    if (lightId !== this.selectedLightId) this.cb.onLightSelect(lightId);
  }

  /** Ponto da ferramenta de parede: encaixa numa ponta existente ou num vértice da grade. */
  private wallPoint(p: Point, free: boolean): Point {
    if (free) return { x: Math.round(p.x), y: Math.round(p.y) };
    const end = this.wallsView.nearestEndpoint(p, this.world.scale.x);
    if (end) return end;
    const g = this.scene?.gridSize ?? 70;
    if (this.scene?.gridType === 'none') return { x: Math.round(p.x), y: Math.round(p.y) };
    return { x: Math.round(p.x / g) * g, y: Math.round(p.y / g) * g };
  }

  private cancelGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    if (g?.kind === 'drag') g.view.view.position.set(g.start.x, g.start.y);
    this.gestureGfx.clear();
    this.gestureLabel.text = '';
    this.drawAlign();
  }
}

const BAR_COLORS = ['#22c55e', '#3b82f6'];

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Retângulo normalizado; com grade, inclui a célula onde o arraste terminou. */
function fogRect(a: Point, b: Point, cell: number) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(Math.abs(b.x - a.x) + cell, 1),
    h: Math.max(Math.abs(b.y - a.y) + cell, 1),
  };
}
