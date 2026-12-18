import type { MessageVisibility } from '@vttrpg/shared';

export type ChatCommand =
  | { kind: 'text'; text: string; visibility: 'public' }
  | { kind: 'whisper'; text: string; recipients: number[] }
  | { kind: 'roll'; expression: string; label?: string; visibility: MessageVisibility }
  | { kind: 'error'; reason: 'empty' | 'unknownRecipient'; name?: string };

export interface Recipient {
  userId: number;
  displayName: string;
}

const ROLL_COMMANDS: Record<string, MessageVisibility | 'default'> = {
  r: 'default',
  roll: 'default',
  gr: 'gm',
  gmroll: 'gm',
  br: 'blind',
  blindroll: 'blind',
  pr: 'public',
};

/**
 * Interpreta o que foi digitado no chat.
 * - `/r 1d20+5 # Ataque` rola (a visibilidade padrão vem do seletor)
 * - `/gr`, `/br` forçam privada e às cegas
 * - `/w Nome do Jogador texto` sussurra (o nome mais longo que casar vence)
 */
export function parseChatCommand(
  input: string,
  members: Recipient[],
  defaultRollVisibility: MessageVisibility = 'public',
): ChatCommand {
  const text = input.trim();
  if (!text) return { kind: 'error', reason: 'empty' };
  const match = /^\/(\w+)\s*(.*)$/s.exec(text);
  if (!match) return { kind: 'text', text, visibility: 'public' };
  const [, cmd = '', rest = ''] = match;
  const command = cmd.toLowerCase();

  const rollVisibility = ROLL_COMMANDS[command];
  if (rollVisibility) {
    const [expr = '', ...labelParts] = rest.split('#');
    const expression = expr.trim();
    if (!expression) return { kind: 'error', reason: 'empty' };
    const label = labelParts.join('#').trim();
    return {
      kind: 'roll',
      expression,
      ...(label ? { label } : {}),
      visibility: rollVisibility === 'default' ? defaultRollVisibility : rollVisibility,
    };
  }

  if (command === 'w' || command === 'whisper') {
    const lower = rest.toLowerCase();
    const target = [...members]
      .sort((a, b) => b.displayName.length - a.displayName.length)
      .find((m) => {
        const name = m.displayName.toLowerCase();
        return (
          lower.startsWith(name) && (lower.length === name.length || /\s/.test(lower[name.length]!))
        );
      });
    if (!target) {
      return { kind: 'error', reason: 'unknownRecipient', name: rest.split(/\s+/)[0] ?? '' };
    }
    const message = rest.slice(target.displayName.length).trim();
    if (!message) return { kind: 'error', reason: 'empty' };
    return { kind: 'whisper', text: message, recipients: [target.userId] };
  }

  // Comando desconhecido: manda como texto, para não engolir a mensagem.
  return { kind: 'text', text, visibility: 'public' };
}
