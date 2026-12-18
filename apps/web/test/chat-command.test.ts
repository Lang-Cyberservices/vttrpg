import { describe, expect, it } from 'vitest';
import { parseChatCommand } from '../src/game/chat-command.js';

const members = [
  { userId: 1, displayName: 'Ana' },
  { userId: 2, displayName: 'Ana Clara' },
  { userId: 3, displayName: 'Bruno' },
];

describe('parseChatCommand', () => {
  it('texto simples', () => {
    expect(parseChatCommand('  olá  ', members)).toEqual({
      kind: 'text',
      text: 'olá',
      visibility: 'public',
    });
  });

  it('rolagem com rótulo e visibilidade padrão do seletor', () => {
    expect(parseChatCommand('/r 1d20+5 # Ataque', members, 'gm')).toEqual({
      kind: 'roll',
      expression: '1d20+5',
      label: 'Ataque',
      visibility: 'gm',
    });
  });

  it('/gr e /br forçam a visibilidade', () => {
    expect(parseChatCommand('/gr 1d6', members)).toMatchObject({ visibility: 'gm' });
    expect(parseChatCommand('/BR 2d10', members)).toMatchObject({
      visibility: 'blind',
      expression: '2d10',
    });
  });

  it('rolagem vazia é erro', () => {
    expect(parseChatCommand('/r', members)).toEqual({ kind: 'error', reason: 'empty' });
  });

  it('sussurro escolhe o nome mais longo que casa', () => {
    expect(parseChatCommand('/w ana clara segredo', members)).toEqual({
      kind: 'whisper',
      text: 'segredo',
      recipients: [2],
    });
    expect(parseChatCommand('/w Ana oi', members)).toMatchObject({ recipients: [1], text: 'oi' });
  });

  it('não confunde prefixo de nome', () => {
    expect(parseChatCommand('/w Brunoo oi', members)).toMatchObject({
      kind: 'error',
      reason: 'unknownRecipient',
    });
  });

  it('comando desconhecido vira texto', () => {
    expect(parseChatCommand('/xyz abc', members)).toMatchObject({ kind: 'text', text: '/xyz abc' });
  });
});
