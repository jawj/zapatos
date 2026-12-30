// tables, enums and schemas whose names aren't legal TypeScript identifiers: queries
// use the real names, and types use a legal version

import { beforeEach, test } from 'node:test';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
beforeEach(async () => {
  await emptyTables(pool);
  const row: s.my_table.Insertable = { value: `it's` };
  await db.insert('my-table', row).run(pool);
  await db.insert('class', { myTableId: 1 }).run(pool);
  await db.insert('my-schema.2024 "stats"', [{ total: 1 }, { total: 2 }]).run(pool);
});

const myRow: s.my_table.JSONSelectable = { id: 1, value: `it's`, schedule: '*/5 * * * *' };

test('shortcuts', async () => {
  const updated = await db.update('my-table', { value: 'back\\slash' }, { id: 1 }).run(pool);
  assertResult(updated, [{ ...myRow, value: 'back\\slash' as s.my_enum }]);

  const upserted = await db.upsert('my-table', { id: 1, value: `it's` }, db.constraint('my-table_pkey')).run(pool);
  assertType<s.my_enum>()(upserted.value);
  assertResult(await db.selectOne('my-table', { value: `it's` }).run(pool), myRow);

  assertResult(await db.sum('my-schema.2024 "stats"', db.all, { column: 'total' }).run(pool), 3);
  assertResult(await db.deletes('my-schema.2024 "stats"', { id: 1 }).run(pool), [{ id: 1, total: 1 }]);
  await db.truncate(['my-table', 'class'], 'CASCADE').run(pool);
  assertResult(await db.count('class', db.all).run(pool), 0);
});

test('joins and locks', async () => {
  const result = await db.select('class', db.all, {
    lateral: { mine: db.selectExactlyOne('my-table', { id: db.parent('myTableId') }) },
    lock: { for: 'UPDATE', of: 'class' },
  }).run(pool);
  assertResult(result, [{ id: 1, myTableId: 1, mine: myRow }]);
});

test('raw SQL', async () => {
  const mine = await db.sql<s.class_.SQL | s.my_table.SQL, s.my_table.Selectable[]>`
    SELECT ${'my-table'}.* FROM ${'my-table'} JOIN ${'class'} ON ${'class'}.${'myTableId'} = ${'my-table'}.${'id'}`.run(pool);
  assertResult(mine, [myRow]);

  const stats = await db.sql<s.my_schema._2024_stats_.SQL, s.my_schema._2024_stats_.Selectable[]>`
    SELECT * FROM ${'my-schema.2024 "stats"'} WHERE ${{ total: 2 }}`.run(pool);
  assertResult(stats, [{ id: 2, total: 2 }]);
});

test('types', () => {
  assertType<s.my_table.Selectable>()({ ...myRow } as s.SelectableForTable<'my-table'>);
  assertType<s.my_schema._2024_stats_.Selectable>()({ id: 1, total: 1 } as s.SelectableForTable<'my-schema.2024 "stats"'>);
  const all: s.every.my_enum = ['back\\slash', `it's`, 'say "hi"'];
  assertType<s.my_enum>()(all[0] as s.my_enum);
});

test('names that the generated types also use for imports', async () => {
  const row: s.db_.Insertable = { size: 'small', mood: 'ok', price: 1.5 };
  const inserted = await db.insert('db', row).run(pool);
  assertType<'small' | 'large'>()(inserted.size);
  assertType<s.extra.mood | null>()(inserted.mood);
  assertType<number | db.NonFiniteString | null>()(inserted.price);
  assertResult(inserted, { id: 1, size: 'small', mood: 'ok', price: 1.5 });

  const other = await db.insert('extra.c', { size: 'large', price: 2 }).run(pool);
  assertType<s.extra.c_.JSONSelectable>()(other);
  assertType<s.s_>()(other.size);
  assertResult(other, { size: 'large', price: 2 });
});
