import { defineStore } from 'pinia';
import { ref } from 'vue';
import { HealthResponseSchema, type HealthResponse } from '@vttrpg/shared';

export const useHealthStore = defineStore('health', () => {
  const data = ref<HealthResponse | null>(null);
  const loading = ref(false);
  const unreachable = ref(false);

  async function refresh(): Promise<void> {
    loading.value = true;
    unreachable.value = false;
    try {
      const res = await fetch('/api/health');
      // 503 também traz o corpo com o detalhe de cada dependência.
      data.value = HealthResponseSchema.parse(await res.json());
    } catch {
      data.value = null;
      unreachable.value = true;
    } finally {
      loading.value = false;
    }
  }

  return { data, loading, unreachable, refresh };
});
