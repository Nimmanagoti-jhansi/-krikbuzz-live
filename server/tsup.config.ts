import { defineConfig } from 'tsup';

/**
 * Bundles the server into dist/index.js for production.
 * The shared workspace package is TypeScript source, so it is bundled in
 * (noExternal) instead of being required at runtime.
 */
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: ['@krikbuzz/shared'],
});
