// the shortcut function upsert, when it uses Postgres 18's `old` to tell an INSERT from an UPDATE

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
const { rows: [{ version }] } = await pool.query(`SELECT current_setting('server_version_num')::int / 10000 AS version`);

if (version < 18) test('upsert using old', { skip: 'needs Postgres 18' }, () => { });
else {
  db.setConfig({ postgresVersion: version });
  await import('./upsert.test.mts');  // every ordinary upsert test must pass this way too

  describe('upsert using old', async () => {
    // these tables aren't in the test schema, since some need recent Postgres versions
    await pool.query(`
      CREATE TABLE "parted" ("k" int UNIQUE, "v" int) PARTITION BY LIST ("k");
      CREATE TABLE "parted1" PARTITION OF "parted" FOR VALUES IN (1);
      CREATE TABLE "partedOthers" PARTITION OF "parted" DEFAULT;
      CREATE TABLE "plain" ("k" int UNIQUE NULLS NOT DISTINCT, "v" int);
      CREATE VIEW "plainView" AS SELECT * FROM "plain";
      CREATE TABLE "old" ("k" int UNIQUE, "v" int);
      CREATE TABLE "extra"."old" ("k" int UNIQUE, "v" int);
      CREATE TABLE "oldColumn" ("k" int UNIQUE, "v" int, "old" int);`);

    const upsert = (table: string, values: object | object[], options = {}): Promise<any> =>
      (db.upsert as any)(table, values, 'k', options).run(pool);

    for (const table of ['parted', 'plainView', 'old', 'extra.old', 'oldColumn']) test(table, async () => {
      const returning = ['k', 'v'];
      assert.deepEqual(await upsert(table, { k: 1, v: 1 }, { returning }), { k: 1, v: 1, $action: 'INSERT' });
      assert.deepEqual(await upsert(table, [{ k: 1, v: 2 }, { k: 2, v: 2 }], { returning }),
        [{ k: 1, v: 2, $action: 'UPDATE' }, { k: 2, v: 2, $action: 'INSERT' }]);
    });

    for (const table of ['plain', 'plainView']) test(`${table}, where every column is null`, async () => {
      await pool.query('TRUNCATE "plain"');
      const nulls = { k: null, v: null };
      assert.deepEqual(await upsert(table, nulls), { ...nulls, $action: 'INSERT' });
      assert.deepEqual(await upsert(table, nulls), { ...nulls, $action: 'UPDATE' });
    });

    test('extras can use old values', async () => {
      await pool.query('TRUNCATE "plain"');
      const extras = { previous: db.sql<any>`old.${'v'}` };
      assert.deepEqual(await upsert('plain', { k: 1, v: 1 }, { extras }), { k: 1, v: 1, previous: null, $action: 'INSERT' });
      assert.deepEqual(await upsert('plain', { k: 1, v: 2 }, { extras }), { k: 1, v: 2, previous: 1, $action: 'UPDATE' });
    });

    test('without postgresVersion, a partitioned table gives an error', async () => {
      db.setConfig({ postgresVersion: undefined });
      try {
        await assert.rejects(upsert('parted', { k: 3, v: 3 }), /cannot retrieve a system column in this context/);
        assert.deepEqual(await upsert('parted', { k: 3, v: 3 }, { reportAction: 'suppress' }), { k: 3, v: 3 });
      } finally {
        db.setConfig({ postgresVersion: version });
      }
    });
  });
}
