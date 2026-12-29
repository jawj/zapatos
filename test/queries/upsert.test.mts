// the shortcut function upsert

import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
beforeEach(() => emptyTables(pool));

type Transaction = s.appleTransactions.JSONSelectable;
const transaction: Transaction = { environment: 'PROD', originalTransactionId: '123456', accountId: 123, latestReceiptData: 'old' };
const updated: Transaction = { ...transaction, latestReceiptData: 'new' };
const other: Transaction = { ...transaction, originalTransactionId: '234567' };
const key: ('environment' | 'originalTransactionId')[] = ['environment', 'originalTransactionId'];

describe('conflict targets', () => {
  test('several columns', async () => {
    await db.insert('appleTransactions', transaction).run(pool);
    const result = await db.upsert('appleTransactions', [updated, other], key).run(pool);
    assertType<(Transaction & { $action: 'INSERT' | 'UPDATE' })[]>()(result);
    assertResult(result, [{ ...updated, $action: 'UPDATE' }, { ...other, $action: 'INSERT' }]);
  });

  test('a constraint', async () => {
    const upsert = (t: Transaction) => db.upsert('appleTransactions', t, db.constraint('appleTransPKey')).run(pool);
    const result = await upsert(transaction);
    assertType<Transaction & { $action: 'INSERT' | 'UPDATE' }>()(result);
    assertResult(result, { ...transaction, $action: 'INSERT' });
    assertResult(await upsert(updated), { ...updated, $action: 'UPDATE' });

    // @ts-expect-error -- a constraint on a different table
    db.upsert('appleTransactions', transaction, db.constraint('chat_pkey'));
  });

  test('one column (issue #71)', async () => {
    const created: db.TimestampTzString = '2020-01-01T00:00:00+00:00', later: db.TimestampTzString = '2021-01-01T00:00:00+00:00';
    const a = { telegram_chat_id: 'a', created, updated: created };
    assertResult(await db.upsert('chat', a, 'telegram_chat_id').run(pool), { ...a, $action: 'INSERT' });
    assertResult(await db.upsert('chat', a, 'telegram_chat_id').run(pool), { ...a, $action: 'UPDATE' });
    // different keys in each row
    const result = await db.upsert('chat', [{ telegram_chat_id: 'a', updated: later, created }, { telegram_chat_id: 'b', created }], 'telegram_chat_id', { returning: ['telegram_chat_id', 'created'] }).run(pool);
    assertResult(result, [{ telegram_chat_id: 'a', created, $action: 'UPDATE' }, { telegram_chat_id: 'b', created, $action: 'INSERT' }]);
  });
});

test('nothing', async () => {
  assertResult(await db.upsert('authors', [], 'id').run(pool), []);
  assertResult(await db.upsert('authors', [], 'id').run(pool, true), []);
});

