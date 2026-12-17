import js from '@eslint/js';
import ts from 'typescript-eslint';
import vue from 'eslint-plugin-vue';
export default ts.config(
  { ignores: ['dist/**', 'node_modules/**', 'test-results/**', 'playwright-report/**', 'src/generated/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...vue.configs['flat/recommended'],
  { files: ['**/*.vue'], languageOptions: { parserOptions: { parser: ts.parser } } },
  { files: ['**/*.{ts,vue,js,mjs}'], languageOptions: { globals: { window:'readonly', atob:'readonly', Response:'readonly', HeadersInit:'readonly', document:'readonly', localStorage:'readonly', sessionStorage:'readonly', fetch:'readonly', console:'readonly', AbortController:'readonly', AbortSignal:'readonly', URL:'readonly', Headers:'readonly', RequestInit:'readonly', SVGSVGElement:'readonly', ResizeObserver:'readonly', ResizeObserverCallback:'readonly', ResizeObserverEntry:'readonly', HTMLElement:'readonly', HTMLDialogElement:'readonly', setTimeout:'readonly', clearTimeout:'readonly', setInterval:'readonly', clearInterval:'readonly', crypto:'readonly', process:'readonly' } }, rules: { 'vue/multi-word-component-names': 'off', 'vue/html-self-closing': 'off', 'vue/max-attributes-per-line': 'off', 'vue/singleline-html-element-content-newline': 'off', 'vue/html-indent': 'off', /* Prettier owns template whitespace. */ 'vue/html-closing-bracket-newline': 'off', 'vue/multiline-html-element-content-newline': 'off' } },
);
