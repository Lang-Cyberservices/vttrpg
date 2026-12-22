/**
 * Import de campanha (RN-121/RN-122): lê o zip com limites, valida formato,
 * versões, schemas e referências, e cria sempre uma campanha nova — nunca
 * sobrescreve uma existente. Todos os ids são trocados.
 */
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { Unzip, UnzipInflate } from 'fflate';
import {
  CAMPAIGN_EXPORT_VERSION,
  CORE_VERSION,
  MAX_ASSET_BYTES,
  normalizeModuleSettings,
  parseVersion,
  type ImportReportDto,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import {
  actors,
  assets,
  campaignMembers,
  campaignModules,
  campaigns,
  chatMessages,
  combatants,
  combats,
  compendiumEntries,
  compendiums,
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
  walls,
} from '../db/schema.js';
import { AppError, badRequest } from '../http/errors.js';
import { contentHash } from '../packs/registry.js';
import { MAX_MODULE_STORE } from '../services/modules.js';
import { detectImage } from '../services/assets.js';
import { writeLinks } from '../services/journal.js';
import { FILES, ManifestSchema, REQUIRED_FILES, type FileData, type FileName } from './format.js';

const MAX_ENTRIES = 25_000;
const MAX_JSON_BYTES = 200 * 1024 * 1024;
const ASSET_NAME = /^assets\/\d{1,15}\.(png|jpg|webp|gif)$/;

export interface ZipContents {
  json: Map<string, string>;
  assets: Map<string, Buffer>;
}

/** Descompacta em streaming, recusando nomes estranhos, excesso de arquivos e de bytes. */
export function readZip(stream: Readable, maxBytes: number): Promise<ZipContents> {
  return new Promise((resolve, reject) => {
    const json = new Map<string, string>();
    const assetsOut = new Map<string, Buffer>();
    let entries = 0;
    let total = 0;
    let jsonBytes = 0;
    let failed = false;
    let pending = 0;
    let ended = false;
    const fail = (err: Error) => {
      if (failed) return;
      failed = true;
      stream.destroy();
      reject(err);
    };
    const finish = () => {
      if (!failed && ended && pending === 0) resolve({ json, assets: assetsOut });
    };

    const unzip = new Unzip((file) => {
      if (failed) return;
      if (++entries > MAX_ENTRIES) return fail(badRequest('Arquivos demais no zip'));
      const name = file.name;
      if (name.endsWith('/')) return; // pasta
      const isJson = name === 'manifest.json' || name in FILES;
      const isAsset = ASSET_NAME.test(name);
      if (!isJson && !isAsset) return; // ignorado (nada é gravado pelo nome)
      if (json.has(name) || assetsOut.has(name))
        return fail(badRequest(`'${name}' repetido no zip`));
      const limit = isJson ? MAX_JSON_BYTES : MAX_ASSET_BYTES;
      const chunks: Uint8Array[] = [];
      let size = 0;
      pending++;
      file.ondata = (err, chunk, final) => {
        if (failed) return;
        if (err) return fail(badRequest(`Zip corrompido em '${name}'`));
        size += chunk.length;
        total += chunk.length;
        if (size > limit || total > maxBytes * 2) {
          return fail(new AppError(413, 'too_large', `Conteúdo grande demais ('${name}')`));
        }
        if (isJson) {
          jsonBytes += chunk.length;
          if (jsonBytes > MAX_JSON_BYTES) {
            return fail(new AppError(413, 'too_large', 'Dados grandes demais'));
          }
        }
        chunks.push(chunk);
        if (final) {
          const buf = Buffer.concat(chunks);
          if (isJson) json.set(name, buf.toString('utf8'));
          else assetsOut.set(name, buf);
          pending--;
          finish();
        }
      };
      try {
        file.start();
      } catch {
        fail(badRequest(`Compressão não suportada em '${name}'`));
      }
    });
    unzip.register(UnzipInflate);
    let received = 0;
    stream.on('data', (chunk: Buffer) => {
      if (failed) return;
      received += chunk.length;
      if (received > maxBytes) {
        return fail(new AppError(413, 'too_large', 'Arquivo maior que o permitido'));
      }
      try {
        unzip.push(chunk);
      } catch {
        fail(badRequest('Arquivo não é um zip válido'));
      }
    });
    stream.on('end', () => {
      if (failed) return;
      try {
        unzip.push(new Uint8Array(0), true);
      } catch {
        return fail(badRequest('Arquivo não é um zip válido'));
      }
      ended = true;
      finish();
    });
    stream.on('error', (err) => fail(err));
  });
}

export interface CheckedImport {
  report: ImportReportDto;
  data: FileData | null;
}

/** Valida sem gravar nada. */
export function checkImport(ctx: AppContext, zip: ZipContents): CheckedImport {
  const report: ImportReportDto = {
    ok: false,
    name: null,
    formatVersion: null,
    coreVersion: null,
    exportedAt: null,
    system: null,
    counts: {},
    errors: [],
    warnings: [],
  };
  const parseJson = (name: string): unknown => {
    const raw = zip.json.get(name);
    if (raw === undefined) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      report.errors.push(`${name} não é JSON válido`);
      return undefined;
    }
  };

  const rawManifest = parseJson('manifest.json');
  if (rawManifest === undefined) {
    if (!zip.json.has('manifest.json'))
      report.errors.push('Falta manifest.json: não é um export do VTT');
    return { report, data: null };
  }
  const manifest = ManifestSchema.safeParse(rawManifest);
  if (!manifest.success) {
    report.errors.push('manifest.json inválido: não é um export do VTT');
    return { report, data: null };
  }
  const m = manifest.data;
  report.formatVersion = m.formatVersion;
  report.coreVersion = m.coreVersion;
  report.exportedAt = m.exportedAt;
  report.counts = m.counts;
  if (m.formatVersion !== CAMPAIGN_EXPORT_VERSION) {
    report.errors.push(
      `Versão do formato ${m.formatVersion} não suportada (esta instalação lê a ${CAMPAIGN_EXPORT_VERSION})`,
    );
    return { report, data: null };
  }
  const fileCore = parseVersion(m.coreVersion);
  const core = parseVersion(CORE_VERSION)!;
  if (fileCore && (fileCore[0] > core[0] || (fileCore[0] === core[0] && fileCore[1] > core[1]))) {
    report.warnings.push(
      `Exportado por um núcleo mais novo (${m.coreVersion}); este é ${CORE_VERSION}`,
    );
  }

  const data: Partial<FileData> = {};
  for (const name of Object.keys(FILES) as FileName[]) {
    const raw = parseJson(name);
    if (raw === undefined) {
      if (REQUIRED_FILES.includes(name) && !zip.json.has(name)) report.errors.push(`Falta ${name}`);
      // Opcionais (e ausentes em exports anteriores ao M7).
      if (name === 'chat.json' || name === 'modules.json' || name === 'macros.json') {
        (data as Record<string, unknown>)[name] = [];
      }
      continue;
    }
    const parsed = FILES[name].safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues.slice(0, 3)) {
        report.errors.push(`${name} › ${issue.path.join('.') || '(raiz)'}: ${issue.message}`);
      }
      continue;
    }
    (data as Record<string, unknown>)[name] = parsed.data;
  }
  if (report.errors.length) return { report, data: null };
  const d = data as FileData;

  const camp = d['campaign.json'];
  report.name = camp.name;
  const installed = ctx.systems.usable(camp.systemId);
  report.system = {
    id: camp.systemId,
    version: camp.systemVersion,
    installed: installed?.version ?? null,
  };
  if (!installed) {
    report.errors.push(`O sistema '${camp.systemId}' não está instalado aqui`);
  } else if (camp.systemVersion) {
    const a = parseVersion(camp.systemVersion);
    const b = parseVersion(installed.version);
    if (a && b && a[0] !== b[0]) {
      report.warnings.push(
        `A campanha usava ${camp.systemId} ${camp.systemVersion}; aqui está a ${installed.version} (o mestre vai confirmar a atualização)`,
      );
    }
  }

  // Referências internas: o que falta vira aviso (e é descartado), nunca um erro de banco.
  const assetIds = new Set<number>();
  for (const a of d['assets.json']) {
    if (zip.assets.has(a.file) && detectImage(zip.assets.get(a.file)!)) assetIds.add(a.id);
    else report.warnings.push(`Imagem '${a.name}' ausente ou inválida: fica de fora`);
  }
  const actorIds = new Set(d['actors.json'].map((a) => a.id));
  const sceneIds = new Set(d['scenes.json'].map((s) => s.id));
  for (const s of d['scenes.json']) {
    const floors = new Set(s.floors.map((f) => f.id));
    const tokenIds = new Set(s.tokens.map((t) => t.id));
    for (const w of [...s.walls, ...s.lights, ...s.tokens]) {
      if (!floors.has(w.floorId))
        report.errors.push(`Cena '${s.name}': andar ${w.floorId} não existe`);
    }
    const lost = s.tokens.filter((t) => t.actorId !== null && !actorIds.has(t.actorId)).length;
    if (lost) report.warnings.push(`Cena '${s.name}': ${lost} token(s) perdem o ator`);
    if (s.combat?.combatants.some((c) => !tokenIds.has(c.tokenId))) {
      report.errors.push(`Cena '${s.name}': combatente sem token`);
    }
  }
  if (camp.activeSceneId !== null && !sceneIds.has(camp.activeSceneId)) {
    report.warnings.push('A cena ativa não está no arquivo');
  }
  const members = d['members.json'];
  const others = members.filter((mm) => mm.role !== 'gm').length;
  if (others) {
    report.warnings.push(
      `${others} participante(s) não vêm junto: convide-os de novo; a posse de atores precisa ser refeita`,
    );
  }
  if (d['chat.json'].length)
    report.warnings.push('As mensagens do chat aparecem como enviadas por você');
  for (const mod of d['modules.json']) {
    const here = ctx.modules.get(mod.id);
    if (!here?.manifest || here.status !== 'ok') {
      report.warnings.push(`Módulo '${mod.id}' não está disponível aqui: fica de fora`);
    } else {
      report.warnings.push(`Módulo '${mod.id}' entra desativado: ative e aprove as capacidades`);
    }
  }
  if (d['macros.json'].some((mm) => mm.ownerRef !== null && memberRefIsOther(d, mm.ownerRef))) {
    report.warnings.push('Macros de outros participantes passam a ser suas');
  }
  report.errors = [...new Set(report.errors)].slice(0, 30);
  report.warnings = [...new Set(report.warnings)].slice(0, 30);
  report.ok = report.errors.length === 0;
  (d as FileData & { _assets: Set<number> })._assets = assetIds;
  return { report, data: report.ok ? d : null };
}

