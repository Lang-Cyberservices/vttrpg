/**
 * Módulos e macros da mesa (M7). Usa a conexão da mesa (`table.request`) e
 * repassa aos painéis dos módulos (iframes) os eventos que este cliente já
 * recebeu, como ele os recebeu.
 */
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import {
  diceOf,
  type ActiveModuleDto,
  type ChatMessageDto,
  type CreateMacroInput,
  type MacroDto,
  type ModuleListDto,
  type ModuleLogLine,
  type ModuleSettings,
  type RunMacroResultDto,
} from '@vttrpg/shared';
import { i18n } from '../i18n/index.js';
import { useTableStore } from './table.js';

/** Drag de macro (da janela de macros para um atalho da barra). */
export const MACRO_DRAG_TYPE = 'application/x-vtt-macro';

/** Evento para os painéis: nome do evento público e dados já projetados. */
export interface PanelEvent {
  name: string;
  data: unknown;
  /** Só para os painéis deste módulo (`store.changed`). */
  moduleId?: string;
}

export const useModulesStore = defineStore('modules', () => {
  const table = useTableStore();

  const list = ref<ModuleListDto>({ installed: [], campaign: [], active: [] });
  const macros = ref<MacroDto[]>([]);
  const slots = ref<(number | null)[]>(Array.from({ length: 10 }, () => null));
  const allowPlayerScripts = ref(false);
  /** Macros abertas no editor (janela única). */
  const editorOpen = ref(false);
  const editing = ref<number | 'new' | null>(null);

  const panelListeners = new Set<(e: PanelEvent) => void>();
  function onPanelEvent(fn: (e: PanelEvent) => void): () => void {
    panelListeners.add(fn);
    return () => panelListeners.delete(fn);
  }
  const fire = (e: PanelEvent) => {
    for (const fn of panelListeners) fn(e);
  };

  const locale = () => String(i18n.global.locale.value);

  const active = computed<ActiveModuleDto[]>(() => list.value.active);
  const panels = computed(() =>
    active.value.flatMap((m) =>
      m.panels.map((p) => ({ key: `mod:${m.id}:${p.id}`, module: m, panel: p })),
    ),
  );
  const macrosById = computed(() => new Map(macros.value.map((m) => [m.id, m])));

  function chatEvent(m: ChatMessageDto): PanelEvent {
    if (m.kind === 'roll') {
      return {
        name: 'roll.made',
        data: {
          messageId: m.id,
          authorId: m.authorId,
          authorName: m.authorName,
          label: m.text,
          expression: m.roll?.expression ?? null,
          total: m.roll?.total ?? null,
          dice: m.roll ? diceOf(m.roll) : [],
          visibility: m.visibility,
          redacted: m.redacted,
        },
      };
    }
    return {
      name: 'chat.message',
      data: {
        messageId: m.id,
        authorId: m.authorId,
        authorName: m.authorName,
        text: m.text ?? '',
        visibility: m.visibility,
      },
    };
  }

  watch(
    () => table.socket,
    (s) => {
      list.value = { installed: [], campaign: [], active: [] };
      macros.value = [];
      if (!s) return;
      s.on('modules:changed', () => void loadModules().catch(() => undefined));
      // Pacotes instalados ou removidos pela administração (M8).
      s.on('packages:changed', () => void loadModules().catch(() => undefined));
      s.on('module:store', (p) =>
        fire({ name: 'store.changed', data: { key: p.key }, moduleId: p.moduleId }),
      );
      s.on('macros:changed', () => void loadMacros().catch(() => undefined));
      s.on('chat:message', (p) => fire(chatEvent(p.message)));
    },
  );
  watch(
    () => table.campaign,
    (c) => {
      if (c) {
        void loadModules().catch(() => undefined);
        void loadMacros().catch(() => undefined);
      }
    },
  );
  // Papel mudou (jogador promovido a mestre): a lista muda.
  watch(
    () => table.me?.role,
    (r, old) => {
      if (r && old && r !== old) void loadModules().catch(() => undefined);
    },
  );

  // ---------- Módulos ----------

  async function loadModules(): Promise<void> {
    list.value = await table.request<ModuleListDto>('module:list', { locale: locale() });
  }
  async function enable(moduleId: string, granted: string[]): Promise<void> {
    list.value = await table.request<ModuleListDto>('module:enable', {
      moduleId,
      granted,
      locale: locale(),
    });
  }
  async function disable(moduleId: string): Promise<void> {
    list.value = await table.request<ModuleListDto>('module:disable', {
      moduleId,
      locale: locale(),
    });
  }
  async function saveSettings(moduleId: string, settings: ModuleSettings): Promise<void> {
    await table.request('module:settings', { moduleId, settings });
    await loadModules();
  }
  function logs(moduleId: string): Promise<ModuleLogLine[]> {
    return table.request<ModuleLogLine[]>('module:logs', { moduleId });
  }

  // ---------- Macros ----------

  async function loadMacros(): Promise<void> {
    const res = await table.request<{
      macros: MacroDto[];
      slots: (number | null)[];
      allowPlayerScripts: boolean;
    }>('macro:list');
    macros.value = res.macros;
    slots.value = res.slots;
    allowPlayerScripts.value = res.allowPlayerScripts;
  }
  async function createMacro(input: CreateMacroInput): Promise<MacroDto> {
    const m = await table.request<MacroDto>('macro:create', input);
    await loadMacros();
    return m;
  }
  async function updateMacro(
    id: number,
    version: number,
    patch: Partial<CreateMacroInput>,
  ): Promise<MacroDto> {
    const m = await table.request<MacroDto>('macro:update', { id, version, patch });
    await loadMacros();
    return m;
  }
  async function deleteMacro(id: number): Promise<void> {
    await table.request('macro:delete', { id });
    await loadMacros();
  }
  async function setSlot(slot: number, macroId: number | null): Promise<void> {
    await table.request('macro:slot', { slot, macroId });
    await loadMacros();
  }
  async function setAllowPlayerScripts(value: boolean): Promise<void> {
    await table.request('macro:settings', { allowPlayerScripts: value });
    allowPlayerScripts.value = value;
  }
  /** Roda no token selecionado (contexto da macro, RN-101). */
  function runMacro(id: number): Promise<RunMacroResultDto> {
    const tokenId = table.selectedTokenId ?? undefined;
    return table.request<RunMacroResultDto>('macro:run', { id, tokenId, locale: locale() });
  }
  function openEditor(target: number | 'new' | null = null): void {
    editorOpen.value = true;
    editing.value = target;
  }

  return {
    list,
    active,
    panels,
    macros,
    macrosById,
    slots,
    allowPlayerScripts,
    editorOpen,
    editing,
    onPanelEvent,
    loadModules,
    enable,
    disable,
    saveSettings,
    logs,
    loadMacros,
    createMacro,
    updateMacro,
    deleteMacro,
    setSlot,
    setAllowPlayerScripts,
    runMacro,
    openEditor,
  };
});
