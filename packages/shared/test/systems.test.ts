import simpleJson from '../../../systems/simple/system.json' with { type: 'json' };
import srd5Json from '../../../systems/srd5/system.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import {
  CORE_VERSION,
  SystemManifestSchema,
  computeSheet,
  diceRefs,
  interpolate,
  isPlatformCompatible,
  isSafeUpgrade,
  localize,
  resolveSystem,
  satisfies,
  substituteDiceRefs,
  UnknownRefError,
} from '../src/index.js';

const manifests: Record<string, unknown> = { simple: simpleJson, srd5: srd5Json };
const load = (id: string) => structuredClone(manifests[id]) as any;

describe('semver', () => {
  it('faixas comuns', () => {
    expect(satisfies('0.3.1', '^0.3.0')).toBe(true);
    expect(satisfies('0.4.0', '^0.3.0')).toBe(false);
    expect(satisfies('1.9.0', '^1.2.3')).toBe(true);
    expect(satisfies('2.0.0', '^1.2.3')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfies('1.0.0', '>=0.3.0 <1.0.0')).toBe(false);
    expect(satisfies('0.9.9', '>=0.3.0 <1.0.0')).toBe(true);
    expect(satisfies('5.0.0', '*')).toBe(true);
    expect(satisfies('1.0.0', 'lixo')).toBe(false);
  });

  it('compatibilidade com o núcleo e atualizações seguras', () => {
    expect(isPlatformCompatible('0.3.0', '0.3.0')).toBe(true);
    expect(isPlatformCompatible('0.4.0', '0.3.0')).toBe(false);
    expect(isPlatformCompatible('0.1.0', '1.0.0')).toBe(false);
    expect(isSafeUpgrade('1.0.0', '1.4.2')).toBe(true);
    expect(isSafeUpgrade('1.0.0', '2.0.0')).toBe(false);
    expect(isSafeUpgrade('0.1.0', '0.1.5')).toBe(true);
    expect(isSafeUpgrade('0.1.0', '0.2.0')).toBe(false);
    expect(isSafeUpgrade('1.2.0', '1.1.0')).toBe(false);
  });
});

describe('localize', () => {
  it('escolhe idioma com fallback', () => {
    expect(localize('Força')).toBe('Força');
    expect(localize({ 'pt-BR': 'Força', en: 'Strength' }, 'en')).toBe('Strength');
    expect(localize({ 'pt-BR': 'Força', en: 'Strength' }, 'en-US')).toBe('Strength');
    expect(localize({ en: 'Strength' }, 'pt-BR')).toBe('Strength');
  });
});

describe('referências em dados e textos', () => {
  it('substitui @campo', () => {
    const v: Record<string, number> = { mod: -1, dado: 8, prof: 2 };
    expect(diceRefs('1d20 + @mod + @prof + @mod')).toEqual(['mod', 'prof']);
    expect(substituteDiceRefs('1d@dado + @mod', (p) => v[p])).toBe('1d8 + (-1)');
    expect(() => substituteDiceRefs('1d20 + @nada', (p) => v[p])).toThrow(UnknownRefError);
  });
  it('interpola textos', () => {
    expect(
      interpolate('{name} tem {pv.value} PV {x}', (p) => ({ name: 'Aria', 'pv.value': 3 })[p]),
    ).toBe('Aria tem 3 PV {x}');
  });
});

describe('manifestos', () => {
  it('os sistemas incluídos são válidos e compatíveis com o núcleo', () => {
    for (const id of ['simple', 'srd5']) {
      const r = SystemManifestSchema.safeParse(load(id));
      if (!r.success) throw new Error(`${id}: ${JSON.stringify(r.error.issues.slice(0, 3))}`);
      expect(r.data.id).toBe(id);
      expect(isPlatformCompatible(r.data.minPlatformVersion, CORE_VERSION)).toBe(true);
    }
  });

  it('srd5 calcula modificadores, proficiência e perícias', () => {
    const m = SystemManifestSchema.parse(load('srd5'));
    const pc = resolveSystem(m, null).actorTypes.find((t) => t.id === 'pc')!;
    const view = computeSheet({ fields: pc.fields }, { for: 16, nivel: 5, atletismo_prof: true });
    expect(view.values).toMatchObject({
      for_mod: 3,
      prof: 3,
      atletismo: 6,
      res_for: 3,
      'dados_vida.max': 5,
    });
    expect(view.errors).toEqual({});
    expect(pc.sheet?.tabs.map((t) => t.id)).toEqual(['principal', 'pericias', 'notas']);
    expect(pc.actions.some((a) => a.id === 'descanso_longo')).toBe(true);
  });

  it('sistema personalizável usa os campos da campanha', () => {
    const m = SystemManifestSchema.parse(load('simple'));
    const custom = {
      fields: [
        {
          key: 'x',
          label: 'X',
          type: 'number' as const,
          group: '',
          visibility: 'observer' as const,
        },
      ],
    };
    const r = resolveSystem(m, custom);
    expect(r.actorTypes.every((t) => t.fields.length === 1 && t.sheet === null)).toBe(true);
  });

  it('aponta referências quebradas no layout e nas ações', () => {
    const bad = {
      id: 'ruim',
      name: 'Ruim',
      author: 'x',
      version: '1.0.0',
      minPlatformVersion: '0.3.0',
      fields: [
        { key: 'a', label: 'A', type: 'number' },
        { key: 'b', label: 'B', type: 'number', formula: 'a * 2' },
      ],
      actorTypes: [
        {
          id: 'pc',
          label: 'PJ',
          fields: ['b'],
          sheet: {
            tabs: [{ id: 't', label: 'T', groups: [{ entries: ['a', { action: 'nada' }] }] }],
          },
        },
        { id: 'pc2', label: 'PJ2', fields: ['a'], actions: ['act'] },
      ],
      actions: [
        {
          id: 'act',
          label: 'Act',
          steps: [
            { type: 'roll', formula: '1d20 + @zzz' },
            { type: 'modify', path: 'b', op: 'add', value: '1' },
          ],
        },
      ],
    };
    const r = SystemManifestSchema.safeParse(bad);
    expect(r.success).toBe(false);
    const messages = r.error!.issues.map((i) => i.message).join('\n');
    expect(messages).toMatch(/referência desconhecida 'a'|Referência desconhecida 'a'/i);
    expect(messages).toMatch(/zzz/);
    expect(messages).toMatch(/não é um valor numérico editável/);
  });
});

