<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  PACKAGE_KINDS,
  localize,
  type CatalogItemDto,
  type CatalogListDto,
  type InstalledPackageDto,
  type PackageKind,
  type PackageReportDto,
} from '@vttrpg/shared';
import { ApiError, errorMessage, http } from '../api/http.js';

const { t, d, locale } = useI18n();
type Tab = 'installed' | 'catalog' | 'upload';
const tab = ref<Tab>('installed');
const error = ref('');
const notice = ref('');
const busy = ref(false);

const installed = ref<InstalledPackageDto[]>([]);
const catalogs = ref<string[]>([]);
const maxBytes = ref(0);
const catalog = ref<CatalogListDto | null>(null);
const kindFilter = ref<PackageKind | ''>('');
const query = ref('');

const file = ref<File | null>(null);
const report = ref<PackageReportDto | null>(null);
/** Item do catálogo aguardando confirmação (capacidades). */
const confirming = ref<{ item: CatalogItemDto; version: string } | null>(null);

const text = (v: Parameters<typeof localize>[0]) => localize(v, locale.value);
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

async function loadInstalled(): Promise<void> {
  const r = await http.get<{
    packages: InstalledPackageDto[];
    catalogs: string[];
    limits: { maxBytes: number };
  }>(`/admin/packages?locale=${encodeURIComponent(locale.value)}`);
  installed.value = r.packages;
  catalogs.value = r.catalogs;
  maxBytes.value = r.limits.maxBytes;
}

async function loadCatalog(refresh = false): Promise<void> {
  catalog.value = await http.get<CatalogListDto>(`/admin/catalog${refresh ? '?refresh=1' : ''}`);
}

async function run(fn: () => Promise<void>): Promise<void> {
  error.value = '';
  notice.value = '';
  busy.value = true;
  try {
    await fn();
  } catch (err) {
    error.value = errorMessage(err);
    if (err instanceof ApiError && err.details && typeof err.details === 'object') {
      const det = err.details as Partial<PackageReportDto> & { campaigns?: unknown };
      if ('errors' in det && Array.isArray(det.errors)) report.value = det as PackageReportDto;
    }
  } finally {
    busy.value = false;
  }
}

// Com catálogos configurados, a aba Instalados já mostra as atualizações.
onMounted(() =>
  run(async () => {
    await loadInstalled();
    if (catalogs.value.length) await loadCatalog();
  }),
);

const updates = computed(
  () =>
    new Map(
      (catalog.value?.items ?? [])
        .filter((i) => i.updateAvailable && i.latestCompatible)
        .map((i) => [`${i.kind}:${i.id}`, i]),
    ),
);

function openTab(next: Tab): void {
  tab.value = next;
  if (next === 'catalog' && !catalog.value) void run(() => loadCatalog());
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (catalog.value?.items ?? []).filter(
    (i) =>
      (!kindFilter.value || i.kind === kindFilter.value) &&
      (!q ||
        i.id.includes(q) ||
        text(i.name).toLowerCase().includes(q) ||
        i.tags.some((x) => x.toLowerCase().includes(q))),
  );
});

function ask(item: CatalogItemDto): void {
  if (!item.latestCompatible) return;
  confirming.value = { item, version: item.latestCompatible };
}

async function installFromCatalog(): Promise<void> {
  const c = confirming.value;
  if (!c) return;
  await run(async () => {
    const r = await http.post<{ report: PackageReportDto }>('/admin/packages', {
      catalogUrl: c.item.catalog.url,
      kind: c.item.kind,
      id: c.item.id,
      version: c.version,
    });
    report.value = r.report;
    confirming.value = null;
    notice.value = t('admin.installedOk', { id: c.item.id, version: c.version });
    await Promise.all([loadInstalled(), loadCatalog()]);
  });
}

function pick(e: Event): void {
  file.value = (e.target as HTMLInputElement).files?.[0] ?? null;
  report.value = null;
}

async function checkUpload(): Promise<void> {
  if (!file.value) return;
  const f = file.value;
  await run(async () => {
    const body = new FormData();
    body.append('file', f);
    report.value = (
      await http.post<{ report: PackageReportDto }>('/admin/packages/check', body)
    ).report;
  });
}