function memberRefIsOther(d: FileData, ref: number): boolean {
  return d['members.json'].find((m) => m.ref === ref)?.role !== 'gm';
}

/** Data do arquivo; inválida vira agora. */
const toDate = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? new Date() : d;
};

const LINK_RE = /\]\(vtt:(actor|scene|token|doc)\/(\d{1,15})\)/g;

/** Cria a campanha nova a partir do arquivo validado. Devolve o id. */
export async function applyImport(
  ctx: AppContext,
  userId: number,
  data: FileData,
  zip: ZipContents,
  name: string,
): Promise<number> {
  const validAssets = (data as FileData & { _assets?: Set<number> })._assets ?? new Set<number>();
  const prefix = `campaigns/import-${randomUUID()}`;
  const stored: {
    id: number;
    key: string;
    name: string;
    image: NonNullable<ReturnType<typeof detectImage>>;
    size: number;
  }[] = [];

  // Imagens primeiro; se o banco falhar, elas são apagadas.
  try {
    for (const a of data['assets.json']) {
      if (!validAssets.has(a.id)) continue;
      const buf = zip.assets.get(a.file)!;
      const image = detectImage(buf)!;
      const key = `${prefix}/${randomUUID()}.${image.ext}`;
      await ctx.storage.put(key, buf, image.mime);
      stored.push({ id: a.id, key, name: a.name, image, size: buf.length });
    }
    return await ctx.db.transaction(async (tx) => {
      const camp = data['campaign.json'];
      const [c] = await tx.insert(campaigns).values({
        name,
        description: camp.description,
        ownerId: userId,
        systemId: camp.systemId,
        systemVersion: camp.systemVersion,
        settings: camp.settings,
      });
      const cid = c.insertId;
      await tx.insert(campaignMembers).values({ campaignId: cid, userId, role: 'gm' });
      for (const sc of camp.systemConfigs) {
        await tx
          .insert(systemConfigs)
          .values({ campaignId: cid, systemId: sc.systemId, config: sc.config });
      }

      const assetMap = new Map<number, number>();
      for (const a of stored) {
        const [r] = await tx.insert(assets).values({
          campaignId: cid,
          ownerId: userId,
          storageKey: a.key,
          name: a.name.slice(0, 255),
          mime: a.image.mime,
          size: a.size,
          width: a.image.width,
          height: a.image.height,
        });
        assetMap.set(a.id, r.insertId);
      }
      const asset = (id: number | null) => (id === null ? null : (assetMap.get(id) ?? null));

      const actorMap = new Map<number, number>();
      for (const a of data['actors.json']) {
        const [r] = await tx.insert(actors).values({
          campaignId: cid,
          name: a.name,
          type: a.type,
          imageAssetId: asset(a.imageAssetId),
          defaultOwnership: a.defaultOwnership,
          data: a.data,
          source: a.source,
          createdBy: userId,
        });
        actorMap.set(a.id, r.insertId);
        if (a.items.length) {
          await tx.insert(items).values(
            a.items.map((i) => ({
              campaignId: cid,
              actorId: r.insertId,
              type: i.type,
              name: i.name,
              imageAssetId: asset(i.imageAssetId),
              data: i.data,
              quantity: i.quantity,
              slot: i.slot,
              sort: i.sort,
            })),
          );
        }
      }

      const sceneMap = new Map<number, number>();
      const tokenMap = new Map<number, number>();
      const combatantMap = new Map<number, number>();
      const combatByScene = new Map<number, number>();
      for (const s of data['scenes.json']) {
        const [r] = await tx.insert(scenes).values({
          campaignId: cid,
          name: s.name,
          sort: s.sort,
          width: s.width,
          height: s.height,
          gridSize: s.gridSize,
          gridType: s.gridType,
          gridColor: s.gridColor,
          gridDistance: s.gridDistance,
          gridUnits: s.gridUnits,
          backgroundColor: s.backgroundColor,
          fog: s.fog,
          vision: s.vision,
          movement: s.movement,
        });
        const sid = r.insertId;
        sceneMap.set(s.id, sid);
        const floorMap = new Map<number, number>();
        for (const f of s.floors) {
          const [fr] = await tx.insert(sceneFloors).values({
            sceneId: sid,
            name: f.name,
            sort: f.sort,
            mapAssetId: asset(f.mapAssetId),
          });
          floorMap.set(f.id, fr.insertId);
        }
        if (s.walls.length) {
          await tx
            .insert(walls)
            .values(
              s.walls.map((w) => ({ ...w, sceneId: sid, floorId: floorMap.get(w.floorId)! })),
            );
        }
        if (s.lights.length) {
          await tx
            .insert(lights)
            .values(
              s.lights.map((l) => ({ ...l, sceneId: sid, floorId: floorMap.get(l.floorId)! })),
            );
        }
        for (const t of s.tokens) {
          const { id: oldId, ...rest } = t;
          const [tr] = await tx.insert(tokens).values({
            ...rest,
            sceneId: sid,
            floorId: floorMap.get(t.floorId)!,
            imageAssetId: asset(t.imageAssetId),
            actorId: t.actorId === null ? null : (actorMap.get(t.actorId) ?? null),
            delta: Object.fromEntries(
              Object.entries(t.delta).filter(([, v]) => v !== null),
            ) as Record<string, number | string | boolean>,
            controlledBy: [],
          });
          tokenMap.set(oldId, tr.insertId);
        }
        if (s.combat) {
          const [cr] = await tx.insert(combats).values({
            campaignId: cid,
            sceneId: sid,
            started: s.combat.started,
            round: s.combat.round,
            highRound: s.combat.highRound,
            highOrdinal: s.combat.highOrdinal,
          });
          combatByScene.set(s.id, cr.insertId);
          for (const cb of s.combat.combatants) {
            const [br] = await tx.insert(combatants).values({
              combatId: cr.insertId,
              tokenId: tokenMap.get(cb.tokenId)!,
              initiative: cb.initiative,
              tiebreak: cb.tiebreak,
              hidden: cb.hidden,
              defeated: cb.defeated,
              sort: cb.sort,
            });
            combatantMap.set(cb.id, br.insertId);
          }
          const active = s.combat.activeCombatantId;
          if (active !== null && combatantMap.has(active)) {
            await tx
              .update(combats)
              .set({ activeCombatantId: combatantMap.get(active)! })
              .where(eq(combats.id, cr.insertId));
          }
        }
      }

      for (const e of data['effects.json']) {
        const actorId = actorMap.get(e.actorId);
        if (!actorId) continue;
        const tokenId = e.tokenId === null ? null : tokenMap.get(e.tokenId);
        if (tokenId === undefined) continue;
        const combatId =
          e.combatSceneId === null ? null : (combatByScene.get(e.combatSceneId) ?? null);
        // Efeito de combate cujo combate não veio junto deixa de existir.
        if (e.combatSceneId !== null && combatId === null) continue;
        const cmap = (id: number | null) => (id === null ? null : (combatantMap.get(id) ?? null));
        await tx.insert(effects).values({
          campaignId: cid,
          actorId,
          tokenId,
          conditionId: e.conditionId,
          name: e.name,
          icon: e.icon,
          modifiers: e.modifiers,
          unit: e.unit,
          remaining: e.remaining,
          expiresAt: e.expiresAt ? toDate(e.expiresAt) : null,
          combatId,
          anchorCombatantId: cmap(e.anchorCombatantId),
          appliedRound: e.appliedRound,
          appliedTurnId: cmap(e.appliedTurnId),
          hidden: e.hidden,
        });
      }

      for (const comp of data['compendiums.json']) {
        const [r] = await tx.insert(compendiums).values({
          scope: 'campaign',
          campaignId: cid,
          ownerId: userId,
          name: comp.name,
          description: comp.description,
          systemId: comp.systemId,
          playerVisible: comp.playerVisible,
        });
        if (comp.entries.length) {
          await tx.insert(compendiumEntries).values(
            comp.entries.map((e) => ({
              compendiumId: r.insertId,
              kind: e.content.kind,
              type: e.content.kind === 'document' ? null : e.content.type,
              name: e.name,
              folder: e.folder,
              imageAssetId: asset(e.imageAssetId),
              content: e.content,
              contentHash: contentHash(e.name, e.content),
              sort: e.sort,
            })),
          );
        }
      }

      // Documentos: primeiro os ids, depois o conteúdo com os links trocados.
      const docMap = new Map<number, number>();
      for (const d of data['documents.json']) {
        const [r] = await tx.insert(documents).values({
          campaignId: cid,
          ownerId: userId,
          kind: d.kind,
          folder: d.folder,
          title: d.title,
          content: '',
          visibility: d.visibility,
          session: d.session,
          sort: d.sort,
        });
        docMap.set(d.id, r.insertId);
      }
      const maps = { actor: actorMap, scene: sceneMap, token: tokenMap, doc: docMap };
      const relink = (text: string) =>
        text.replace(LINK_RE, (all, type: keyof typeof maps, id: string) => {
          const to = maps[type].get(Number(id));
          return to ? `](vtt:${type}/${to})` : all;
        });
      for (const d of data['documents.json']) {
        const id = docMap.get(d.id)!;
        const content = relink(d.content);
        await tx.update(documents).set({ content }).where(eq(documents.id, id));
        await writeLinks(tx, id, content);
        const versions = d.versions.length
          ? d.versions
          : [
              {
                n: 1,
                title: d.title,
                content: d.content,
                session: d.session,
                createdAt: new Date().toISOString(),
              },
            ];
        await tx.insert(documentVersions).values(
          versions.map((v) => ({
            documentId: id,
            n: v.n,
            title: v.title,
            content: relink(v.content),
            session: v.session,
            userId: null,
            createdAt: toDate(v.createdAt),
            updatedAt: toDate(v.createdAt),
          })),
        );
      }

      const chat = data['chat.json'];
      for (let i = 0; i < chat.length; i += 500) {
        await tx.insert(chatMessages).values(
          chat.slice(i, i + 500).map((m) => ({
            campaignId: cid,
            authorId: userId,
            kind: m.kind,
            text: m.text,
            roll: (m.roll ?? null) as never,
            visibility: m.visibility,
            recipients: [],
            createdAt: toDate(m.createdAt),
          })),
        );
      }

      // Módulos entram desativados (o mestre aprova as capacidades de novo).
      for (const mod of data['modules.json']) {
        const here = ctx.modules.get(mod.id);
        if (!here?.manifest || here.status !== 'ok') continue;
        let settings = {};
        try {
          settings = normalizeModuleSettings(here.manifest.settings, mod.settings);
        } catch {
          /* configurações que não valem mais: ficam as padrão */
        }
        await tx.insert(campaignModules).values({
          campaignId: cid,
          moduleId: mod.id,
          enabled: false,
          granted: [],
          approvedVersion: null,
          settings,
          enabledBy: null,
        });
        let total = 0;
        for (const item of mod.store) {
          const json = JSON.stringify(item.value ?? null);
          total += json.length;
          if (total > MAX_MODULE_STORE) break;
          await tx.insert(moduleStore).values({
            campaignId: cid,
            moduleId: mod.id,
            key: item.key,
            value: item.value as never,
            size: json.length,
          });
        }
      }
      for (const mm of data['macros.json']) {
        await tx.insert(macros).values({
          campaignId: cid,
          ownerId: userId,
          name: mm.name,
          icon: mm.icon,
          kind: mm.kind,
          steps: mm.steps,
          script: mm.script,
          shared: mm.shared,
        });
      }

      if (camp.activeSceneId !== null && sceneMap.has(camp.activeSceneId)) {
        await tx
          .update(campaigns)
          .set({ activeSceneId: sceneMap.get(camp.activeSceneId)! })
          .where(eq(campaigns.id, cid));
      }
      return cid;
    });
  } catch (err) {
    await Promise.all(stored.map((a) => ctx.storage.delete(a.key).catch(() => undefined)));
    throw err;
  }
}
