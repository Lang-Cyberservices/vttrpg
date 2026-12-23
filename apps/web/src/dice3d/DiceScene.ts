import {
  AmbientLight,
  BufferGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  WebGLRenderer,
  type Material,
  type Texture,
} from 'three';
import type { DieSpec } from './plan.js';
import { cross, dot, faceCenter, normalize, SHAPES, type ShapeId, type Vec3 } from './shapes.js';
import { DIE_SIZE, simulate, STEP, type SimulatedDie } from './simulate.js';
import { d4Texture, faceTexture } from './textures.js';

/** Pixels de tela por unidade do mundo: define o tamanho dos dados. */
const PX_PER_UNIT = 58;
/** Folga entre as paredes da caixa e a borda da tela (a perspectiva aumenta o topo dos dados). */
const MARGIN = 1.4;
const FOV = 30;
/** Quanto tempo o resultado fica parado na tela antes de sumir (ms). */
const HOLD_MS = 2500;
const FADE_MS = 500;
/** Máximo de dados numa mesma jogada, somando rolagens que chegaram juntas. */
const MAX_DICE_PER_THROW = 40;

interface Batch {
  dice: DieSpec[];
  color: string;
}

interface Playing {
  sim: SimulatedDie[];
  steps: number;
  start: number;
}

/**
 * Cena 3D sobre o mapa: recebe rolagens, simula, anima e some. Rolagens que
 * chegam durante uma animação esperam na fila e saem juntas na próxima.
 */
