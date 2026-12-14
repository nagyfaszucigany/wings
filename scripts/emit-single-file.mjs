import fs from 'node:fs';
import path from 'node:path';

const source = path.resolve('dist/index.html');
const target = path.resolve('workspace.html');

if (!fs.existsSync(source)) {
  console.error('Build output missing: run `vite build` first.');
  process.exit(1);
}

const html = fs.readFileSync(source, 'utf8');

if (html.includes('<script type="module" src=')) {
  console.error('Build output still references an external module; inlining failed.');
  process.exit(1);
}

fs.writeFileSync(target, html, 'utf8');
console.log(`workspace.html written (${(html.length / 1024).toFixed(0)} KiB, single file)`);
