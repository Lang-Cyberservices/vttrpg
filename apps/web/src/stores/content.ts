/**
 * Diário e compêndios da mesa (M6). Usa a conexão da mesa (`table.request`)
 * e se inscreve nos eventos dela a cada nova conexão.
 */
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type {
  CompendiumSourceDto,
  CreateDocumentInput,
  DocumentDto,
  DocumentNoteDto,
  DocumentPatch,
  DocumentSummaryDto,
  DocumentVersionDto,
  EntryDto,
  EntryKind,
  EntrySummaryDto,
  ImportResultDto,
  LinkTarget,
  SessionInfo,
  SourceStatusDto,
} from '@vttrpg/shared';
import { useTableStore } from './table.js';

type Point = { x: number; y: number };

export const useContentStore = defineStore('content', () => {
  const table = useTableStore();

  const documents = ref<DocumentSummaryDto[]>([]);
  /** Documentos abertos em janelas. */
  const openDocs = ref<number[]>([]);
  const sources = ref<CompendiumSourceDto[]>([]);
  /** Muda a cada alteração de diário: quem mostra notas associadas recarrega. */
  const documentsStamp = ref(0);
  /** Última fonte de compêndio alterada (o painel recarrega as entradas). */
  const changedSource = ref<{ source: string; n: number } | null>(null);
  let changes = 0;

  function upsertDocument(doc: DocumentSummaryDto): void {
    const list = documents.value.filter((d) => d.id !== doc.id);
    list.push(doc);
    list.sort((a, b) => a.folder.localeCompare(b.folder) || a.sort - b.sort || a.id - b.id);
    documents.value = list;
    documentsStamp.value++;
  }
  function dropDocument(id: number): void {
    documents.value = documents.value.filter((d) => d.id !== id);
    openDocs.value = openDocs.value.filter((x) => x !== id);
    documentsStamp.value++;
  }

  watch(
    () => table.socket,
    (s) => {
      documents.value = [];
      openDocs.value = [];
      sources.value = [];
      if (!s) return;
      s.on('document:changed', (p) => upsertDocument(p.document));
      s.on('document:removed', (p) => dropDocument(p.id));
      s.on('packages:changed', () => void loadSources().catch(() => undefined));
      s.on('compendium:changed', (p) => {
        changedSource.value = { source: p.source, n: ++changes };
        void loadSources().catch(() => undefined);
      });
    },
  );
  // Cada entrada na campanha (inclusive reconexão) recarrega a lista.
  watch(
    () => table.campaign,
    (c) => {
      // Falhas aqui (conexão caindo) se resolvem ao reconectar, que recarrega tudo.
      if (c) {
        void loadDocuments().catch(() => undefined);
        void loadSources().catch(() => undefined);
      }
    },
  );

  // ---------- Diário ----------

  async function loadDocuments(): Promise<void> {
    documents.value = await table.request<DocumentSummaryDto[]>('document:list');
    documentsStamp.value++;
  }
  const getDocument = (id: number) => table.request<DocumentDto>('document:get', { id });
  async function createDocument(input: CreateDocumentInput): Promise<DocumentDto> {
    const doc = await table.request<DocumentDto>('document:create', input);
    upsertDocument(doc);
    return doc;
  }
  async function updateDocument(
    id: number,
    version: number,
    patch: DocumentPatch,
  ): Promise<DocumentDto> {
    const doc = await table.request<DocumentDto>('document:update', { id, version, patch });
    upsertDocument(doc);
    return doc;
  }
  async function deleteDocument(id: number): Promise<void> {
    await table.request('document:delete', { id });
    dropDocument(id);
  }
  const versions = (id: number) => table.request<DocumentVersionDto[]>('document:versions', { id });
  const version = (id: number, versionId: number) =>
    table.request<{
      id: number;
      n: number;
      title: string;
      content: string;
      session: SessionInfo | null;
    }>('document:version', { id, versionId });
  async function restore(id: number, versionId: number, ver: number): Promise<DocumentDto> {
    const doc = await table.request<DocumentDto>('document:restore', {
      id,
      versionId,
      version: ver,
    });
    upsertDocument(doc);
    return doc;
  }
  const notes = (type: LinkTarget, id: number) =>
    table.request<DocumentNoteDto[]>('document:notes', { type, id });

  function openDocument(id: number): void {
    if (!openDocs.value.includes(id)) openDocs.value.push(id);
  }
  function closeDocument(id: number): void {
    openDocs.value = openDocs.value.filter((x) => x !== id);
  }

  // ---------- Compêndios ----------

  async function loadSources(): Promise<void> {
    sources.value = await table.request<CompendiumSourceDto[]>('compendium:list');
  }
  const entries = (
    source: string,
    filter: { kind?: EntryKind; q?: string; offset?: number; limit?: number } = {},
  ) =>
    table.request<{ total: number; entries: EntrySummaryDto[] }>('compendium:entries', {
      source,
      ...filter,
    });
  const entry = (source: string, key: string) =>
    table.request<EntryDto>('compendium:entry', { source, key });

  async function createCompendium(input: {
    scope: 'campaign' | 'user';
    name: string;
    description?: string;
    playerVisible?: boolean;
  }): Promise<string> {
    const res = await table.request<{ source: string }>('compendium:create', input);
    await loadSources();
    return res.source;
  }
  async function updateCompendium(
    id: number,
    ver: number,
    patch: { name?: string; description?: string; playerVisible?: boolean },
  ): Promise<void> {
    await table.request('compendium:update', { id, version: ver, patch });
    await loadSources();
  }
  async function deleteCompendium(id: number): Promise<void> {
    await table.request('compendium:delete', { id });
    await loadSources();
  }
  /** Salvar no compêndio (ator, token não vinculado, item ou documento). */
  function saveEntry(input: {
    compendiumId: number;
    actorId?: number;
    tokenId?: number;
    itemId?: number;
    documentId?: number;
    entryId?: number;
  }) {
    return table.request<{ source: string; key: string }>('entry:save', input);
  }
  const updateEntry = (id: number, ver: number, patch: { name?: string; folder?: string | null }) =>
    table.request('entry:update', { id, version: ver, patch });
  const deleteEntry = (id: number) => table.request('entry:delete', { id });

  const importEntries = (source: string, keys: string[], actorId?: number) =>
    table.request<ImportResultDto>('compendium:import', { source, keys, actorId });

  /** Arrastar para o mapa: reaproveita ou importa o ator e cria o token no ponto. */
  async function placeEntry(source: string, key: string, at: Point): Promise<void> {
    const { actorId } = await table.request<{ actorId: number; created: boolean }>(
      'compendium:actorFor',
      { source, key },
    );
    // O ator chega por `actor:upserted`; o token pode ser criado já.
    await table.placeActor(actorId, at);
  }

  const sourceStatus = (actorId: number) =>
    table.request<SourceStatusDto>('actor:sourceStatus', { actorId });
  const updateFromSource = (actorId: number, ver: number) =>
    table.request('actor:updateFromSource', { actorId, version: ver, confirm: true });

  return {
    documents,
    documentsStamp,
    openDocs,
    sources,
    changedSource,
    loadDocuments,
    getDocument,
    createDocument,
    updateDocument,
    deleteDocument,
    versions,
    version,
    restore,
    notes,
    openDocument,
    closeDocument,
    loadSources,
    entries,
    entry,
    createCompendium,
    updateCompendium,
    deleteCompendium,
    saveEntry,
    updateEntry,
    deleteEntry,
    importEntries,
    placeEntry,
    sourceStatus,
    updateFromSource,
  };
});

/** Tipo MIME do arrasto de uma entrada de compêndio. */
export const ENTRY_DRAG_TYPE = 'application/x-vtt-entry';
export interface EntryDrag {
  source: string;
  key: string;
  kind: EntryKind;
}
