// run once by `node --test`, before and after all the query tests: creates (and finally drops)
// a template database with the test schema, which each test file then makes its own copy of

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { serverUrl, urlForDatabase } from './server.mts';

const template = `zapatos_test_${randomBytes(4).toString('hex')}`;

export async function globalSetup() {
  const server = new pg.Client({ connectionString: serverUrl });
  try {
    await server.connect();
  } catch (err: any) {
    throw new Error(`The query tests need a Postgres server with PostGIS. Set TEST_DB_URL to a superuser connection string (default: postgresql://localhost/postgres). ${err.message || err.code}`);
  }
  await server.query(`CREATE DATABASE ${template}`);
  await server.end();

  process.env.ZAPATOS_TEST_TEMPLATE = template;  // inherited by the test processes

  const client = new pg.Client({ connectionString: urlForDatabase(template) });
  await client.connect();
  try {
    await client.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  } catch (err) {
    await client.end();
    await globalTeardown();
    throw err;
  }
  await client.end();
}

export async function globalTeardown() {
  const server = new pg.Client({ connectionString: serverUrl });
  await server.connect();
  const { rows } = await server.query('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [template]);
  for (const { datname } of rows) await server.query(`DROP DATABASE ${datname} WITH (FORCE)`);
  await server.end();
}
