import { describe, it, expect, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import DataState from './DataState.vue';
import MetricsChart from './MetricsChart.vue';
import StatusBadge from './StatusBadge.vue';
import type { Point } from '../types';
describe('operational states', () => {
  it('shows loading, empty and unavailable as different states', () => {
    expect(mount(DataState, { props: { loading: true } }).attributes('role')).toBe('status');
    expect(mount(DataState, { props: { empty: true, label: 'Sem incidentes' } }).text()).toContain(
      'Sem incidentes',
    );
    const failure = mount(DataState, { props: { error: 'API indisponível' } });
    expect(failure.attributes('role')).toBe('alert');
    expect(failure.find('button').text()).toContain('Tentar novamente');
  });
  it('keeps a valid zero in chart without rendering missing points as zero', () => {
    const points = [
      { cpu: 0, ram: null, disk: 50, time: '00:00', timestamp: '2026-01-01T00:00:00Z' },
    ] as Point[];
    const chart = mount(MetricsChart, { props: { history: points } });
    expect(chart.findAll('circle')).toHaveLength(2);
    expect(chart.text()).toContain('CPU 0.0%');
    expect(chart.find('svg').attributes('role')).toBe('img');
  });
  it('fits chart coordinates to the measured mobile width without shrinking axis text', async () => {
    let resized: ResizeObserverCallback | undefined;
    const disconnected = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resized = callback;
        }
        observe() {}
        disconnect = disconnected;
      },
    );
    const chart = mount(MetricsChart, { props: { history: [] } });
    try {
      resized?.([{ contentRect: { width: 320 } } as ResizeObserverEntry], {} as ResizeObserver);
      await nextTick();
      expect(chart.get('svg').attributes('viewBox')).toBe('0 0 320 250');
      expect(chart.get('line').attributes('x2')).toBe('292');
    } finally {
      chart.unmount();
      vi.unstubAllGlobals();
    }
    expect(disconnected).toHaveBeenCalledOnce();
  });
  it('labels unknown and simulation explicitly', () => {
    expect(mount(StatusBadge, { props: { value: 'unavailable' } }).text()).toContain('Indisponível');
    expect(mount(StatusBadge, { props: { value: 'simulated' } }).text()).toContain('Simulação');
  });
});
