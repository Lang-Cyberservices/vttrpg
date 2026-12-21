import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { contentHash, PackRegistry } from '../src/packs/registry.js';
import { SystemRegistry } from '../src/systems/registry.js';

const SYSTEMS = fileURLToPath(new URL('../../../systems', import.meta.url));
const PACKS = fileURLToPath(new URL('../../../packs', import.meta.url));

const base = {
  id: 'teste',
  name: 'Teste',
  version: '1.0.0',
  minPlatformVersion: '0.6.0',
  license: 'CC0-1.0',
  authors: ['Alguém'],
};

describe('pacotes de conteúdo (RN-081, RN-084)', () => {
  let systems: SystemRegistry;
  beforeAll(async () => {
    systems = await SystemRegistry.load(SYSTEMS);
  });
  const inspect = (manifest: object) =>
    PackRegistry.inspect('teste', '/nao/existe', JSON.stringify(manifest), systems);

  it('o srd5-basico carrega sem entradas inválidas', async () => {
    const packs = await PackRegistry.load(PACKS, systems);
    const pack = packs.get('srd5-basico')!;
    expect(pack.status).toBe('ok');
    expect([...pack.entries.values()].filter((e) => e.error)).toEqual([]);
    expect(packs.usableFor('srd5-basico', 'srd5')).not.toBeNull();
    expect(packs.usableFor('srd5-basico', 'simple')).toBeNull();
  });

  it('uma entrada inválida não derruba o pacote', () => {
    const pack = inspect({
      ...base,
      system: { id: 'srd5', version: '>=0.1.3' },
      entries: [
        { key: 'ok', name: 'Adaga', kind: 'item', type: 'arma', data: { dano: '1d4' } },
        { key: 'ruim', name: 'Varinha', kind: 'item', type: 'varinha' },
        { key: 'calc', name: 'X', kind: 'actor', type: 'pc', data: { for_mod: 3 } },
      ],
    });
    expect(pack.status).toBe('ok');
    expect(pack.entries.get('ok')!.error).toBeNull();
    expect(pack.entries.get('ruim')!.error).toMatch(/varinha/);
    expect(pack.entries.get('calc')!.error).not.toBeNull();
  });

  it('sistema ausente ou de versão errada marca a dependência', () => {
    expect(inspect({ ...base, system: { id: 'gurps', version: '>=1.0.0' } }).status).toBe(
      'missing-dependency',
    );
    expect(inspect({ ...base, system: { id: 'srd5', version: '>=9.0.0' } }).errors[0]).toMatch(
      /srd5/,
    );
  });

  it('pacote independente só aceita documentos', () => {
    const pack = inspect({
      ...base,
      entries: [
        { key: 'doc', name: 'Lore', kind: 'document', content: '# Oi' },
        { key: 'goblin', name: 'Goblin', kind: 'actor', type: 'npc' },
      ],
    });
    expect(pack.entries.get('doc')!.error).toBeNull();
    expect(pack.entries.get('goblin')!.error).toMatch(/documentos/);
  });

  it('recusa id diferente da pasta, chaves repetidas e imagens que não existem', () => {
    expect(inspect({ ...base, id: 'outro' }).errors[0]).toMatch(/pasta/);
    const dup = inspect({
      ...base,
      entries: [
        { key: 'a', name: 'A', kind: 'document', content: '' },
        { key: 'a', name: 'B', kind: 'document', content: '' },
      ],
    });
    expect(dup.status).toBe('invalid');
    const img = inspect({
      ...base,
      entries: [{ key: 'a', name: 'A', kind: 'document', content: '', image: 'a.png' }],
    });
    expect(img.entries.get('a')!.image).toBeNull();
    expect(img.errors.join(' ')).toMatch(/a\.png/);
  });

  it('o hash muda com o conteúdo e ignora a ordem das chaves', () => {
    const a = contentHash('X', {
      kind: 'item',
      type: 'arma',
      data: { dano: '1d4', peso: 1 },
      quantity: 1,
    });
    const b = contentHash('X', {
      kind: 'item',
      type: 'arma',
      data: { peso: 1, dano: '1d4' },
      quantity: 1,
    });
    const c = contentHash('X', {
      kind: 'item',
      type: 'arma',
      data: { peso: 2, dano: '1d4' },
      quantity: 1,
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
