import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts', 'src/worker.ts'],
  format: ['esm'],
  target: 'node20',
  clean: true,
  // Workspace packages ship as TypeScript source, so they are bundled into the output.
  noExternal: [/^@linktuno\//],
});
