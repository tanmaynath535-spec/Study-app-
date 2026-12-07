import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'StudyNest Pro',
          short_name: 'StudyNest',
          description: 'Local-first study workspace, handwriting notebook, and PDF organizer built for nursing students.',
          theme_color: '#000000',
          background_color: '#000000',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,woff,woff2,mjs,wasm,bcmap,pfb,ttf,icc}'],
          maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [/^\/api\//],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      {
        name: 'disable-hmr-client-ws',
        apply: 'serve' as const,
        enforce: 'post' as const,
        transform(code: string, id: string) {
          const cleanId = id.split('?', 1)[0].replace(/\\/g, '/');
          if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
            const transportPattern =
              /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/;
            if (transportPattern.test(code)) {
              return {
                code: code.replace(
                  transportPattern,
                  'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });',
                ),
                map: null,
              };
            }
          }
          return null;
        },
      },
      {
        name: 'serve-pdfjs-assets-dev',
        apply: 'serve' as const,
        configureServer(server) {
          const pdfjsBase = path.resolve(__dirname, 'node_modules/pdfjs-dist');
          const allowedRoots = ['cmaps', 'iccs', 'standard_fonts', 'wasm'];
          const mimeMap: Record<string, string> = {
            '.wasm': 'application/wasm',
            '.mjs': 'application/javascript; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.bcmap': 'application/octet-stream',
            '.icc': 'application/octet-stream',
            '.pfb': 'application/octet-stream',
            '.ttf': 'font/ttf',
          };
          server.middlewares.use('/pdfjs', (req, res, next) => {
            const cleanUrl = (req.url || '/').split('?')[0].replace(/^\/+/, '');
            const topDir = cleanUrl.split('/')[0];
            if (!allowedRoots.includes(topDir)) return next();
            const fullPath = path.resolve(pdfjsBase, cleanUrl);
            if (!fullPath.startsWith(pdfjsBase) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
              return next();
            }
            const ext = path.extname(fullPath).toLowerCase();
            res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
            fs.createReadStream(fullPath).pipe(res);
          });
        },
      },
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build' as const,
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
          const pdfjsBase = path.resolve(__dirname, 'node_modules/pdfjs-dist');
          for (const sub of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
            const fromDir = path.resolve(pdfjsBase, sub);
            const toDir = path.resolve(distDir, 'pdfjs', sub);
            if (fs.existsSync(distDir) && fs.existsSync(fromDir)) {
              fs.cpSync(fromDir, toDir, { recursive: true, force: true });
            }
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      exclude: ['pdfjs-dist'],
    },
    server: {
      hmr: false as const,
      ws: false as const,
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
