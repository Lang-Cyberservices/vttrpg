/**
 * Export de campanha (RN-120): um zip com `manifest.json`, um JSON por grupo
 * de dados e as imagens em `assets/`. Sai em streaming; as imagens são lidas
 * do armazenamento uma por vez.
 */
import { PassThrough, type Readable } from 'node:stream';
import { asc, eq, inArray } from 'drizzle-orm';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { CAMPAIGN_EXPORT_FORMAT, CAMPAIGN_EXPORT_VERSION, CORE_VERSION } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import {
  actorOwnership,
  actors,
  assets,
  campaignMembers,
  campaignModules,
  chatMessages,
  combatants,
  combats,
  compendiumEntries,
  compendiums,
  documentShares,
  documentVersions,
  documents,
  effects,
  items,
  lights,
  macros,
  moduleStore,
  sceneFloors,
  scenes,
  systemConfigs,
  tokens,
  users,
  walls,
} from '../db/schema.js';
import type { CampaignRow } from '../services/membership.js';
import { activeModules } from '../services/modules.js';
import type { ExportManifest, FileData } from './format.js';

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Lê tudo da campanha no formato do arquivo. */
export async function collectCampaign(
  ctx: AppContext,
  campaign: CampaignRow,
  opts: { chat: boolean },
): Promise<{ data: FileData; files: { file: string; storageKey: string }[] }> {
  const db = ctx.db;
  const cid = campaign.id;

  const memberRows = await db
    .select({ userId: campaignMembers.userId, role: campaignMembers.role, name: users.displayName })
    .from(campaignMembers)
    .innerJoin(users, eq(users.id, campaignMembers.userId))
    .where(eq(campaignMembers.campaignId, cid))
    .orderBy(asc(campaignMembers.joinedAt));
  // Participantes só como referência (nome e papel): e-mails nunca saem.
  const memberRef = new Map(memberRows.map((m, i) => [m.userId, i + 1]));
  const members = memberRows.map((m, i) => ({ ref: i + 1, name: m.name, role: m.role }));

  const assetRows = await db.select().from(assets).where(eq(assets.campaignId, cid));
  const files = assetRows
    .filter((a) => EXT[a.mime])
    .map((a) => ({
      id: a.id,
      file: `assets/${a.id}.${EXT[a.mime]}`,
      name: a.name,
      key: a.storageKey,
    }));
  const assetIds = new Set(files.map((f) => f.id));
  const asset = (id: number | null) => (id !== null && assetIds.has(id) ? id : null);

  const sceneRows = await db.select().from(scenes).where(eq(scenes.campaignId, cid));
  const sceneIds = sceneRows.map((s) => s.id);
  const inScenes = <T>(rows: Promise<T[]>) => (sceneIds.length ? rows : Promise.resolve([] as T[]));
  const [floorRows, wallRows, lightRows, tokenRows, combatRows] = await Promise.all([
    inScenes(db.select().from(sceneFloors).where(inArray(sceneFloors.sceneId, sceneIds))),
    inScenes(db.select().from(walls).where(inArray(walls.sceneId, sceneIds))),
    inScenes(db.select().from(lights).where(inArray(lights.sceneId, sceneIds))),
    inScenes(db.select().from(tokens).where(inArray(tokens.sceneId, sceneIds))),
    db.select().from(combats).where(eq(combats.campaignId, cid)),
  ]);
  const combatantRows = combatRows.length
    ? await db
        .select()
        .from(combatants)
        .where(
          inArray(
            combatants.combatId,
            combatRows.map((c) => c.id),
          ),
        )
    : [];

  const actorRows = await db.select().from(actors).where(eq(actors.campaignId, cid));
  const actorIds = actorRows.map((a) => a.id);
  const [ownRows, itemRows, effectRows] = await Promise.all([
    actorIds.length
      ? db.select().from(actorOwnership).where(inArray(actorOwnership.actorId, actorIds))
      : Promise.resolve([]),
    db.select().from(items).where(eq(items.campaignId, cid)).orderBy(asc(items.sort)),
    db.select().from(effects).where(eq(effects.campaignId, cid)),
  ]);

  const compRows = await db.select().from(compendiums).where(eq(compendiums.campaignId, cid));
  const entryRows = compRows.length
    ? await db
        .select()
        .from(compendiumEntries)
        .where(
          inArray(
            compendiumEntries.compendiumId,
            compRows.map((c) => c.id),
          ),
        )
    : [];

  const docRows = await db.select().from(documents).where(eq(documents.campaignId, cid));
  const docIds = docRows.map((d) => d.id);
  const [shareRows, versionRows] = docIds.length
    ? await Promise.all([
        db.select().from(documentShares).where(inArray(documentShares.documentId, docIds)),
        db
          .select()
          .from(documentVersions)
          .where(inArray(documentVersions.documentId, docIds))
          .orderBy(asc(documentVersions.n)),
      ])
    : [[], []];

  const configRows = await db.select().from(systemConfigs).where(eq(systemConfigs.campaignId, cid));
  const combatByScene = new Map(combatRows.map((c) => [c.sceneId, c]));
  const combatScene = new Map(combatRows.map((c) => [c.id, c.sceneId]));

  const data: FileData = {
    'campaign.json': {
      name: campaign.name,
      description: campaign.description,
      systemId: campaign.systemId,
      systemVersion: campaign.systemVersion,
      settings: campaign.settings,
      activeSceneId: campaign.activeSceneId,
      systemConfigs: configRows.map((c) => ({
        systemId: c.systemId,
        config: c.config as Record<string, unknown>,
      })),
    },
    'members.json': members,
    'assets.json': files.map((f) => ({ id: f.id, file: f.file, name: f.name })),
    'scenes.json': sceneRows.map((s) => {
      const combat = combatByScene.get(s.id);
      return {
        id: s.id,
        name: s.name,
        kind: s.kind,
        sort: s.sort,
        width: s.width,
        height: s.height,
        gridSize: s.gridSize,
        gridType: s.gridType,
        gridColor: s.gridColor,
        gridDistance: s.gridDistance,
        gridUnits: s.gridUnits,
        mapOffsetX: s.mapOffsetX,
        mapOffsetY: s.mapOffsetY,
        backgroundColor: s.backgroundColor,
        background: s.background,
        mood: s.mood,
        fog: s.fog,
        vision: s.vision,
        movement: s.movement,
        floors: floorRows
          .filter((f) => f.sceneId === s.id)
          .map((f) => ({ id: f.id, name: f.name, sort: f.sort, mapAssetId: asset(f.mapAssetId) })),
        walls: wallRows
          .filter((w) => w.sceneId === s.id)
          .map((w) => ({
            floorId: w.floorId,
            x1: w.x1,
            y1: w.y1,
            x2: w.x2,
            y2: w.y2,
            sight: w.sight,
            move: w.move,
            door: w.door,
            doorState: w.doorState,
          })),
        lights: lightRows
          .filter((l) => l.sceneId === s.id)
          .map((l) => ({
            floorId: l.floorId,
            x: l.x,
            y: l.y,
            bright: l.bright,
            dim: l.dim,
            color: l.color,
            alpha: l.alpha,
            enabled: l.enabled,
          })),
        tokens: tokenRows
          .filter((t) => t.sceneId === s.id)
          .map((t) => ({
            id: t.id,
            floorId: t.floorId,
            kind: t.kind,
            name: t.name,
            imageAssetId: asset(t.imageAssetId),
            x: t.x,
            y: t.y,
            width: t.width,
            height: t.height,
            layer: t.layer,
            color: t.color,
            actorId: t.actorId,
            actorLink: t.actorLink,
            delta: t.delta,
            bar1: t.bar1,
            bar2: t.bar2,
            vision: t.vision,
            light: t.light,
            displayName: t.displayName,
            displayBars: t.displayBars,
            displayEffects: t.displayEffects,
          })),
        combat: combat
          ? {
              started: combat.started,
              round: combat.round,
              activeCombatantId: combat.activeCombatantId,
              highRound: combat.highRound,
              highOrdinal: combat.highOrdinal,
              combatants: combatantRows
                .filter((c) => c.combatId === combat.id)
                .map((c) => ({
                  id: c.id,
                  tokenId: c.tokenId,
                  initiative: c.initiative,
                  tiebreak: c.tiebreak,
                  hidden: c.hidden,
                  defeated: c.defeated,
                  sort: c.sort,
                })),
            }
          : null,
      };
    }),
    'actors.json': actorRows.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      imageAssetId: asset(a.imageAssetId),
      defaultOwnership: a.defaultOwnership,
      data: a.data,
      source: a.source ?? null,
      ownership: ownRows
        .filter((o) => o.actorId === a.id && memberRef.has(o.userId))
        .map((o) => ({ memberRef: memberRef.get(o.userId)!, level: o.level })),
      items: itemRows
        .filter((i) => i.actorId === a.id)
        .map((i) => ({
          type: i.type,
          name: i.name,
          imageAssetId: asset(i.imageAssetId),
          data: i.data,
          quantity: i.quantity,
          slot: i.slot,
          sort: i.sort,
        })),
    })),
    'effects.json': effectRows.map((e) => ({
      actorId: e.actorId,
      tokenId: e.tokenId,
      conditionId: e.conditionId,
      name: e.name,
      icon: e.icon,
      modifiers: e.modifiers,
      unit: e.unit,
      remaining: e.remaining,
      expiresAt: e.expiresAt?.toISOString() ?? null,
      combatSceneId: e.combatId ? (combatScene.get(e.combatId) ?? null) : null,
      anchorCombatantId: e.anchorCombatantId,
      appliedRound: e.appliedRound,
      appliedTurnId: e.appliedTurnId,
      hidden: e.hidden,
    })),
    'compendiums.json': compRows.map((c) => ({
      scope: c.scope,
      name: c.name,
      description: c.description,
      systemId: c.systemId,
      playerVisible: c.playerVisible,
      entries: entryRows
        .filter((e) => e.compendiumId === c.id)
        .map((e) => ({
          kind: e.kind,
          name: e.name,
          folder: e.folder,
          imageAssetId: asset(e.imageAssetId),
          content: e.content,
          sort: e.sort,
        })),
    })),
    'documents.json': docRows.map((d) => ({
      id: d.id,
      kind: d.kind,
      folder: d.folder,
      title: d.title,
      content: d.content,
      visibility: d.visibility,
      session: d.session ?? null,
      sort: d.sort,
      sharedWith: shareRows
        .filter((s) => s.documentId === d.id && memberRef.has(s.userId))
        .map((s) => memberRef.get(s.userId)!),
      versions: versionRows
        .filter((v) => v.documentId === d.id)
        .map((v) => ({
          n: v.n,
          title: v.title,
          content: v.content,
          session: v.session ?? null,
          createdAt: v.createdAt.toISOString(),
        })),
    })),
    'chat.json': [],
    'modules.json': [],
    'macros.json': [],
  };

  if (opts.chat) {
    const rows = await db
      .select({
        authorId: chatMessages.authorId,
        authorName: users.displayName,
        kind: chatMessages.kind,
        text: chatMessages.text,
        roll: chatMessages.roll,
        visibility: chatMessages.visibility,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .innerJoin(users, eq(users.id, chatMessages.authorId))
      .where(eq(chatMessages.campaignId, cid))
      .orderBy(asc(chatMessages.id));
    // Sussurros ficam de fora: são conversas entre pessoas que não vêm junto.
    data['chat.json'] = rows
      .filter((m) => m.visibility !== 'whisper')
      .map((m) => ({
        authorRef: memberRef.get(m.authorId) ?? null,
        authorName: m.authorName,
        kind: m.kind,
        text: m.text,
        roll: m.roll ?? null,
        visibility: m.visibility,
        createdAt: m.createdAt.toISOString(),
      }));
  }

  // Módulos (ativos ou não) com configurações e dados; macros de todos.
  const modRows = await ctx.db
    .select()
    .from(campaignModules)
    .where(eq(campaignModules.campaignId, cid));
  const storeRows = await ctx.db.select().from(moduleStore).where(eq(moduleStore.campaignId, cid));
  data['modules.json'] = modRows.map((r) => ({
    id: r.moduleId,
    version: r.approvedVersion ?? ctx.modules.get(r.moduleId)?.manifest?.version ?? '0.0.0',
    settings: r.settings,
    store: storeRows
      .filter((x) => x.moduleId === r.moduleId)
      .map((x) => ({ key: x.key, value: x.value })),
  }));
  const macroRows = await ctx.db
    .select()
    .from(macros)
    .where(eq(macros.campaignId, cid))
    .orderBy(asc(macros.id));
  data['macros.json'] = macroRows.map((m) => ({
    ownerRef: memberRef.get(m.ownerId) ?? null,
    name: m.name,
    icon: m.icon,
    kind: m.kind,
    steps: m.steps,
    script: m.script,
    shared: m.shared,
  }));

  return { data, files: files.map((f) => ({ file: f.file, storageKey: f.key })) };
}

/** Zip da campanha em streaming. */
export async function exportCampaign(
  ctx: AppContext,
  campaign: CampaignRow,
  opts: { chat: boolean },
): Promise<Readable> {
  const { data, files } = await collectCampaign(ctx, campaign, opts);
  const counts: Record<string, number> = {
    scenes: data['scenes.json'].length,
    tokens: data['scenes.json'].reduce((n, s) => n + s.tokens.length, 0),
    actors: data['actors.json'].length,
    items: data['actors.json'].reduce((n, a) => n + a.items.length, 0),
    documents: data['documents.json'].length,
    compendiums: data['compendiums.json'].length,
    assets: files.length,
    chat: data['chat.json'].length,
    modules: data['modules.json'].length,
    macros: data['macros.json'].length,
  };
  const manifest: ExportManifest = {
    format: CAMPAIGN_EXPORT_FORMAT,
    formatVersion: CAMPAIGN_EXPORT_VERSION,
    coreVersion: CORE_VERSION,
    exportedAt: new Date().toISOString(),
    system: { id: campaign.systemId, version: campaign.systemVersion },
    counts,
    modules: (await activeModules(ctx, campaign)).map((a) => ({
      id: a.mod.id,
      version: a.mod.manifest.version,
    })),
  };

  const out = new PassThrough();
  const zip = new Zip((err, chunk, final) => {
    if (err) {
      out.destroy(err);
      return;
    }
    out.write(chunk);
    if (final) out.end();
  });
  const addJson = (name: string, value: unknown) => {
    const f = new ZipDeflate(name, { level: 6 });
    zip.add(f);
    f.push(new TextEncoder().encode(JSON.stringify(value)), true);
  };

  void (async () => {
    try {
      addJson('manifest.json', manifest);
      for (const [name, value] of Object.entries(data)) {
        if (name === 'chat.json' && !opts.chat) continue;
        addJson(name, value);
      }
      for (const f of files) {
        const obj = await ctx.storage.get(f.storageKey);
        const entry = new ZipPassThrough(f.file);
        zip.add(entry);
        if (obj) {
          for await (const chunk of obj.body) {
            entry.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
            if (out.writableNeedDrain) await new Promise((r) => out.once('drain', r));
          }
        }
        entry.push(new Uint8Array(0), true);
      }
      zip.end();
    } catch (err) {
      out.destroy(err as Error);
    }
  })();
  return out;
}
