<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChatMessageDto } from '@vttrpg/shared';
import { parseChatCommand } from '../../game/chat-command.js';
import { useTableStore } from '../../stores/table.js';

const { t, d } = useI18n();
const table = useTableStore();

const input = ref('');
const error = ref('');
const busy = ref(false);
const log = ref<HTMLElement | null>(null);

const nameOf = (id: number) => table.members.find((m) => m.userId === id)?.displayName ?? `#${id}`;
const recipientsText = (m: ChatMessageDto) =>
  t('game.chat.whisperTo', { names: m.recipients.map(nameOf).join(', ') });
const others = computed(() => table.members.filter((m) => m.userId !== table.me?.userId));

// Mantém rolado para baixo quando chega mensagem nova (se já estava no fim).
watch(
  () => table.messages.length,
  async () => {
    const el = log.value;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    await nextTick();
    if (atBottom) el.scrollTop = el.scrollHeight;
  },
);
watch(log, (el) => {
  if (el) el.scrollTop = el.scrollHeight;
});

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const sent = input.value;
  const cmd = parseChatCommand(sent, others.value, table.rollVisibility);
  if (cmd.kind === 'error') {
    if (cmd.reason === 'unknownRecipient')
      error.value = t('game.chat.unknownRecipient', { name: cmd.name });
    return;
  }
  busy.value = true;
  try {
    if (cmd.kind === 'roll') await table.roll(cmd.expression, cmd.visibility, cmd.label);
    else if (cmd.kind === 'whisper') await table.sendChat(cmd.text, cmd.recipients);
    else await table.sendChat(cmd.text);
    // Só limpa se ninguém digitou outra coisa enquanto enviava.
    if (input.value === sent) input.value = '';
    await nextTick();
    if (log.value) log.value.scrollTop = log.value.scrollHeight;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

// Dano e cura a partir de uma rolagem (RN-066): aplicam no token selecionado.
const target = computed(() => table.selectedToken);
const canHurt = computed(() => !!target.value && table.canDamage(target.value, 'damage'));
const canHeal = computed(() => !!target.value && table.canDamage(target.value, 'healing'));
const anyApply = computed(
  () => !table.readOnly && table.tokens.some((tk) => table.canDamage(tk, 'damage')),
);

async function apply(m: ChatMessageDto, kind: 'damage' | 'healing', half = false) {
  const tk = target.value;
  if (!m.roll) return;
  if (!tk) {
    table.flash(t('game.chat.selectToken'));
    return;
  }
  try {
    await table.applyDamage([tk.id], Math.max(0, m.roll.total), kind, half);
  } catch (err) {
    table.flash(err instanceof Error ? err.message : String(err));
  }
}

function tagOf(m: ChatMessageDto): string | null {
  if (m.visibility === 'gm') return t('game.chat.privateTag');
  if (m.visibility === 'blind') return t('game.chat.blindTag');
  if (m.visibility === 'whisper') return t('game.chat.whisperTag');
  return null;
}
</script>

<template>
  <div class="chat">
    <div ref="log" class="log" aria-live="polite">
      <button
        v-if="!table.historyExhausted && table.messages.length"
        type="button"
        class="link small more"
        @click="table.loadOlderMessages()"
      >
        {{ t('game.chat.loadMore') }}
      </button>
      <article
        v-for="m in table.messages"
        :key="m.id"
        class="msg"
        :class="[`vis-${m.visibility}`, { mine: m.authorId === table.me?.userId }]"
      >
        <header class="meta">
          <strong>{{ m.authorName }}</strong>
          <span v-if="tagOf(m)" class="tag">{{ tagOf(m) }}</span>
          <span v-if="m.visibility === 'whisper'" class="muted small">{{ recipientsText(m) }}</span>
          <time class="muted small" :datetime="m.createdAt">{{
            d(new Date(m.createdAt), 'time')
          }}</time>
        </header>
        <template v-if="m.kind === 'roll'">
          <div v-if="m.text" class="label">{{ m.text }}</div>
          <p v-if="m.redacted || !m.roll" class="muted">{{ t('game.chat.blindRoll') }}</p>
          <div v-else class="roll">
            <span class="mono small">{{ m.roll.expression }}</span>
            <span class="mono small breakdown">{{ m.roll.rendered }}</span>
            <span class="total">{{ m.roll.total }}</span>
          </div>
          <div v-if="m.roll && anyApply" class="apply">
            <button
              type="button"
              class="small"
              :disabled="!canHurt"
              :title="t('game.chat.applyHint', { n: m.roll.total })"
              @click="apply(m, 'damage')"
            >
              {{ t('game.chat.damage') }}
            </button>
            <button
              type="button"
              class="small"
              :disabled="!canHurt"
              :title="t('game.chat.applyHint', { n: Math.floor(m.roll.total / 2) })"
              @click="apply(m, 'damage', true)"
            >
              {{ t('game.chat.half') }}
            </button>
            <button
              type="button"
              class="small"
              :disabled="!canHeal"
              :title="t('game.chat.applyHint', { n: m.roll.total })"
              @click="apply(m, 'healing')"
            >
              {{ t('game.chat.healing') }}
            </button>
          </div>
        </template>
        <p v-else class="text">{{ m.text }}</p>
      </article>
    </div>

    <form class="compose" @submit.prevent="submit">
      <div class="row">
        <label class="small muted grow">
          {{ t('game.chat.rollVisibility') }}
          <select v-model="table.rollVisibility" :disabled="table.readOnly">
            <option value="public">{{ t('game.chat.visibility.public') }}</option>
            <option value="gm">{{ t('game.chat.visibility.gm') }}</option>
            <option value="blind">{{ t('game.chat.visibility.blind') }}</option>
          </select>
        </label>
      </div>
      <p v-if="error" class="status error small" role="alert">{{ error }}</p>
      <div class="row">
        <input
          v-model="input"
          class="grow"
          :placeholder="t('game.chat.placeholder')"
          :disabled="table.readOnly || !table.connected"
          maxlength="2000"
          :aria-label="t('game.chat.placeholder')"
        />
        <button type="submit" :disabled="busy || table.readOnly || !table.connected">
          {{ t('game.chat.send') }}
        </button>
      </div>
      <p class="muted small help">{{ t('game.chat.help') }}</p>
    </form>
  </div>
</template>

<style scoped>
.apply {
  display: flex;
  gap: 0.25rem;
  margin-top: 0.3rem;
}
.apply button {
  padding: 0.1rem 0.5rem;
  font-size: 0.75rem;
}
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.log {
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.more {
  align-self: center;
}
.msg {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.4rem 0.6rem;
  background: var(--bg);
}
.msg.vis-gm,
.msg.vis-blind {
  border-style: dashed;
}
.msg.vis-whisper {
  border-color: #8b5cf6;
}
.meta {
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  flex-wrap: wrap;
}
.meta time {
  margin-left: auto;
}
.tag {
  font-size: 0.7rem;
  padding: 0 0.35rem;
  border-radius: 4px;
  background: var(--border);
}
.text {
  margin: 0.15rem 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.label {
  font-weight: 600;
  margin-top: 0.15rem;
}
.roll {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0 0.5rem;
  margin-top: 0.2rem;
}
.breakdown {
  grid-column: 1;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.total {
  grid-column: 2;
  grid-row: 1 / span 2;
  font-size: 1.6rem;
  font-weight: 700;
  color: var(--accent);
}
.compose {
  border-top: 1px solid var(--border);
  padding: 0.5rem 0.75rem;
  display: grid;
  gap: 0.35rem;
}
.compose label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.help {
  margin: 0;
}
</style>