test('no values is an error', () => {
  assert.throws(() => db.upsert('identityTest', {}, 'id'), /^Error: Can't upsert .*no values/);
  assert.throws(() => db.upsert('identityTest', [{}, {}], 'id'), /^Error: Can't upsert .*no values/);
});

test('no values in some rows only: as for any other missing keys, these get defaults', async () => {
  const rows = await db.upsert('identityTest', [{}, { data: 'x' }], 'id').run(pool);
  assertResult(rows, [{ id: 1, data: null, $action: 'INSERT' }, { id: 2, data: 'x', $action: 'INSERT' }]);
});

test('an empty conflict target is an error', () => {
  assert.throws(() => db.upsert('appleTransactions', transaction, []), /^Error: .*conflict target/);
});

describe('returning, extras and reportAction', () => {
  test('returning nothing', async () => {
    const result = await db.upsert('appleTransactions', [transaction, other], key, { returning: [] }).run(pool);
    assertType<{ $action: 'INSERT' | 'UPDATE' }[]>()(result);
    assertResult(result, [{ $action: 'INSERT' }, { $action: 'INSERT' }]);
  });

  test('returning some columns and extras', async () => {
    const result = await db.upsert('appleTransactions', transaction, key, {
      returning: ['accountId'], extras: { accountIdX10: db.sql<db.SQL, number>`${"accountId"} * 10` },
    }).run(pool);
    assertType<{ accountId: number; accountIdX10: number; $action: 'INSERT' | 'UPDATE' }>()(result);
    assertResult(result, { accountId: 123, accountIdX10: 1230, $action: 'INSERT' });
  });

  test('suppressing $action', async () => {
    const result = await db.upsert('appleTransactions', transaction, key, { reportAction: 'suppress' }).run(pool);
    assertType<Transaction>()(result);
    assertResult(result, transaction);
    // @ts-expect-error
    assert.equal(result.$action, undefined);
  });
});

describe('updateColumns', () => {
  test('some (issue #59)', async () => {
    const then = '2020-01-01T00:00:00+00:00', now = '2021-01-01T00:00:00+00:00';
    await db.insert('files', { created_at: then, updated_at: then, path: '/a.jpg' }).run(pool);
    const result = await db.upsert('files', { id: 1, path: '/b.jpg', created_at: now, updated_at: now }, 'id', { updateColumns: ['path', 'updated_at'] }).run(pool);
    assertResult(result, { id: 1, path: '/b.jpg', created_at: then, updated_at: now, $action: 'UPDATE' });
  });

  test('none: existing rows are left alone, and not returned (issue #71)', async () => {
    await db.insert('nameCounts', { name: 'a', count: 1 }).run(pool);

    const one = await db.upsert('nameCounts', { name: 'a', count: 2 }, 'name', { updateColumns: [] }).run(pool);
    assertType<s.nameCounts.JSONSelectable & { $action: 'INSERT' | 'UPDATE' } | undefined>()(one);
    assertResult(one, undefined);

    const alsoOne = await db.upsert('nameCounts', { name: 'a', count: 2 }, 'name', { updateColumns: db.doNothing }).run(pool);
    assertResult(alsoOne, undefined);
    // @ts-expect-error -- may be undefined
    assert.throws(() => alsoOne.$action);

    const many = await db.upsert('nameCounts', [{ name: 'a', count: 2 }, { name: 'b', count: 2 }], 'name', { updateColumns: [] }).run(pool);
    assertType<(s.nameCounts.JSONSelectable & { $action: 'INSERT' | 'UPDATE' })[]>()(many);
    assertResult(many, [{ name: 'b', count: 2, $action: 'INSERT' }]);
    assertResult(await db.selectOne('nameCounts', { name: 'a' }).run(pool), { name: 'a', count: 1 });
  });

  test('noNullUpdateColumns', async () => {
    await db.insert('appleTransactions', transaction).run(pool);
    const withNull = { ...transaction, accountId: 456, latestReceiptData: null };
    const kept = { ...transaction, accountId: 456, $action: 'UPDATE' } as const;
    assertResult(await db.upsert('appleTransactions', withNull, key, { noNullUpdateColumns: 'latestReceiptData' }).run(pool), kept);
    assertResult(await db.upsert('appleTransactions', withNull, key, { noNullUpdateColumns: db.all }).run(pool), kept);
    assertResult(await db.upsert('appleTransactions', withNull, key).run(pool), { ...kept, latestReceiptData: null });
  });
});

describe('updateValues', () => {
  test('SQLFragments', async () => {
    const upsert = (...names: string[]) => db.upsert('nameCounts', names.map(name => ({ name, count: 1 })), 'name', {
      updateValues: { count: db.sql`${"nameCounts"}.${"count"} + 1` },
    }).run(pool);
    assertResult(await upsert('George'), [{ name: 'George', count: 1, $action: 'INSERT' }]);
    assertResult(await upsert('George'), [{ name: 'George', count: 2, $action: 'UPDATE' }]);
    assertResult(await upsert('George', 'Bob'), [{ name: 'George', count: 3, $action: 'UPDATE' }, { name: 'Bob', count: 1, $action: 'INSERT' }]);
  });

  test('plain values', async () => {
    const upsert = () => db.upsert('nameCounts', { name: 'a', count: 1 }, 'name', { updateValues: { name: "it's \"b\"", count: 5 } }).run(pool);
    assertResult(await upsert(), { name: 'a', count: 1, $action: 'INSERT' });
    assertResult(await upsert(), { name: "it's \"b\"", count: 5, $action: 'UPDATE' });
  });

  test('for columns that are not inserted', async () => {
    const lastSubmitted: db.TimestampTzString = '2020-01-01T00:00:00+00:00';
    const upsert = () => db.upsert('urls', { url: 'http://mackerron.com' }, 'url', {
      updateValues: { timesSubmitted: db.sql<s.urls.SQL>`${"urls"}.${"timesSubmitted"} + 1`, lastSubmitted },
      returning: ['id', 'url', 'timesSubmitted', 'lastSubmitted'],
    }).run(pool);

    const { lastSubmitted: _, ...first } = await upsert();
    assertResult(first, { id: 1000, url: 'http://mackerron.com', timesSubmitted: 1, $action: 'INSERT' });
    assertResult(await upsert(), { id: 1000, url: 'http://mackerron.com', timesSubmitted: 2, lastSubmitted, $action: 'UPDATE' });
  });
});

describe('db.constraint accepts only what Postgres does', () => {
  const row = { id: 1, email: 'a@b.c', first: 'A', last: 'B', code: 'C', nickname: 'D' };
  beforeEach(() => db.insert('uniqueness', row).run(pool));

  test('primary keys and unique constraints', async () => {
    assertType<'uniqueness_pkey' | 'uniqueness_email_key' | 'uniquenessNames'>()('uniqueness_pkey' as s.uniqueness.UniqueIndex);
    assertType<'uniquenessExtra'>()('uniquenessExtra' as s.extra.uniqueness.UniqueIndex);
    assertType<never>()(undefined as never as s.testview.UniqueIndex);

    for (const name of ['uniqueness_pkey', 'uniqueness_email_key', 'uniquenessNames'] as const) {
      const result = await db.upsert('uniqueness', { ...row, code: name }, db.constraint(name)).run(pool);
      assertResult(result, { ...row, code: name, $action: 'UPDATE' });
    }
  });

  const upsertUsing = (constraint: db.Constraint<'uniqueness'>) => db.upsert('uniqueness', row, constraint).run(pool);

  test("not a plain unique index, although its columns do work", async () => {
    // @ts-expect-error
    await assert.rejects(upsertUsing(db.constraint('uniquenessPlainIdx')), /constraint "uniquenessPlainIdx" for table "uniqueness" does not exist/);
    assertResult(await db.upsert('uniqueness', row, 'nickname').run(pool), { ...row, $action: 'UPDATE' });
  });

  test('not a non-unique index with the same name as a unique one in another schema', async () => {
    // @ts-expect-error
    await assert.rejects(upsertUsing(db.constraint('uniquenessSharedIdx')), /constraint "uniquenessSharedIdx" for table "uniqueness" does not exist/);
  });

  test('not a deferrable constraint', async () => {
    // @ts-expect-error
    await assert.rejects(upsertUsing(db.constraint('uniquenessDeferrable')), /does not support deferrable unique constraints/);
  });
});
