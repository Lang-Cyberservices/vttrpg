import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';
import { CAMPAIGN_ROLES } from '@vttrpg/shared';

const id = () => bigint('id', { mode: 'number', unsigned: true }).primaryKey().autoincrement();
const fk = (name: string) => bigint(name, { mode: 'number', unsigned: true });
const createdAt = (name = 'created_at') =>
  datetime(name, { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);
const updatedAt = () =>
  datetime('updated_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`)
    .$onUpdate(() => new Date());

export const users = mysqlTable('users', {
  id: id(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  displayName: varchar('display_name', { length: 100 }).notNull(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  isAdmin: boolean('is_admin').notNull().default(false),
  locale: varchar('locale', { length: 10 }).notNull().default('pt-BR'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const campaigns = mysqlTable(
  'campaigns',
  {
    id: id(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    imageUrl: varchar('image_url', { length: 500 }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id),
    /** Identificador do sistema de RPG (RN-011/RN-020), ex.: "simple", "srd5". */
    systemId: varchar('system_id', { length: 64 }).notNull().default('simple'),
    /** RN-013: ativa, arquivada ou fechada para novos participantes. */
    status: mysqlEnum('status', ['active', 'archived', 'locked']).notNull().default('active'),
    /** RN-014: configurações próprias da campanha. */
    settings: json('settings')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    /** Versão para escrita otimista (RNF-005). */
    version: bigint('version', { mode: 'number', unsigned: true }).notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('campaigns_owner_idx').on(t.ownerId)],
);

export const campaignMembers = mysqlTable(
  'campaign_members',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: mysqlEnum('role', CAMPAIGN_ROLES).notNull().default('player'),
    joinedAt: createdAt('joined_at'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.userId] }),
    index('campaign_members_user_idx').on(t.userId),
  ],
);