export class DiceScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 500);
  private readonly light = new DirectionalLight(0xffffff, 2.2);
  private readonly floor: Mesh;
  private readonly geometries = new Map<ShapeId, BufferGeometry>();
  private readonly materials = new Map<string, Material>();
  private readonly textures: Texture[] = [];
  private readonly queue: Batch[] = [];
  private playing: Playing | null = null;
  /** Dados na cena (continuam visíveis enquanto o resultado está parado). */
  private meshes: Mesh[] = [];
  private raf = 0;
  private fadeTimer = 0;
  private width = 1;
  private height = 1;

  constructor(private readonly host: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    const el = this.renderer.domElement;
    el.style.position = 'absolute';
    el.style.inset = '0';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    host.appendChild(el);

    this.scene.add(new AmbientLight(0xffffff, 1.1));
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.scene.add(this.light, this.light.target);
    this.floor = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.28 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    this.resize();
  }

  /** Acompanha o tamanho do elemento (chamar no ResizeObserver). */
  resize(): void {
    this.width = Math.max(1, this.host.clientWidth);
    this.height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    // Câmera olhando para baixo, com o chão (y = 0) ocupando a tela inteira.
    const w = this.width / PX_PER_UNIT;
    const d = this.height / PX_PER_UNIT;
    this.camera.aspect = this.width / this.height;
    this.camera.position.set(0, d / 2 / Math.tan((FOV * Math.PI) / 360), 0);
    this.camera.up.set(0, 0, -1);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.floor.scale.set(w, d, 1);
    this.light.position.set(-w * 0.15, 30, -d * 0.25);
    const cam = this.light.shadow.camera;
    cam.left = -w / 2 - 2;
    cam.right = w / 2 + 2;
    cam.top = d / 2 + 2;
    cam.bottom = -d / 2 - 2;
    cam.updateProjectionMatrix();
    if (this.playing) this.renderer.render(this.scene, this.camera);
  }

  enqueue(dice: DieSpec[], color: string): void {
    if (!dice.length) return;
    this.queue.push({ dice, color });
    if (!this.playing && !this.fadeTimer) this.next();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.fadeTimer);
    this.clearMeshes();
    for (const g of this.geometries.values()) g.dispose();
    for (const m of this.materials.values()) m.dispose();
    for (const t of this.textures) t.dispose();
    this.floor.geometry.dispose();
    (this.floor.material as Material).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private next(): void {
    this.fadeTimer = 0;
    this.clearMeshes();
    if (!this.queue.length) return;
    const dice: { spec: DieSpec; color: string }[] = [];
    while (this.queue.length && dice.length < MAX_DICE_PER_THROW) {
      const b = this.queue.shift()!;
      for (const spec of b.dice) {
        if (dice.length < MAX_DICE_PER_THROW) dice.push({ spec, color: b.color });
      }
    }
    const sim = simulate(
      dice.map((d) => d.spec),
      Math.max(4, this.width / PX_PER_UNIT - 2 * MARGIN),
      Math.max(4, this.height / PX_PER_UNIT - 2 * MARGIN),
    );
    this.meshes = sim.dice.map((d, i) => this.mesh(d, dice[i]!.color));
    this.scene.add(...this.meshes);
    this.playing = { sim: sim.dice, steps: sim.steps, start: performance.now() };
    // Aparece na hora; só o sumiço é gradual.
    this.renderer.domElement.style.transition = 'none';
    this.renderer.domElement.style.opacity = '1';
    this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    const p = this.playing;
    if (!p) return;
    const frame = Math.min(p.steps - 1, Math.floor((now - p.start) / 1000 / STEP));
    this.meshes.forEach((m, i) => {
      const f = p.sim[i]!.frames;
      const o = frame * 7;
      m.position.set(f[o]!, f[o + 1]!, f[o + 2]!);
      m.quaternion.set(f[o + 3]!, f[o + 4]!, f[o + 5]!, f[o + 6]!);
    });
    this.renderer.render(this.scene, this.camera);
    if (frame < p.steps - 1) {
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    // Parou: segura o resultado, some e passa para a próxima da fila.
    this.playing = null;
    this.fadeTimer = window.setTimeout(() => {
      this.renderer.domElement.style.transition = `opacity ${FADE_MS}ms`;
      this.renderer.domElement.style.opacity = '0';
      this.fadeTimer = window.setTimeout(() => this.next(), FADE_MS);
    }, HOLD_MS);
  };

  private clearMeshes(): void {
    if (this.meshes.length) this.scene.remove(...this.meshes);
    this.meshes = [];
    this.playing = null;
  }

  private mesh(die: SimulatedDie, color: string): Mesh {
    const shape = SHAPES[die.spec.shape];
    const { names, dim } = die.spec;
    const text = (value: number): string => names[value - 1] ?? String(value);
    const materials = shape.faces.map((face, f) => {
      if (shape.valueOnVertex) {
        const c = face.map((v) => text(die.labels[v]!)) as [string, string, string];
        return this.material(`d4|${color}|${c.join(',')}|${dim}`, dim, () => d4Texture(color, c));
      }
      const t = text(die.labels[f]!);
      return this.material(`${shape.id}|${color}|${t}|${dim}`, dim, () =>
        faceTexture(shape.id, color, t),
      );
    });
    const mesh = new Mesh(this.geometry(shape.id), materials);
    mesh.castShadow = true;
    return mesh;
  }

  private material(key: string, dim: boolean, texture: () => Texture): Material {
    let m = this.materials.get(key);
    if (!m) {
      const map = texture();
      this.textures.push(map);
      m = new MeshStandardMaterial({
        map,
        roughness: 0.45,
        metalness: 0.05,
        flatShading: true,
        transparent: dim,
        opacity: dim ? 0.45 : 1,
        color: dim ? new Color(0x888888) : new Color(0xffffff),
      });
      this.materials.set(key, m);
    }
    return m;
  }

  /**
   * Geometria com um grupo por face (um material cada). A textura de cada face
   * é um quadrado com o círculo circunscrito da face inscrito nele; o "para
   * cima" do número aponta para o primeiro vértice da face.
   */
  private geometry(id: ShapeId): BufferGeometry {
    let g = this.geometries.get(id);
    if (g) return g;
    const shape = SHAPES[id];
    const size = DIE_SIZE[id];
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    g = new BufferGeometry();
    shape.faces.forEach((face, f) => {
      const n = shape.normals[f]!;
      const c = faceCenter(shape.vertices, face);
      const toV = (i: number): Vec3 => {
        const v = shape.vertices[i]!;
        return [v[0] - c[0], v[1] - c[1], v[2] - c[2]];
      };
      const up = normalize(toV(face[0]!));
      const right = cross(up, n);
      const radius = Math.max(...face.map((i) => Math.hypot(...toV(i))));
      const start = pos.length / 3;
      for (let k = 1; k < face.length - 1; k++) {
        for (const i of [face[0]!, face[k]!, face[k + 1]!]) {
          const v = shape.vertices[i]!;
          const d = toV(i);
          pos.push(v[0] * size, v[1] * size, v[2] * size);
          nor.push(n[0], n[1], n[2]);
          uv.push(0.5 + (dot(d, right) / radius) * 0.5, 0.5 + (dot(d, up) / radius) * 0.5);
        }
      }
      g.addGroup(start, pos.length / 3 - start, f);
    });
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    this.geometries.set(id, g);
    return g;
  }
}
