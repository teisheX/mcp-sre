import { ref } from 'vue';
const stored = localStorage.getItem('sre-theme');
const theme = ref<'dark' | 'light'>(
  stored === 'light'
    ? 'light'
    : stored === 'dark'
      ? 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light',
);
function apply() {
  document.documentElement.dataset.theme = theme.value;
  document.documentElement.dataset.bsTheme = theme.value;
  localStorage.setItem('sre-theme', theme.value);
}
function toggle() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  apply();
}
const toasts = ref<
  Array<{
    id: number;
    text: string;
    kind: 'success' | 'error' | 'info';
  }>
>([]);
let counter = 0;
function notify(text: string, kind: 'success' | 'error' | 'info' = 'info') {
  const id = ++counter;
  toasts.value.push({ id, text, kind });
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }, 8000);
}
function dismiss(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}
export const ui = { theme, apply, toggle, toasts, notify, dismiss };
