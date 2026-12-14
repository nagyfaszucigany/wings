import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Inlines the emitted JS/CSS chunks and removes the module cross-links so the
 * production build is a single self-contained index.html that can be opened
 * straight from disk or served by any static host.
 */
function singleFileBundle(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();

  const captured = { js: '', css: '' };

  return {
    name: 'single-file-bundle',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      root = config.root;
    },
    generateBundle(_options, bundle) {
      for (const entry of Object.values(bundle)) {
        if (entry.type === 'chunk' && entry.isEntry) {
          // A literal </script> anywhere in the bundle would close the host
          // tag early. Escaping the "<" keeps every context valid: "<\x3C" is
          // the same character in string, template and regex literals alike.
          captured.js += `\n${entry.code.replace(/<\/script/gi, '\\x3C/script')}\n`;
        } else if (entry.type === 'asset' && entry.fileName.endsWith('.css')) {
          captured.css += `${String(entry.source)}\n`;
        } else {
          continue;
        }

        delete bundle[entry.fileName];
      }
    },
    writeBundle() {
      const template = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

      // Styles go in first, anchored on </head>, so the bundled JavaScript can
      // never be scanned for markup patterns: the script contains string
      // literals such as rel="stylesheet" that a naive regex would match.
      const withStyles = captured.css
        ? template.replace('</head>', () => `<style>${captured.css}</style>\n  </head>`)
        : template;

      const html = withStyles
        .replace(/<link[^>]*\brel="modulepreload"[^>]*>/gi, '')
        .replace(
          /<script[^>]*\bsrc="[^"]*"[^>]*><\/script>/i,
          () => `<script type="module">${captured.js}</script>`,
        );

      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');

      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        fs.rmSync(assetsDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig(() => {
  return {
    root: 'src',
    plugins: [react(), tailwindcss(), singleFileBundle()],
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      modulePreload: false,
      target: 'es2022',
    },
    server: {
      // The dev server runs behind a proxy on a dynamic hostname (e.g.
      // 3000-<sandbox>.e2b.app), so Vite's Host-header allowlist would block
      // every request. Accept the forwarded host instead of hardcoding one.
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
