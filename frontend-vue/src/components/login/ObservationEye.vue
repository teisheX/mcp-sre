<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
const props = defineProps<{ privacy: boolean }>();
const host = ref<HTMLElement>();
let active = true;
let scene: { refresh: () => void; dispose: () => void } | undefined;
onMounted(async () => {
  try {
    const { createEye } = await import('./eye-scene');
    if (active && host.value) scene = createEye(host.value, () => props.privacy);
  } catch {
    // Decorative enhancement only: the SVG remains available without WebGL.
    if (host.value) host.value.dataset.scene = 'fallback';
  }
});
watch(
  () => props.privacy,
  () => scene?.refresh(),
);
onBeforeUnmount(() => {
  active = false;
  scene?.dispose();
});
</script>
<template>
  <div
    ref="host"
    class="observation-eye"
    :class="{ 'is-private': privacy }"
    aria-hidden="true"
    data-scene="fallback"
  >
    <svg class="eye-fallback" viewBox="0 0 800 480" fill="none" focusable="false">
      <defs>
        <radialGradient id="iris-fill">
          <stop stop-color="#020a14" offset=".28" />
          <stop stop-color="#21647f" offset=".32" />
          <stop stop-color="#07182b" offset="1" />
        </radialGradient>
        <linearGradient id="lid-stroke" x2="0" y2="1">
          <stop stop-color="#81d5e4" />
          <stop offset="1" stop-color="#1d476e" />
        </linearGradient>
      </defs>
      <g class="fallback-assembly">
        <ellipse cx="400" cy="240" rx="234" ry="134" stroke="#24445f" transform="rotate(-18 400 240)" />
        <path
          d="M120 240Q400 18 680 240Q400 462 120 240Z"
          fill="#061222"
          stroke="url(#lid-stroke)"
          stroke-width="3"
        />
        <circle cx="400" cy="240" r="112" fill="url(#iris-fill)" stroke="#326c8f" />
        <circle
          v-for="r in [48, 58, 70, 83, 96, 107]"
          :key="r"
          cx="400"
          cy="240"
          :r="r"
          stroke="#5dc5df"
          stroke-opacity=".5"
        />
        <path
          v-for="i in 60"
          :key="i"
          d="M400 143V175"
          stroke="#77d4e6"
          stroke-opacity=".35"
          :transform="`rotate(${i * 6} 400 240)`"
        />
        <circle cx="400" cy="240" r="40" fill="#020711" stroke="#94e4ef" stroke-width="2" />
        <ellipse cx="386" cy="223" rx="9" ry="3" fill="#b9eff3" />
      </g>
    </svg>
  </div>
</template>
<style scoped>
.observation-eye {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.observation-eye :deep(canvas),
.eye-fallback {
  width: 100%;
  height: 100%;
  display: block;
  position: absolute;
  inset: 0;
}
.observation-eye :deep(canvas),
.eye-fallback {
  transition: opacity 0.7s ease;
}
.observation-eye[data-scene='webgl'] .eye-fallback {
  opacity: 0;
}
.observation-eye[data-scene='fallback'] :deep(canvas) {
  opacity: 0;
}
.fallback-assembly {
  transform-origin: 400px 240px;
  transition: transform 0.7s ease;
}
.is-private .fallback-assembly {
  transform: scaleY(0.055);
}
@media (prefers-reduced-motion: reduce) {
  .fallback-assembly,
  .observation-eye :deep(canvas),
  .eye-fallback {
    transition: none;
  }
}
</style>