describe('M5: itens, condições, combate e dano no manifesto', () => {
  const base = {
    id: 'm5',
    name: 'M5',
    author: 't',
    version: '1.0.0',
    minPlatformVersion: '0.5.0',
    fields: [
      { key: 'pv', label: 'PV', type: 'resource', default: 5, defaultMax: 5 },
      { key: 'ca', label: 'CA', type: 'number', default: 10 },
      { key: 'nome', label: 'Nome', type: 'text' },
      { key: 'bonus', label: 'Bônus', type: 'number', default: 1 },
      { key: 'dano', label: 'Dano', type: 'text', default: '1d6' },
    ],
    actorTypes: [
      { id: 'pc', label: 'PC', fields: ['pv', 'ca', 'nome'], damage: 'ferir' },
      { id: 'npc', label: 'NPC', fields: ['ca'] },
    ],
    actions: [
      {
        id: 'ferir',
        label: 'Ferir',
        steps: [{ type: 'modify', path: 'pv.value', op: 'sub', value: '_amount', min: '0' }],
      },
      {
        id: 'golpe',
        label: 'Golpe',
        steps: [{ type: 'roll', formula: '@_item.dano + @ca' }, { type: 'consume' }],
      },
    ],
    slots: [{ id: 'mao', label: 'Mão' }],
    itemTypes: [
      {
        id: 'arma',
        label: 'Arma',
        fields: ['dano', 'bonus'],
        slots: ['mao'],
        modifiers: [{ path: 'ca', op: 'add', value: '_item.bonus' }],
        actions: ['golpe'],
      },
    ],
    conditions: [
      {
        id: 'lento',
        label: 'Lento',
        icon: '🐌',
        modifiers: [{ path: 'ca', op: 'add', value: '-2' }],
      },
    ],
    combat: { initiative: '1d20 + @ca' },
  };
  const issues = (m: unknown) => {
    const r = SystemManifestSchema.safeParse(m);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('um manifesto coerente passa e resolve dano, iniciativa e itens', () => {
    expect(issues(base)).toEqual([]);
    const m = SystemManifestSchema.parse(base);
    const r = resolveSystem(m, null);
    expect(r.actorTypes[0]).toMatchObject({ initiative: '1d20 + @ca' });
    expect(r.actorTypes[0]!.damage?.id).toBe('ferir');
    expect(r.actorTypes[1]!.damage).toBeNull();
    expect(r.itemTypes[0]!.actions.map((a) => a.id)).toEqual(['golpe']);
  });

  it('recusa alvos de modificador inválidos e consume fora de item', () => {
    const bad = structuredClone(base) as any;
    bad.conditions[0].modifiers = [{ path: 'pv.value', op: 'add', value: '1' }];
    bad.itemTypes[0].modifiers = [{ path: 'nome', op: 'add', value: '1' }];
    bad.actorTypes[1].actions = ['golpe'];
    const msgs = issues(bad).join(' | ');
    expect(msgs).toMatch(/pv\.value' não aceita modificadores/);
    expect(msgs).toMatch(/nome' não aceita modificadores/);
    expect(msgs).toMatch(/'consume' só/);
  });

  it('ação de item é conferida contra cada tipo de ator que pode ter o item', () => {
    const bad = structuredClone(base) as any;
    bad.itemTypes[0].modifiers = [];
    bad.actions[1].steps = [{ type: 'modify', path: 'pv.value', op: 'add', value: '1' }];
    expect(issues(bad).join(' | ')).toMatch(/npc\/golpe/);
    bad.itemTypes[0].actorTypes = ['pc'];
    expect(issues(bad)).toEqual([]);
  });

  it('dano precisa usar campos do tipo; texto de dados entra entre parênteses', () => {
    const bad = structuredClone(base) as any;
    bad.actorTypes[1].damage = 'ferir';
    expect(issues(bad).join(' | ')).toMatch(/ferir/);
    expect(substituteDiceRefs('@dano + @ca', (p) => (p === 'dano' ? '2d6+1' : 3))).toBe(
      '(2d6+1) + 3',
    );
    expect(() => substituteDiceRefs('@dano', () => '')).toThrow(/vazio/);
    expect(() => substituteDiceRefs('@dano', () => '@x')).toThrow(/@/);
  });

  it('computeSheet aplica modificadores e devolve o base', () => {
    const view = computeSheet({ fields: SystemManifestSchema.parse(base).fields }, { ca: 12 }, [
      { path: 'ca', op: 'add', value: '2', source: 'Escudo' },
      { path: 'pv.value', op: 'add', value: '99', source: 'Ignorado' },
    ]);
    expect(view.values.ca).toBe(14);
    expect(view.values['pv.value']).toBe(5);
    expect(view.base).toEqual({ ca: 12 });
  });
});
