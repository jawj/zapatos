import { after } from 'node:test';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { serverUrl, urlForDatabase } from './server.mts';

const onServer = async (query: string) => {
  const client = new pg.Client({ connectionString: serverUrl });
  await client.connect();
  try { await client.query(query); } finally { await client.end(); }
};

/**
 * Gives the calling test file its own copy of the test database, and returns a pool connected to
 * it. Server settings that affect output are fixed, so that results don't depend on the server.
 */
export const useTestDb = async () => {
  const template = process.env.ZAPATOS_TEST_TEMPLATE;
  if (!template) throw new Error('Please run these tests with `npm run test:queries`');

  const
    database = `${template}_${randomBytes(4).toString('hex')}`,
    pool = new pg.Pool({
      connectionString: urlForDatabase(database),
      options: '-c timezone=UTC -c datestyle=ISO,MDY -c intervalstyle=postgres -c lc_monetary=C',
    });

  await onServer(`CREATE DATABASE ${database} TEMPLATE ${template}`);
  after(async () => {
    await pool.end();
    await onServer(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  });

  return pool;
};

/** Empties all tables, and restarts their id sequences */
export const emptyTables = async (pool: pg.Pool) => {
  await pool.query(`
    DO $$ BEGIN EXECUTE (
      SELECT 'TRUNCATE ' || string_agg(format('%I.%I', schemaname, tablename), ', ') || ' RESTART IDENTITY CASCADE'
      FROM pg_tables
      WHERE schemaname IN ('public', 'extra', 'UK', 'US', 'my-schema') AND tablename <> 'spatial_ref_sys'
    ); END $$`);
};
