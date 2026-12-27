import { defineConfig } from 'vite';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
// @project516/yt-dlp-wasm's exports map does not expose ./dist/*, so the
// snapshot cannot be imported with ?url. Copy it into the build output and
// pass snapshotURL explicitly; in dev, serve it from node_modules.
const snapshotSrc = resolve(
  root,
  'node_modules/@project516/yt-dlp-wasm/dist/snapshot.bin',
);
const snapshotRoute = '/ytdlp/snapshot.bin';

function snapshotPlugin() {
  return {
    name: 'shadowdl-snapshot',
    configureServer(server) {
      server.middlewares.use(snapshotRoute, (req, res) => {
        if (!existsSync(snapshotSrc)) {
          res.statusCode = 404;
          return res.end('snapshot.bin missing — run npm install');
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        createReadStream(snapshotSrc).pipe(res);
      });
    },
    async writeBundle(options) {
      const outDir = options.dir ?? resolve(root, 'dist');
      const dest = resolve(outDir, 'ytdlp/snapshot.bin');
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(snapshotSrc, dest);
    },
  };
}

export default defineConfig({
  plugins: [snapshotPlugin()],
  optimizeDeps: {
    // Let Vite process the package so its module worker is bundled correctly.
    exclude: ['@project516/yt-dlp-wasm'],
  },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
