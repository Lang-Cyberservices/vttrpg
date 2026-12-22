<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ModuleInfoDto, ModuleLogLine, ModuleSettings } from '@vttrpg/shared';
import { useModulesStore } from '../../stores/modules.js';
import { useTableStore } from '../../stores/table.js';

const { t, d } = useI18n();
const table = useTableStore();
const modules = useModulesStore();

const error = ref('');
const busy = ref(false);
/** Módulo com o diálogo de aprovação aberto. */
const approving = ref<string | null>(null);
const configuring = ref<string | null>(null);
const draft = ref<Record<string, string | number | boolean>>({});
const logsFor = ref<string | null>(null);
const logLines = ref<ModuleLogLine[]>([]);

const rows = computed(() =>
  modules.list.installed.map((m) => ({
    info: m,
    state: modules.list.campaign.find((c) => c.moduleId === m.id) ?? null,
  })),
);

async function run(fn: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function approve(m: ModuleInfoDto): void {
  void run(async () => {
    await modules.enable(
      m.id,
      m.capabilities.map((c) => c.id),
    );
    approving.value = null;
  });
}

function configure(m: ModuleInfoDto, current: ModuleSettings): void {
  configuring.value = configuring.value === m.id ? null : m.id;
  draft.value = Object.fromEntries(
    m.settings.map((s) => [
      s.key,
      (current[s.key] ?? s.default ?? (s.type === 'boolean' ? false : '')) as
        string | number | boolean,
    ]),
  );
}

function saveSettings(m: ModuleInfoDto): void {
  void run(async () => {
    await modules.saveSettings(m.id, draft.value);
    configuring.value = null;
  });
}

function showLogs(id: string): void {
  if (logsFor.value === id) {
    logsFor.value = null;
    return;
  }
  void run(async () => {
    logLines.value = await modules.logs(id);
    logsFor.value = id;
  });
}

const statusClass = (s: string) => (s === 'ok' ? 'ok' : 'error');
</script>

<template>
  <div class="modules">
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>

    <section class="card-lite stack">
      <h3>{{ t('game.modules.macroSettings') }}</h3>
      <label class="inline-check small">
        <input
          type="checkbox"
          :checked="modules.allowPlayerScripts"
          :disabled="table.readOnly"
          @change="
            run(() => modules.setAllowPlayerScripts(($event.target as HTMLInputElement).checked))
          "
        />
        {{ t('game.modules.allowPlayerScripts') }}
      </label>
    </section>

    <p v-if="!rows.length" class="muted small">{{ t('game.modules.none') }}</p>

    <ul class="list">
      <li v-for="{ info: m, state } in rows" :key="m.id" class="mod">
        <div class="row">
          <strong class="grow">{{ m.name }}</strong>
          <span class="muted small">{{ m.version }}</span>
        </div>
        <p class="muted small">
          {{ m.kinds.map((k) => t(`game.modules.kinds.${k}`)).join(' · ') }}
          <template v-if="m.authors.length"> · {{ m.authors.join(', ') }}</template>
          <template v-if="m.license"> · {{ m.license }}</template>
        </p>
        <p v-if="m.description" class="small">{{ m.description }}</p>
        <p v-if="m.status !== 'ok'" class="small status" :class="statusClass(m.status)">
          {{ t(`game.modules.status.${m.status}`) }}: {{ m.errors.join('; ') }}
        </p>
        <p v-if="state?.enabled && state.paused" class="small status error">
          {{ t('game.modules.paused') }}: {{ state.paused }}
        </p>
        <p v-else-if="state?.enabled" class="small status ok">{{ t('game.modules.running') }}</p>

        <div v-if="!table.readOnly" class="row wrap actions">
          <button
            v-if="m.status === 'ok' && (!state?.enabled || state.paused)"
            type="button"
            class="small"
            :disabled="busy"
            @click="approving = approving === m.id ? null : m.id"
          >
            {{ state?.enabled ? t('game.modules.reapprove') : t('game.modules.enable') }}
          </button>
          <button
            v-if="state?.enabled"
            type="button"
            class="danger small"
            :disabled="busy"
            @click="run(() => modules.disable(m.id))"
          >
            {{ t('game.modules.disable') }}
          </button>
          <button
            v-if="state?.enabled && m.settings.length"
            type="button"
            class="secondary small"
            @click="configure(m, state.settings)"
          >
            {{ t('game.modules.settings') }}
          </button>
          <button
            v-if="state?.enabled"
            type="button"
            class="secondary small"
            @click="showLogs(m.id)"
          >
            {{ t('game.modules.logs') }}
          </button>
        </div>

        <!-- Aprovação das capacidades (RN-114). -->
        <div v-if="approving === m.id" class="card-lite stack approve" role="dialog">
          <p class="small strong">{{ t('game.modules.approveTitle', { name: m.name }) }}</p>
          <ul v-if="m.capabilities.length" class="caps">
            <li v-for="c in m.capabilities" :key="c.id" class="small">
              <strong>{{ t(`game.modules.caps.${c.id}`) }}</strong>
              <span class="muted mono"> ({{ c.id }})</span>
              <br />
              <span>{{ c.reason }}</span>
              <span v-if="c.hosts" class="muted mono"><br />{{ c.hosts.join(', ') }}</span>
            </li>
          </ul>
          <p v-else class="muted small">{{ t('game.modules.noCaps') }}</p>
          <p v-if="m.dependencies.length" class="muted small">
            {{ t('game.modules.dependsOn') }}:
            {{ m.dependencies.map((x) => `${x.id} ${x.version}`).join(', ') }}
          </p>
          <div class="row">
            <button type="button" class="small" :disabled="busy" @click="approve(m)">
              {{ t('game.modules.approve') }}
            </button>
            <button type="button" class="secondary small" @click="approving = null">
              {{ t('common.cancel') }}
            </button>
          </div>
        </div>

        <form v-if="configuring === m.id" class="card-lite stack" @submit.prevent="saveSettings(m)">
          <label
            v-for="s in m.settings"
            :key="s.key"
            :class="{ 'inline-check': s.type === 'boolean' }"
          >
            <template v-if="s.type === 'boolean'">
              <input v-model="draft[s.key]" type="checkbox" />
              {{ s.label }}
            </template>
            <template v-else>
              {{ s.label }}
              <input v-if="s.type === 'number'" v-model.number="draft[s.key]" type="number" />
              <input
                v-else
                v-model="draft[s.key]"
                :type="s.type === 'url' ? 'url' : 'text'"
                :placeholder="s.hint ?? ''"
              />
              <span v-if="s.hint" class="muted small">{{ s.hint }}</span>
            </template>
          </label>
          <div class="row">
            <button type="submit" class="small" :disabled="busy">{{ t('common.save') }}</button>
            <button type="button" class="secondary small" @click="configuring = null">
              {{ t('common.cancel') }}
            </button>
          </div>
        </form>

        <div v-if="logsFor === m.id" class="card-lite logs">
          <p v-if="!logLines.length" class="muted small">{{ t('game.modules.noLogs') }}</p>
          <p
            v-for="(l, i) in logLines"
            :key="i"
            class="small mono line"
            :class="{ error: l.level === 'error', warn: l.level === 'warn' }"
          >
            <span class="muted">{{ d(new Date(l.at), 'time') }}</span> {{ l.message }}
          </p>
        </div>
      </li>
    </ul>
    <p class="muted small">{{ t('game.modules.installHint') }}</p>
  </div>
</template>

<style scoped>
.modules {
  display: grid;
  gap: 0.6rem;
  padding: 0.5rem 0.9rem 1rem;
}
h3 {
  margin: 0;
  font-size: 0.95rem;
}
.mod {
  display: grid;
  gap: 0.3rem;
}
.mod p {
  margin: 0;
}
.actions {
  gap: 0.35rem;
}
.caps {
  margin: 0;
  padding-left: 1rem;
  display: grid;
  gap: 0.35rem;
}
.logs {
  max-height: 220px;
  overflow-y: auto;
  display: grid;
  gap: 0.2rem;
}
.line {
  margin: 0;
  overflow-wrap: anywhere;
}
.line.error {
  color: var(--error);
}
.line.warn {
  color: #d29922;
}
</style>
