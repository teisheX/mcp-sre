// Imported stylesheets inherit UTF-8 from the bundle; @charset cannot be nested
// in a cascade layer. Remove only Bootstrap's leading encoding declaration,
// before Tailwind resolves the layered import (PostCSS would run too late).
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const input = require.resolve('bootstrap/dist/css/bootstrap.min.css');
const original = await readFile(input, 'utf8');
const css = original.replace(/^\uFEFF?@charset\s+"UTF-8";\s*/i, '');
if (css === original || /@charset\b/i.test(css)) {
  throw new Error('Bootstrap CSS encoding changed: review the layer preparation before building.');
}
const directory = new URL('../src/generated/', import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL('bootstrap.css', directory), css);
console.log('Bootstrap CSS prepared for layered UTF-8 import; rules and license preserved.');
