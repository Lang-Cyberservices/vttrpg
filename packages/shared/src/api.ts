/**
 * Schemas da API HTTP (contas, campanhas, convites, assets).
 * Servidor valida a entrada com eles; o cliente usa os tipos.
 */
import { z } from 'zod';
import { CAMPAIGN_ROLES } from './roles.js';

export const Id = z.coerce.number().int().positive();

// ---------- Contas ----------

export const RegisterSchema = z.object({
  email: z.string().trim().toLowerCase().max(255).pipe(z.email()),
  displayName: z.string().trim().min(2).max(100),
  password: z.string().min(8).max(200),
  locale: z.enum(['pt-BR', 'en']).optional(),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().max(255),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export interface UserDto {
  id: number;
  email: string;
  displayName: string;
  locale: string;
  isAdmin: boolean;
}

// ---------- Campanhas ----------

export const CAMPAIGN_STATUSES = ['active', 'archived', 'locked'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CreateCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).optional(),
  /** Sistema de RPG instalado (RN-011); padrão "simple". */
  systemId: z.string().min(1).max(41).default('simple'),
  /** Começa com uma mesa (cena de teatro) já ativa. */
  theater: z.boolean().default(true),
});
export type CreateCampaignInput = z.input<typeof CreateCampaignSchema>;

export const UpdateCampaignSchema = z.object({
  version: z.number().int().positive(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
});
export type UpdateCampaignInput = z.infer<typeof UpdateCampaignSchema>;

export interface CampaignSummaryDto {
  id: number;
  name: string;
  description: string | null;
  status: CampaignStatus;
  systemId: string;
  /** Versão do sistema que a campanha usa (null em campanhas antigas). */
  systemVersion: string | null;
  ownerId: number;
  myRole: (typeof CAMPAIGN_ROLES)[number];
  version: number;
}

export interface MemberDto {
  userId: number;
  displayName: string;
  role: (typeof CAMPAIGN_ROLES)[number];
}

export interface CampaignDetailDto extends CampaignSummaryDto {
  members: MemberDto[];
  activeSceneId: number | null;
}

export const UpdateMemberSchema = z.object({
  role: z.enum(CAMPAIGN_ROLES),
});

// ---------- Convites (RN-012) ----------

export const CreateInviteSchema = z.object({
  role: z.enum(['player', 'observer']).default('player'),
  /** null = ilimitado */
  maxUses: z.number().int().min(1).max(1000).nullable().default(null),
  /** Validade em horas a partir de agora; null = sem validade. */
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .nullable()
    .default(168),
});
export type CreateInviteInput = z.input<typeof CreateInviteSchema>;

export interface InviteDto {
  id: number;
  code: string;
  role: 'player' | 'observer';
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface InvitePreviewDto {
  code: string;
  campaignId: number;
  campaignName: string;
  role: 'player' | 'observer';
  valid: boolean;
  reason?: 'expired' | 'exhausted' | 'revoked' | 'locked' | 'archived';
  alreadyMember: boolean;
}

// ---------- Assets ----------

export const ASSET_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const MAX_ASSET_BYTES = 20 * 1024 * 1024;

export interface AssetDto {
  id: number;
  /** Null = biblioteca pessoal. */
  campaignId: number | null;
  ownerId: number;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  url: string;
  createdAt: string;
}

// ---------- Erros ----------

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}
