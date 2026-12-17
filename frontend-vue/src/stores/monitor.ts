import { ref, computed } from 'vue';
import { request, errorMessage } from '../api';
import type { Snapshot } from '../types';
const snapshot = ref<Snapshot | null>(null),
  loading = ref(false),
  error = ref(''),
  clock = ref(Date.now());
let flight: Promise<void> | null = null;
const stale = computed(
  () =>
    !!snapshot.value &&
    (!!error.value ||
      (!!snapshot.value.collectedAt &&
        clock.value - new Date(snapshot.value.collectedAt).getTime() >
          (snapshot.value.freshnessWindowMs ?? 40000))),
);
async function refresh() {
  if (flight) return flight;
  flight = (async () => {
    loading.value = true;
    try {
      snapshot.value = await request<Snapshot>('/api/snapshot');
      error.value = '';
    } catch (e) {
      error.value = errorMessage(e);
    } finally {
      loading.value = false;
      clock.value = Date.now();
      flight = null;
    }
  })();
  return flight;
}
function reset() {
  snapshot.value = null;
  error.value = '';
}
export const monitor = { snapshot, loading, error, stale, clock, refresh, reset };
