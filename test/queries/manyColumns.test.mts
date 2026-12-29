// Postgres functions take at most 100 arguments, so jsonb_build_object() takes at most 50 keys and values

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();

// this table is created here, to keep 120 columns out of the generated schema: hence `any`
const table = 'wide' as any;
const allColumns = Array.from({ length: 120 }, (_, i) => `c${i}`) as any[];
const row = Object.fromEntries(allColumns.map((column, i) => [column, i])) as any;
const pick = (columns: string[]) => Object.fromEntries(columns.map(column => [column, row[column]]));

await pool.query(`CREATE TABLE "wide" (${allColumns.map(column => `"${column}" int`)}, UNIQUE ("c0"))`);
await db.insert(table, row).run(pool);

const objectCount = (query: db.SQLFragment<any>) => query.compile().text.split('jsonb_build_object(').length - 1;

for (const [n, objects] of [[49, 1], [50, 1], [51, 2], [100, 2], [101, 3], [120, 3]]) {
  describe(`${n} entries`, () => {
    const columns = allColumns.slice(0, n), expected = pick(columns);

    test('columns', async () => {
      const query = db.select(table, db.all, { columns });
      assert.deepEqual(await query.run(pool), [expected]);
      assert.equal(objectCount(query), objects);
    });

    test('returning', async () => {
      const options = { returning: columns };
      assert.deepEqual(await db.update(table, { c0: 0 } as any, {}, options).run(pool), [expected]);
      assert.deepEqual(await db.upsert(table, row, ['c0'] as any, options).run(pool), { ...expected, $action: 'UPDATE' });
      assert.deepEqual(await db.insert(table, { ...row, c0: -1 }, options).run(pool), { ...expected, c0: -1 });
      assert.deepEqual(await db.deletes(table, { c0: -1 } as any, options).run(pool), [{ ...expected, c0: -1 }]);
    });

    test('extras, alongside columns', async () => {
      const extras = Object.fromEntries(columns.map((column, i) => [`x${i}`, i % 2 ? column : db.sql`${db.param(i)}::int`]));
      const result = await db.selectOne(table, db.all, { columns, extras }).run(pool);
      assert.deepEqual(result, { ...expected, ...Object.fromEntries(columns.map((_, i) => [`x${i}`, i])) });
    });

    test('lateral', async () => {
      const lateral = Object.fromEntries(columns.map((_, i) => [`q${i}`, db.sql<s.authors.SQL, number>`SELECT ${db.param(i)}::int AS zapatos_result`]));
      const result = await db.selectOne(table, db.all, { columns: ['c1'] as any, lateral }).run(pool);
      assert.deepEqual(result, { c1: 1, ...Object.fromEntries(columns.map((_, i) => [`q${i}`, i])) });
    });
  });
}
