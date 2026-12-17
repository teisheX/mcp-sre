import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { monitor } from './monitor';
beforeEach(() => {
  monitor.reset();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  monitor.reset();
  vi.unstubAllGlobals();
});
it('marks retained data stale immediately after failure and clears the error on recovery', async () => {
  const snapshot = { collectedAt: new Date().toISOString(), freshnessWindowMs: 40000 };
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(snapshot)));
  await monitor.refresh();
  expect(monitor.stale.value).toBe(false);
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('connection refused'));
  await monitor.refresh();
  expect(monitor.snapshot.value).toEqual(snapshot);
  expect(monitor.error.value).toBe('Não foi possível conectar à API.');
  expect(monitor.stale.value).toBe(true);
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(snapshot)));
  await monitor.refresh();
  expect(monitor.error.value).toBe('');
  expect(monitor.stale.value).toBe(false);
});