async function installUpload(): Promise<void> {
  if (!file.value) return;
  const f = file.value;
  await run(async () => {
    const body = new FormData();
    body.append('file', f);
    const r = await http.post<{ report: PackageReportDto }>('/admin/packages', body);
    report.value = r.report;
    notice.value = t('admin.installedOk', { id: r.report.id, version: r.report.version });
    file.value = null;
    await loadInstalled();
  });
}

async function remove(p: InstalledPackageDto): Promise<void> {
  const msg = p.bundledVersion
    ? t('admin.confirmRestore', { id: p.id, version: p.bundledVersion })
    : t('admin.confirmRemove', { id: p.id });
  if (!confirm(msg)) return;
  await run(async () => {
    try {
      await http.del(`/admin/packages/${p.kind}/${p.id}`);
    } catch (err) {
      // Módulo ativo em campanhas: a pessoa confirma de novo.
      if (err instanceof ApiError && err.status === 409 && p.kind === 'module') {
        const n = (err.details as { campaigns?: number } | undefined)?.campaigns ?? 0;
        if (!confirm(t('admin.forceRemove', { n }))) return;
        await http.del(`/admin/packages/${p.kind}/${p.id}?force=1`);
      } else throw err;
    }
    notice.value = t('admin.removedOk', { id: p.id });
    await loadInstalled();
    if (catalog.value) await loadCatalog();
  });
}

function statusClass(status: string): string {
  return status === 'ok' ? 'ok' : status === 'disabled' ? 'warn' : 'bad';
}
</script>

