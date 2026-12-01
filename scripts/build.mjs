import { build } from 'esbuild';

const shared = { bundle: true, format: 'esm', minify: true, sourcemap: true, outdir: 'dist', entryNames: '[name]' };
await Promise.all([
  build({ ...shared, entryPoints: ['src/app.js', 'widgets/currently-reading/widget.js', 'widgets/currently-reading/setup.js'] }),
  build({ ...shared, entryPoints: ['src/features/isbn-scanner.js', 'src/features/isbn-decoder.js'], loader: { '.wasm': 'file' } })
]);
