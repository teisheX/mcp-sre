import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import Prometheus from './Prometheus.vue';
import type { PrometheusSnapshot } from '../types';
beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => vi.unstubAllGlobals());
it('hides previous targets after a failed refresh instead of displaying stale or fabricated data', async () => {
  const snapshot: PrometheusSnapshot = {
    metrics: null,
    targets: [{ job: 'old-target', instance: 'fixture:9100', health: 'up', lastError: '', lastScrape: '' }],
    alerts: [],
    rules: [],
    updatedAt: new Date().toISOString(),
    errors: [],
    quality: 'available',
  };
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ snapshot })));
  const page = mount(Prometheus);
  try {
    await flushPromises();
    expect(page.get('section').attributes('aria-label')).toBe('Prometheus');
    expect(page.get('table').text()).toContain('old-target');
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('connection refused'));
    await page.get('.page-heading button').trigger('click');
    await flushPromises();
    expect(page.get('[role="alert"]').text()).toContain('Não foi possível conectar à API.');
    expect(page.find('table').exists()).toBe(false);
    expect(page.text()).not.toContain('old-target');
    expect(page.text()).not.toContain('Nenhum target configurado');
  } finally {
    page.unmount();
  }
});