<template>
  <div class="stack admin">
    <h1>{{ t('admin.title') }}</h1>
    <p class="muted small">{{ t('admin.hint') }}</p>

    <div class="tabbar" role="tablist">
      <button
        v-for="x in ['installed', 'catalog', 'upload'] as const"
        :key="x"
        type="button"
        role="tab"
        :aria-selected="tab === x"
        :class="{ active: tab === x }"
        @click="openTab(x)"
      >
        {{ t(`admin.tabs.${x}`) }}
      </button>
    </div>

    <p v-if="error" class="status error" role="alert">{{ error }}</p>
    <p v-if="notice" class="status ok" role="status">{{ notice }}</p>

    <!-- Instalados -->
    <section v-if="tab === 'installed'" class="card stack">
      <ul class="list">
        <li v-for="p in installed" :key="`${p.kind}:${p.id}`" class="row wrap pkg">
          <span class="grow">
            <strong>{{ text(p.name) }}</strong>
            <span class="muted small mono"> {{ p.id }} {{ p.version }}</span>
            <span class="badge">{{ t(`admin.kinds.${p.kind}`) }}</span>
            <span class="badge" :class="statusClass(p.status)">{{
              t(`admin.status.${p.status}`, p.status)
            }}</span>
            <br />
            <span class="muted small">
              {{
                p.origin === 'installed' ? t('admin.origin.installed') : t('admin.origin.bundled')
              }}
              <template v-if="p.installed">
                ·
                {{
                  p.installed.source === 'upload'
                    ? t('admin.source.upload')
                    : t('admin.source.catalog')
                }}
                · {{ d(new Date(p.installed.installedAt), 'short') }}
                <template v-if="p.installed.installedBy"> · {{ p.installed.installedBy }}</template>
                <template v-if="p.bundledVersion">
                  · {{ t('admin.overBundled', { version: p.bundledVersion }) }}
                </template>
              </template>
              <template v-if="p.usedBy"> · {{ t('admin.usedBy', { n: p.usedBy }) }}</template>
            </span>
            <span v-for="e in p.errors" :key="e" class="small error-line">{{ e }}</span>
          </span>
          <button
            v-if="updates.get(`${p.kind}:${p.id}`)"
            type="button"
            class="small"
            :disabled="busy"
            @click="ask(updates.get(`${p.kind}:${p.id}`)!)"
          >
            {{
              t('admin.updateTo', {
                version: updates.get(`${p.kind}:${p.id}`)!.latestCompatible,
              })
            }}
          </button>
          <button
            v-if="p.origin === 'installed'"
            type="button"
            class="danger small"
            :disabled="busy"
            @click="remove(p)"
          >
            {{ p.bundledVersion ? t('admin.restore') : t('admin.remove') }}
          </button>
        </li>
      </ul>
    </section>

    <!-- Catálogo -->
    <section v-if="tab === 'catalog'" class="card stack">
      <p v-if="!catalogs.length" class="muted small">{{ t('admin.noCatalogs') }}</p>
      <template v-else>
        <div class="row wrap">
          <input v-model="query" class="grow" type="search" :placeholder="t('admin.search')" />
          <select v-model="kindFilter" :aria-label="t('admin.kind')">
            <option value="">{{ t('admin.allKinds') }}</option>
            <option v-for="k in PACKAGE_KINDS" :key="k" :value="k">
              {{ t(`admin.kinds.${k}`) }}
            </option>
          </select>
          <button
            type="button"
            class="secondary small"
            :disabled="busy"
            @click="run(() => loadCatalog(true))"
          >
            {{ t('admin.refresh') }}
          </button>
        </div>
        <p v-for="e in catalog?.errors ?? []" :key="e.url" class="status error small">
          {{ e.url }}: {{ e.error }}
        </p>
        <p v-if="catalog && !filtered.length" class="muted small">{{ t('admin.emptyCatalog') }}</p>
        <ul class="list">
          <li
            v-for="i in filtered"
            :key="`${i.catalog.url}:${i.kind}:${i.id}`"
            class="row wrap pkg"
          >
            <span class="grow">
              <strong>{{ text(i.name) }}</strong>
              <span class="muted small mono"> {{ i.id }}</span>
              <span class="badge">{{ t(`admin.kinds.${i.kind}`) }}</span>
              <span v-if="i.updateAvailable" class="badge warn">{{
                t('admin.updateAvailable')
              }}</span>
              <br />
              <span v-if="i.description" class="small">{{ text(i.description) }}<br /></span>
              <span class="muted small">
                {{ i.authors.join(', ') }} · {{ i.license }} · {{ i.catalog.name }}
                <template v-if="i.installedVersion">
                  · {{ t('admin.installedVersion', { version: i.installedVersion }) }}</template
                >
              </span>
              <span v-if="!i.latestCompatible" class="small error-line">
                {{ i.versions[0]?.reason }}
              </span>
            </span>
            <button
              v-if="i.latestCompatible && i.installedVersion !== i.latestCompatible"
              type="button"
              class="small"
              :disabled="busy"
              @click="ask(i)"
            >
              {{
                i.installedVersion
                  ? t('admin.updateTo', { version: i.latestCompatible })
                  : t('admin.install', { version: i.latestCompatible })
              }}
            </button>
            <span v-else-if="i.installedVersion" class="muted small">{{
              t('admin.upToDate')
            }}</span>
          </li>
        </ul>
      </template>
    </section>

    <!-- Enviar -->
    <section v-if="tab === 'upload'" class="card stack">
      <p class="muted small">{{ t('admin.uploadHint', { size: kb(maxBytes) }) }}</p>
      <div class="row wrap">
        <input
          type="file"
          accept=".zip,application/zip"
          :aria-label="t('admin.file')"
          @change="pick"
        />
        <button type="button" class="secondary" :disabled="!file || busy" @click="checkUpload">
          {{ t('admin.check') }}
        </button>
        <button
          type="button"
          :disabled="!file || busy || (report !== null && !report.ok)"
          @click="installUpload"
        >
          {{ t('admin.installUpload') }}
        </button>
      </div>
    </section>

    <!-- Relatório -->
    <section v-if="report && tab !== 'installed'" class="card-lite stack report" aria-live="polite">
      <p class="strong">
        {{ report.ok ? '✔' : '✘' }}
        {{
          report.id
            ? `${t(`admin.kinds.${report.kind}`)} ${report.id} ${report.version ?? ''}`
            : t('admin.package')
        }}
        <span class="muted small"
          >· {{ t('admin.files', { n: report.files }) }} · {{ kb(report.size) }}</span
        >
      </p>
      <p v-if="report.replaces" class="small">
        {{
          t('admin.replaces', {
            version: report.replaces.version ?? '?',
            origin: t(`admin.origin.${report.replaces.origin}`),
          })
        }}
      </p>
      <p v-if="report.capabilities.length" class="small">
        {{ t('admin.capabilities') }}:
        <span class="mono">{{ report.capabilities.join(', ') }}</span>
      </p>
      <ul v-if="report.errors.length" class="small errors">
        <li v-for="e in report.errors" :key="e">{{ e }}</li>
      </ul>
      <ul v-if="report.warnings.length" class="small warnings">
        <li v-for="w in report.warnings" :key="w">{{ w }}</li>
      </ul>
      <p v-if="report.sha256" class="muted small mono">sha256 {{ report.sha256 }}</p>
    </section>

    <!-- Confirmação de instalação pelo catálogo -->
    <div v-if="confirming" class="backdrop" @click.self="confirming = null">
      <div class="card stack dialog" role="dialog" aria-modal="true">
        <h2>
          {{
            confirming.item.installedVersion
              ? t('admin.confirmUpdateTitle')
              : t('admin.confirmInstallTitle')
          }}
        </h2>
        <p>
          <strong>{{ text(confirming.item.name) }}</strong>
          <span class="mono small"> {{ confirming.item.id }} {{ confirming.version }}</span>
        </p>
        <p class="small muted">
          {{ confirming.item.license }} · {{ confirming.item.authors.join(', ') }}
        </p>
        <template
          v-if="
            confirming.item.versions.find((v) => v.version === confirming!.version)?.capabilities
              .length
          "
        >
          <p class="small">{{ t('admin.capabilitiesHint') }}</p>
          <ul class="small mono">
            <li
              v-for="c in confirming.item.versions.find((v) => v.version === confirming!.version)!
                .capabilities"
              :key="c"
            >
              {{ c }}
            </li>
          </ul>
        </template>
        <p
          v-if="confirming.item.versions.find((v) => v.version === confirming!.version)?.changelog"
          class="small"
        >
          {{ confirming.item.versions.find((v) => v.version === confirming!.version)!.changelog }}
        </p>
        <div class="row">
          <button type="button" :disabled="busy" @click="installFromCatalog">
            {{ t('admin.confirm') }}
          </button>
          <button type="button" class="secondary" @click="confirming = null">
            {{ t('admin.cancel') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.admin {
  max-width: 860px;
  margin: 0 auto;
}
h1 {
  margin: 0;
}
.tabbar {
  display: flex;
  gap: 0.25rem;
  border-bottom: 1px solid var(--border);
}
.tabbar button {
  background: none;
  color: var(--muted);
  border: none;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  padding: 0.4rem 0.8rem;
}
.tabbar button.active {
  color: var(--fg);
  border-bottom-color: var(--accent);
}
.pkg {
  align-items: flex-start;
}
.badge {
  display: inline-block;
  margin-left: 0.4rem;
  padding: 0 0.4rem;
  border-radius: 999px;
  font-size: 0.75rem;
  border: 1px solid var(--border);
  color: var(--muted);
}
.badge.ok {
  color: var(--ok);
  border-color: currentColor;
}
.badge.warn {
  color: var(--warn, #e0a800);
  border-color: currentColor;
}
.badge.bad {
  color: var(--error);
  border-color: currentColor;
}
.error-line {
  display: block;
  color: var(--error);
}
.errors {
  color: var(--error);
  margin: 0;
}
.warnings {
  color: var(--warn, #e0a800);
  margin: 0;
}
.report p {
  margin: 0;
}
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 55%);
  display: grid;
  place-items: center;
  z-index: 50;
}
.dialog {
  width: min(480px, calc(100% - 2rem));
}
.dialog h2 {
  margin: 0;
}
strong + .mono {
  margin-inline: 0.4rem;
}
</style>
