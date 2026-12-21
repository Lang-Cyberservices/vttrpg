import { Container, Graphics, RenderTexture, Sprite, Texture, type Renderer } from 'pixi.js';
import {
  toSightToken,
  unitsToPx,
  WorldCache,
  type LightDto,
  type SceneDto,
  type TokenDto,
  type WallDto,
} from '@vttrpg/shared';
import { clipToCircle, tokenCenter, type Vec, type VisionWorld } from '@vttrpg/vision';

export interface VisionState {
  scene: SceneDto;
  floorId: number;
  /** Paredes, luzes e tokens do andar na tela. */
  walls: readonly WallDto[];
  lights: readonly LightDto[];
  tokens: readonly TokenDto[];
  /** Fontes de visão; null = sem limite de visão (mestre fora do "ver como"). */
  sources: readonly TokenDto[] | null;
  /** Mestre: a escuridão aparece mais leve e não há memória de exploração. */
  isGm: boolean;
  /** Chave do `localStorage` da memória de exploração; null = desligada. */
  exploreKey: string | null;
}

interface ColoredLight {
  x: number;
  y: number;
  bright: number;
  dim: number;
  color: string;
  alpha: number;
}

/** Lado máximo das texturas de visão; a escuridão não precisa de nitidez. */
const MAX_TEXTURE = 1024;
/** Quanto de luz cada faixa deixa passar (1 = sem escuridão). */
const LIGHT_BRIGHT = 1;
const LIGHT_DIM = 0.6;
const DARKVISION = 0.55;
/** Opacidade da escuridão sobre o que já foi explorado e não está à vista. */
const EXPLORED_SHADE = 0.75;
const GM_SHADE = 0.55;
const SAVE_DELAY = 1500;
const WHITE = 0xffffff;

const flat = (poly: readonly Vec[]) => poly.flatMap((p) => [p.x, p.y]);

/**
 * Escuridão, luz e linha de visão do andar na tela (RN-073). Usa o mesmo
 * `@vttrpg/vision` do servidor, então o desenho bate com o que cada um recebe.
 *
 * Tudo é composto em texturas de baixa resolução com o modo `erase`:
 * - `light`: quanto de luz chega a cada ponto (ambiente, luzes, visão no escuro);
 * - `outside`: tudo menos a linha de visão das fontes, para recortar `light`;
 * - `explore`: memória do que já foi visto;
 * - `shade`: preto, apagado por `explore` e por `light`; é o que vai para a tela.
 */
export class VisionRenderer {
  readonly container = new Container();
  /** Luz colorida, somada por cima do mapa. */
  private readonly tint = new Graphics();
  private readonly shadeSprite = new Sprite();
  private readonly worlds = new WorldCache(16);
  private light: RenderTexture | null = null;
  private outside: RenderTexture | null = null;
  private visible: RenderTexture | null = null;
  private explore: RenderTexture | null = null;
  private shade: RenderTexture | null = null;
  private scale = 1;
  private state: VisionState | null = null;
  private dirty = false;
  private exploreKey: string | null = null;
  private exploreLoad: Promise<void> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  constructor(private readonly renderer: Renderer) {
    this.tint.blendMode = 'add';
    this.container.addChild(this.tint, this.shadeSprite);
    this.container.visible = false;
  }

  destroy(): void {
    this.flushSave();
    this.destroyed = true;
    for (const t of [this.light, this.outside, this.visible, this.explore, this.shade]) {
      t?.destroy(true);
    }
  }

  set(state: VisionState | null): void {
    this.state = state;
    const key = state?.exploreKey ?? null;
    if (key !== this.exploreKey) this.switchExploration(key);
    this.dirty = true;
  }

  /** Chamado a cada quadro; só redesenha se algo mudou. */
  update(): void {
    if (!this.dirty || this.destroyed) return;
    this.dirty = false;
    this.draw();
  }

  /** O ponto está na linha de visão de alguma fonte? (ícones de porta, por exemplo) */
  inSight(p: Vec): boolean {
    const s = this.state;
    if (!s || !s.scene.vision.enabled || !s.sources) return true;
    const world = this.world(s);
    return s.sources.some((t) => world.canSee(tokenCenter(toSightToken(s.scene, t)), p));
  }

