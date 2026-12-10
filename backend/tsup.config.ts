import { cpSync, rmSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts', 'src/worker.ts'],
  format: ['esm'],
  target: 'node20',
  clean: true,
  // Workspace packages ship as TypeScript source, so they are bundled into the output.
  noExternal: [/^@linktuno\//],
  // The bundled migrator resolves `../drizzle` from dist/, so ship the SQL migrations next to it (AUTO_MIGRATE).
  onSuccess: async () => {
    rmSync('drizzle', { recursive: true, force: true });
    cpSync('../packages/db/drizzle', 'drizzle', { recursive: true });
  },
});
