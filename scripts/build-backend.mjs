import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

// Everything Forge runs goes into one file; Forge uploads this folder unchanged.
await rm('dist', { recursive: true, force: true });
const result = await build({
  entryPoints: { index: 'src/index.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  // The Pi runtime resolves paths against import.meta.url, which CommonJS does not have.
  define: { 'import.meta.url': '__pointflow_url' },
  banner: { js: 'const __pointflow_url = require("node:url").pathToFileURL(__filename).href;' },
  metafile: true,
  logLevel: 'warning',
});
const [file, { bytes }] = Object.entries(result.metafile.outputs)[0];
console.log(`${file} ${(bytes / 1024 / 1024).toFixed(2)} MB`);
