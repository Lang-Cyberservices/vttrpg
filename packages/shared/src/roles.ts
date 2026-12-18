/**
 * Papéis por campanha (RN-001/RN-002). O papel vale só dentro da campanha;
 * "admin" é um atributo da conta e fica em users.is_admin.
 */
export const CAMPAIGN_ROLES = ['gm', 'player', 'observer'] as const;
export type CampaignRole = (typeof CAMPAIGN_ROLES)[number];

/** Níveis de posse de um ator (proposta da revisão da spec, RN-003..005). */
export const OWNERSHIP_LEVELS = { none: 0, limited: 1, observer: 2, owner: 3 } as const;
export type OwnershipLevel = keyof typeof OWNERSHIP_LEVELS;

export function hasOwnership(actual: OwnershipLevel, required: OwnershipLevel): boolean {
  return OWNERSHIP_LEVELS[actual] >= OWNERSHIP_LEVELS[required];
}

/**
 * Nível efetivo de um usuário sobre um recurso: o mestre é sempre dono;
 * observadores nunca passam de "observer".
 */
export function effectiveOwnership(role: CampaignRole, granted: OwnershipLevel): OwnershipLevel {
  if (role === 'gm') return 'owner';
  if (role === 'observer') return hasOwnership(granted, 'observer') ? 'observer' : granted;
  return granted;
}
