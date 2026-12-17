<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import type { Point } from '../types';
const props = defineProps<{
  history: Point[];
}>();
const active = ref<string>('');
const svg = ref<SVGSVGElement | null>(null);
const width = ref(780);
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (!svg.value || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width) width.value = Math.max(280, entry.contentRect.width);
  });
  observer.observe(svg.value);
});
onUnmounted(() => observer?.disconnect());
const series = [
  { key: 'cpu' as const, label: 'CPU', color: '#5b8dff' },
  { key: 'ram' as const, label: 'RAM', color: '#2dc9ad' },
  { key: 'disk' as const, label: 'Disco', color: '#bb8aff' },
];
const x = (i: number) => 42 + (i / Math.max(props.history.length - 1, 1)) * (width.value - 70);
const y = (v: number) => 205 - Math.min(Math.max(v, 0), 100) * 1.8;
const segments = computed(() =>
  series.map((s) => {
    const groups: string[] = [];
    let group: string[] = [];
    props.history.forEach((p, i) => {
      const v = p[s.key];
      if (v === null || !Number.isFinite(v)) {
        if (group.length) groups.push(group.join(' '));
        group = [];
      } else {
        group.push(`${x(i)},${y(v)}`);
      }
    });
    if (group.length) groups.push(group.join(' '));
    return { ...s, groups };
  }),
);
function describe(point: Point, label: string, value: number) {
  return `${new Date(point.timestamp).toLocaleTimeString('pt-BR')}: ${label} ${value.toFixed(1)}%`;
}
</script>
<template>
  <figure class="metric-chart">
    <svg ref="svg" :viewBox="`0 0 ${width} 250`" role="img" aria-labelledby="chart-title chart-description">
      <title id="chart-title">Histórico de CPU, RAM e disco</title>
      <desc id="chart-description">
        Percentual observado por instante. Lacunas representam dados indisponíveis. Use Tab nos pontos para
        ler os valores.
      </desc>
      <g v-for="tick in [0, 25, 50, 75, 100]" :key="tick">
        <line x1="42" :x2="width - 28" :y1="y(tick)" :y2="y(tick)" class="chart-grid" />
        <text x="2" :y="y(tick) + 4" class="chart-axis">{{ tick }}%</text>
      </g>
      <g v-for="s in segments" :key="s.key">
        <polyline
          v-for="(line, index) in s.groups"
          :key="index"
          :points="line"
          fill="none"
          :stroke="s.color"
          stroke-width="2.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="chart-line"
        />
        <template v-for="(point, i) in history" :key="i">
          <circle
            v-if="point[s.key] !== null"
            :cx="x(i)"
            :cy="y(point[s.key]!)"
            r="4"
            :fill="s.color"
            tabindex="0"
            :aria-label="describe(point, s.label, point[s.key]!)"
            @focus="active = describe(point, s.label, point[s.key]!)"
            @mouseenter="active = describe(point, s.label, point[s.key]!)"
          >
            <title>{{ describe(point, s.label, point[s.key]!) }}</title>
          </circle>
        </template>
      </g>
      <text v-if="history[0]" x="42" y="237" class="chart-axis">
        {{ new Date(history[0].timestamp).toLocaleTimeString('pt-BR') }}
      </text>
      <text v-if="history.length" :x="width - 28" y="237" text-anchor="end" class="chart-axis">
        {{ new Date(history[history.length - 1].timestamp).toLocaleTimeString('pt-BR') }}
      </text>
    </svg>
    <figcaption>
      <span class="chart-legend"
        ><span v-for="s in series" :key="s.key"
          ><i :style="{ background: s.color }"></i>{{ s.label }}</span
        ></span
      ><span aria-live="polite">{{ active || 'Passe o cursor ou use Tab nos pontos' }}</span>
    </figcaption>
  </figure>
</template>
