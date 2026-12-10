import { createDb } from './client';
import { runMigrations } from './migrate';

const url = process.env['DATABASE_URL'];
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const handle = createDb(url, { max: 1 });
try {
  await runMigrations(handle.db);
  const r = await handle.pool.query<{ n: number }>(
    "select count(*)::int as n from information_schema.tables where table_schema = 'public'",
  );
  console.log(`migrations applied; public tables: ${r.rows[0]?.n ?? 0}`);
} finally {
  await handle.close();
}