  /** Apaga a memória de exploração da cena (todos os andares) neste navegador. */
  resetExploration(prefix: string): void {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) localStorage.removeItem(k);
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (this.explore) this.clear(this.explore);
    this.dirty = true;
  }

  // ---------- Composição ----------

  private world(s: VisionState): VisionWorld {
    return this.worlds.world(String(s.scene.id), s.floorId, s.walls);
  }

  private draw(): void {
    const s = this.state;
    this.tint.clear();
    if (!s || !s.scene.vision.enabled) {
      this.container.visible = false;
      return;
    }
    this.container.visible = true;
    this.ensureTextures(s.scene);
    const world = this.world(s);
    const { scene } = s;
    const reach = Math.hypot(scene.width, scene.height) + 10;

    // Linha de visão de cada fonte, limitada à cena (o polígono vai até a caixa externa).
    const sight = (s.sources ?? []).map((t) => {
      const st = toSightToken(scene, t);
      const origin = tokenCenter(st);
      return {
        origin,
        poly: clipToCircle(origin, world.visibility(origin), reach, Math.PI / 12),
        darkvision: t.vision.enabled ? st.vision.range : null,
      };
    });

    const lights = this.coloredLights(s);
    const lightShapes = lights.map((l) => {
      const poly = world.visibility(l);
      return {
        l,
        bright: l.bright > 0 ? clipToCircle(l, poly, l.bright) : null,
        dim: l.dim > l.bright ? clipToCircle(l, poly, l.dim) : null,
      };
    });

    const ambient =
      scene.vision.ambient === 'bright'
        ? LIGHT_BRIGHT
        : scene.vision.ambient === 'dim'
          ? LIGHT_DIM
          : 0;

    // Quanto de luz chega a cada ponto. `full` desenha tudo opaco (para a exploração).
    const drawLight = (g: Graphics, full: boolean) => {
      const a = (v: number) => (full ? (v > 0 ? 1 : 0) : v);
      if (ambient > 0)
        g.rect(0, 0, scene.width, scene.height).fill({ color: WHITE, alpha: a(ambient) });
      for (const { dim, bright } of lightShapes) {
        if (dim) g.poly(flat(dim)).fill({ color: WHITE, alpha: a(LIGHT_DIM) });
        if (bright) g.poly(flat(bright)).fill({ color: WHITE, alpha: a(LIGHT_BRIGHT) });
      }
      for (const src of sight) {
        if (src.darkvision === null || src.darkvision <= 0) continue;
        const poly = clipToCircle(src.origin, src.poly, src.darkvision);
        g.poly(flat(poly)).fill({ color: WHITE, alpha: a(DARKVISION) });
      }
    };

    const limited = s.sources !== null;
    if (limited) {
      // Tudo fora da linha de visão de todas as fontes.
      const g = new Graphics().rect(0, 0, scene.width, scene.height).fill(WHITE);
      const cut = new Graphics();
      for (const src of sight) cut.poly(flat(src.poly)).fill(WHITE);
      cut.blendMode = 'erase';
      this.paint(this.outside!, [g, cut], true);
    }

    this.paint(this.light!, [this.shapes(drawLight, false)], true);
    if (limited) this.paint(this.light!, [this.eraser(this.outside!)], false);

    const exploring = limited && s.exploreKey !== null;
    if (exploring) {
      this.paint(this.visible!, [this.shapes(drawLight, true)], true);
      this.paint(this.visible!, [this.eraser(this.outside!)], false);
      this.paint(this.explore!, [this.sprite(this.visible!)], false);
      this.scheduleSave();
    }

    // Escuridão final.
    const base = new Graphics()
      .rect(0, 0, scene.width, scene.height)
      .fill({ color: 0x000000, alpha: s.isGm && !limited ? GM_SHADE : 1 });
    const layers: Container[] = [base];
    if (exploring) layers.push(this.eraser(this.explore!, 1 - EXPLORED_SHADE));
    layers.push(this.eraser(this.light!));
    this.paint(this.shade!, layers, true);
    this.shadeSprite.texture = this.shade!;
    this.shadeSprite.scale.set(1 / this.scale);

    // Cor das luzes, por cima do mapa.
    for (const { l, dim, bright } of lightShapes) {
      if (dim) this.tint.poly(flat(dim)).fill({ color: l.color, alpha: l.alpha * 0.5 });
      if (bright) this.tint.poly(flat(bright)).fill({ color: l.color, alpha: l.alpha });
    }
  }

  private coloredLights(s: VisionState): ColoredLight[] {
    const out: ColoredLight[] = [];
    for (const l of s.lights) {
      if (!l.enabled || l.floorId !== s.floorId) continue;
      out.push({
        x: l.x,
        y: l.y,
        bright: unitsToPx(s.scene, l.bright),
        dim: unitsToPx(s.scene, l.dim),
        color: l.color,
        alpha: l.alpha,
      });
    }
    for (const t of s.tokens) {
      if (!t.light || t.layer === 'gm' || t.floorId !== s.floorId) continue;
      const c = tokenCenter(toSightToken(s.scene, t));
      out.push({
        ...c,
        bright: unitsToPx(s.scene, t.light.bright),
        dim: unitsToPx(s.scene, t.light.dim),
        color: t.light.color,
        alpha: t.light.alpha,
      });
    }
    return out;
  }

  private ensureTextures(scene: SceneDto): void {
    const scale = Math.min(1, MAX_TEXTURE / Math.max(scene.width, scene.height));
    const w = Math.max(1, Math.ceil(scene.width * scale));
    const h = Math.max(1, Math.ceil(scene.height * scale));
    if (this.light && this.light.width === w && this.light.height === h) return;
    const keep = this.explore;
    for (const t of [this.light, this.outside, this.visible, this.shade]) t?.destroy(true);
    this.scale = scale;
    const make = () => RenderTexture.create({ width: w, height: h });
    this.light = make();
    this.outside = make();
    this.visible = make();
    this.shade = make();
    this.explore = make();
    keep?.destroy(true);
    // A cena mudou de tamanho: a memória salva não serve mais.
    if (this.exploreKey) void this.loadExploration(this.exploreKey);
  }

  /** Desenha `children` (em coordenadas da cena) na textura, na escala certa. */
  private paint(target: RenderTexture, children: Container[], clear: boolean): void {
    // A raiz do render ignora o próprio blendMode: as formas ficam num filho.
    const root = new Container();
    const inner = new Container();
    inner.scale.set(this.scale);
    root.addChild(inner);
    inner.addChild(...children);
    this.renderer.render({ container: root, target, clear });
    root.destroy({ children: true });
  }

  private shapes(fn: (g: Graphics, full: boolean) => void, full: boolean): Graphics {
    const g = new Graphics();
    fn(g, full);
    return g;
  }

  /** Sprite de uma das texturas, já em coordenadas da cena. */
  private sprite(t: RenderTexture, alpha = 1): Sprite {
    const sp = new Sprite(t);
    sp.scale.set(1 / this.scale);
    sp.alpha = alpha;
    return sp;
  }

  private eraser(t: RenderTexture, alpha = 1): Sprite {
    const sp = this.sprite(t, alpha);
    sp.blendMode = 'erase';
    return sp;
  }

  private clear(t: RenderTexture): void {
    this.renderer.render({ container: new Container(), target: t, clear: true });
  }

  // ---------- Memória de exploração (localStorage) ----------

  private switchExploration(key: string | null): void {
    this.flushSave();
    this.exploreKey = key;
    if (this.explore) this.clear(this.explore);
    if (key) void this.loadExploration(key);
  }

  private loadExploration(key: string): Promise<void> {
    this.exploreLoad = this.exploreLoad.then(async () => {
      const data = localStorage.getItem(key);
      if (!data || !this.explore || this.destroyed) return;
      try {
        const img = new Image();
        img.src = data;
        await img.decode();
        if (this.exploreKey !== key || !this.explore || this.destroyed) return;
        const tex = Texture.from(img);
        const sp = new Sprite(tex);
        sp.width = this.explore.width;
        sp.height = this.explore.height;
        const root = new Container();
        root.addChild(sp);
        this.renderer.render({ container: root, target: this.explore, clear: false });
        root.destroy({ children: true });
        tex.destroy(true);
        this.dirty = true;
      } catch {
        localStorage.removeItem(key);
      }
    });
    return this.exploreLoad;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flushSave(), SAVE_DELAY);
  }

  private flushSave(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const key = this.exploreKey;
    const tex = this.explore;
    if (!key || !tex || this.destroyed) return;
    void this.renderer.extract
      .base64(tex)
      .then((data) => {
        try {
          localStorage.setItem(key, data);
        } catch {
          // Cota cheia: a memória vale só para esta sessão.
        }
      })
      .catch(() => {});
  }
}
