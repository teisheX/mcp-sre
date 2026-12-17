import { readFile, readdir } from 'node:fs/promises';
const assets = new URL('../dist/assets/', import.meta.url);
const files = (await readdir(assets)).filter((name) => name.endsWith('.css'));
if (!files.length) throw new Error('Build CSS output missing.');
let bootstrapLayer = false;
for (const file of files) {
  const css = await readFile(new URL(file, assets), 'utf8');
  if (/@charset\b/i.test(css)) throw new Error('Unexpected encoding directive in bundled CSS.');
  bootstrapLayer ||= /@layer\s+bootstrap\s*\{/.test(css);
}
if (!bootstrapLayer) throw new Error('Bootstrap cascade layer missing.');
console.log('PASS: emitted CSS has the Bootstrap layer and no nested encoding directives.');
