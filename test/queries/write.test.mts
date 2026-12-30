// the shortcut functions insert, update, deletes and truncate

import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { cholera, marquez, pride, resetLibrary, solitude } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
beforeEach(() => resetLibrary(pool));

const byId = { by: 'id', direction: 'ASC' } as const;
const created = new Date('2021-01-01T00:00:00Z');
const createdAt = '2021-01-01T00:00:00+00:00';

describe('insert', () => {
  test('one row', async () => {
    const author = await db.insert('authors', { name: "Flann O'Brien", isLiving: false }).run(pool);
    assertType<s.authors.JSONSelectable>()(author);
    assertResult(author, { id: 5, name: "Flann O'Brien", isLiving: false });
    assertResult(await db.selectOne('authors', { id: 5 }).run(pool), author);
  });

  test('several rows, with different keys', async () => {
    const authors = await db.insert('authors', [{ name: 'A' }, { name: 'B', isLiving: true }, { isLiving: false, name: 'C', id: 99 }]).run(pool);
    assertType<s.authors.JSONSelectable[]>()(authors);
    assertResult(authors, [{ id: 5, name: 'A', isLiving: null }, { id: 6, name: 'B', isLiving: true }, { id: 99, name: 'C', isLiving: false }]);
  });

  test('Date, Default and SQLFragment values', async () => {
    const book = await db.insert('books', {
      id: db.Default, authorId: db.sql`1 + 1`, title: db.sql`upper(${db.param('x')})`, createdAt: created, updatedAt: created,
    }).run(pool);
    assertResult(book, { id: 5, authorId: 2, title: 'X', createdAt, updatedAt: createdAt });
  });

  test('column defaults', async () => {
    const before = Date.now();
    const book = await db.insert('books', { authorId: 1 }).run(pool);
    const { createdAt, updatedAt, ...rest } = book;
    assertResult(rest, { id: 5, authorId: 1, title: null });
    assert.equal(createdAt, updatedAt);
    assert.ok(Math.abs(db.toDate(createdAt).getTime() - before) < 60_000, createdAt);
  });

  test('nothing, without hitting the database unless forced', async () => {
    const queries: string[] = [];
    const listeningPool = { query: (q: db.SQLQuery) => { queries.push(q.text); return pool.query(q); } } as unknown as db.Queryable;
    const nothing = db.insert('authors', []);

    assertResult(await nothing.run(listeningPool), []);
    assert.equal(queries.length, 0);
    assertResult(await nothing.run(listeningPool, true), []);
    assert.equal(queries.length, 1);
  });

  test('a row with no values: all columns get their defaults', async () => {
    const row = await db.insert('identityTest', {}).run(pool);
    assertType<s.identityTest.JSONSelectable>()(row);
    assertResult(row, { id: 1, data: null });

    const withOptions = await db.insert('identityTest', {}, { returning: ['id'], extras: { twice: db.sql<s.identityTest.SQL, number>`${"id"} * 2` } }).run(pool);
    assertResult(withOptions, { id: 2, twice: 4 });
    assertResult(await db.count('identityTest', db.all).run(pool), 2);
  });

  test('several rows with no values', async () => {
    const rows = await db.insert('identityTest', [{}, {}, {}]).run(pool);
    assertType<s.identityTest.JSONSelectable[]>()(rows);
    assertResult(rows, [{ id: 1, data: null }, { id: 2, data: null }, { id: 3, data: null }]);
    assertResult(await db.insert('identityTest', [{}]).run(pool), [{ id: 4, data: null }]);  // still an array

    const withOptions = await db.insert('identityTest', [{}, {}], { returning: ['id'], extras: { twice: db.sql<s.identityTest.SQL, number>`${"id"} * 2` } }).run(pool);
    assertResult(withOptions, [{ id: 5, twice: 10 }, { id: 6, twice: 12 }]);
    assertResult(await db.count('identityTest', db.all).run(pool), 6);
  });

  test('no values in some rows only: as for any other missing keys, these get defaults', async () => {
    const rows = await db.insert('identityTest', [{}, { data: 'x' }, {}, { data: 'y' }]).run(pool);
    assertResult(rows, [{ id: 1, data: null }, { id: 2, data: 'x' }, { id: 3, data: null }, { id: 4, data: 'y' }]);
  });

  test('no values where one is required is a type error, and violates NOT NULL', async () => {
    const isNotNullViolation = (err: any) => db.isDatabaseError(err, 'IntegrityConstraintViolation_NotNullViolation');
    // @ts-expect-error -- name is required
    await assert.rejects(db.insert('authors', {}).run(pool), isNotNullViolation);
    // @ts-expect-error
    await assert.rejects(db.insert('authors', [{}, {}]).run(pool), isNotNullViolation);
  });

  test('undefined is a type error, and violates NOT NULL (issue #97)', async () => {
    await assert.rejects(
      // @ts-expect-error
      db.insert('bools', { value: undefined }).run(pool),
      (err: any) => db.isDatabaseError(err, 'IntegrityConstraintViolation_NotNullViolation')
    );
  });

  test('identity, generated and trigger-set columns', async () => {
    const inserted = await db.insert('dimensions', [{ millimetres: 254 }, { millimetres: 1000, default_id: 100 }], { returning: ['default_id', 'always_id', 'metres', 'inches'] }).run(pool);
    assertType<{ default_id: number; always_id: number; metres: number | db.NonFiniteString; inches: number | db.NonFiniteString }[]>()(inserted);
    assertResult(inserted.map(({ inches, ...rest }) => ({ ...rest, inches: Math.round(Number(inches)) })), [
      { default_id: 1, always_id: 1, metres: 0.254, inches: 10 },
      { default_id: 100, always_id: 2, metres: 1, inches: 39 },
    ]);

    // @ts-expect-error -- generated always as identity
    db.insert('dimensions', { millimetres: 1, always_id: 1 });
    // @ts-expect-error -- generated
    db.insert('dimensions', { millimetres: 1, inches: 1 });
    // @ts-expect-error -- excluded in the config, because it's set by a trigger
    db.insert('dimensions', { millimetres: 1, metres: 1 });
  });

  test('type errors', () => {
    // @ts-expect-error -- name is required
    db.insert('authors', { isLiving: true });
    // @ts-expect-error -- name can't be null
    db.insert('authors', { name: null });
    // @ts-expect-error -- wrong type
    db.insert('authors', { name: 'A', isLiving: 'yes' });
    // @ts-expect-error -- no such column
    db.insert('authors', { name: 'A', age: 1 });
    // @ts-expect-error -- no such table
    db.insert('authorz', { name: 'A' });
    // @ts-expect-error -- not in the enum
    db.insert('UK.mps', { mpName: 'A', party: 'Democrat', constituencyId: 1 });
  });

  test('an Insertable interface spread or mapped to a type alias (issue #85)', () => {
    const acceptsRecord = <T extends Record<string, unknown>>(arg: T) => arg;
    type InsertableAlias = { [K in keyof s.files.Insertable]: s.files.Insertable[K] };
    const file: s.files.Insertable = { path: '/', created_at: created, updated_at: created };
    const alias: InsertableAlias = file;
    assert.deepEqual(acceptsRecord({ ...file }), acceptsRecord(alias));
  });
});

describe('returning and extras', () => {
  test('insert', async () => {
    const withId = await db.insert('authors', { name: 'A' }, { returning: ['id'] }).run(pool);
    assertType<{ id: number }>()(withId);
    assertResult(withId, { id: 5 });

    const returning = ['id', 'name'] as const;
    const withReadonly = await db.update('authors', { name: 'A' }, { id: 5 }, { returning }).run(pool);
    assertType<{ id: number; name: string }[]>()(withReadonly);
    assertResult(withReadonly, [{ id: 5, name: 'A' }]);

    const nothing = await db.insert('authors', { name: 'A' }, { returning: [] }).run(pool);
    assertType<{}>()(nothing);
    assert.deepEqual(nothing, {});

    const onlyExtras = await db.insert('authors', { name: 'a' }, {
      returning: [], extras: { upperName: db.sql<s.authors.SQL, string>`upper(${"name"})` },
    }).run(pool);
    assertType<{ upperName: string }>()(onlyExtras);
    assertResult(onlyExtras, { upperName: 'A' });

    const both = await db.insert('authors', [{ name: 'B' }, { name: 'C' }], {
      returning: ['id'], extras: { alias: 'name', lowerName: db.sql<s.authors.SQL, string>`lower(${"name"})` },
    }).run(pool);
    assertType<{ id: number; alias: string; lowerName: string }[]>()(both);
    assertResult(both, [{ id: 8, alias: 'B', lowerName: 'b' }, { id: 9, alias: 'C', lowerName: 'c' }]);
  });

  test('update', async () => {
    const ids = await db.update('authors', { isLiving: true }, { id: 2 }, { returning: ['id'], extras: { one: db.sql<db.SQL, number>`1` } }).run(pool);
    assertType<{ id: number; one: number }[]>()(ids);
    assertResult(ids, [{ id: 2, one: 1 }]);

    const nothing = await db.update('authors', { isLiving: true }, { id: 2 }, { returning: [] }).run(pool);
    assert.deepEqual(nothing, [{}]);

    const all = await db.update('authors', { isLiving: true }, { id: 2 }, { extras: { initial: db.sql<db.SQL, string>`left(${"name"}, 1)` } }).run(pool);
    assertType<(s.authors.JSONSelectable & { initial: string })[]>()(all);
    assertResult(all, [{ ...marquez, isLiving: true, initial: 'G' }]);
  });

  test('deletes', async () => {
    const deleted = await db.deletes('authors', { id: 4 }, { returning: ['name'], extras: { half: db.sql<db.SQL, number>`${"id"} / 2` } }).run(pool);
    assertType<{ name: string; half: number }[]>()(deleted);
    assertResult(deleted, [{ name: 'Elena Ferrante', half: 2 }]);
    assertResult(await db.deletes('authors', { id: 4 }, { returning: [] }).run(pool), []);
  });
});

describe('update', () => {
  test('plain values', async () => {
    const updated = await db.update('authors', { name: 'Gabo', isLiving: null }, { id: 2 }).run(pool);
    assertType<s.authors.JSONSelectable[]>()(updated);
    assertResult(updated, [{ id: 2, name: 'Gabo', isLiving: null }]);
    assertResult(await db.count('authors', { name: 'Gabo' }).run(pool), 1);  // and no others changed
  });

  test('SQLFragment values', async () => {
    const email = 'me@privacy.net';
    const inserted = await db.insert('emailAuthentication', { email }).run(pool);
    assertType<s.emailAuthentication.JSONSelectable>()(inserted);
    assertResult(inserted, { email, consecutiveFailedLogins: 0, lastFailedLogin: null });

    const updated = await db.update('emailAuthentication', {
      consecutiveFailedLogins: db.sql`${db.self} + 1`,
      lastFailedLogin: db.sql`${db.param(created)}::timestamptz`,
    }, { email }).run(pool);
    assertResult(updated, [{ email, consecutiveFailedLogins: 1, lastFailedLogin: createdAt }]);

    const again = await db.update('emailAuthentication', { consecutiveFailedLogins: db.conditions.add(2) }, { email }, { returning: ['consecutiveFailedLogins'] }).run(pool);
    assertResult(again, [{ consecutiveFailedLogins: 3 }]);
  });

  test('where a subquery matches (issues #115 and #116)', async () => {
    const isPrideAuthor = db.sql<s.authors.SQL | s.books.SQL>`= (SELECT ${"authorId"} FROM ${"books"} WHERE ${"title"} = ${db.param('Pride and Prejudice')})`;
    const jane: s.authors.JSONSelectable = { id: 1, name: 'Jane', isLiving: false };
    assertResult(await db.update('authors', { name: 'Jane' }, db.sql<s.authors.SQL>`${"id"} ${isPrideAuthor}`).run(pool), [jane]);
    assertResult(await db.update('authors', { name: 'Jane' }, { id: db.sql<s.authors.SQL>`${db.self} ${isPrideAuthor}` }).run(pool), [jane]);
  });

  test('no values is an error', () => {
    assert.throws(() => db.update('authors', {}, { id: 2 }), /^Error: Can't update .*no values/);
  });

  test('nothing matched', async () => {
    assertResult(await db.update('authors', { name: 'X' }, { id: -1 }).run(pool), []);
  });

  test('type errors', () => {
    // @ts-expect-error -- excluded in the config
    db.update('dimensions', { metres: 1 }, { default_id: 1 });
    // @ts-expect-error -- generated
    db.update('dimensions', { inches: 1 }, { default_id: 1 });
    // @ts-expect-error -- wrong type in condition
    db.update('authors', { name: 'X' }, { id: 'one' });
  });
});

describe('deletes and truncate', () => {
  test('deletes', async () => {
    await db.truncate('tags').run(pool);
    const deleted = await db.deletes('books', { authorId: 2 }).run(pool);
    assertType<s.books.JSONSelectable[]>()(deleted);
    assertResult(deleted, [cholera, solitude]);
    assertResult(await db.select('books', { id: db.conditions.lt(4) }, { order: byId }).run(pool), [pride]);
  });

  test('truncate, with options', async () => {
    await assert.rejects(
      db.truncate('books').run(pool),
      (err: any) => db.isDatabaseError(err, 'FeatureNotSupported')  // other tables refer to this one
    );

    await db.truncate(['authors', 'books'], 'CASCADE').run(pool);
    assertResult(await db.count('tags', db.all).run(pool), 0);
    assertResult(await db.insert('authors', { name: 'A' }, { returning: ['id'] }).run(pool), { id: 5 });

    await db.truncate(['authors', 'books'], 'RESTART IDENTITY', 'CASCADE').run(pool);
    assertResult(await db.insert('authors', { name: 'A' }, { returning: ['id'] }).run(pool), { id: 1 });
  });

  test('truncating no tables does nothing, without hitting the database', async () => {
    const unusable = { query: () => { throw new Error('Should not be called'); } } as unknown as db.Queryable;
    assertResult(await db.truncate([]).run(unusable), undefined);
    assertResult(await db.truncate([], 'RESTART IDENTITY', 'CASCADE').run(unusable), undefined);
    await db.truncate([], 'CASCADE').run(pool, true);  // when forced, it's still valid SQL
    assertResult(await db.count('authors', db.all).run(pool), 4);
  });

  test('all base tables', async () => {
    const tables: s.AllBaseTables = ["allArrays", "allTypes", "appleTransactions", "authors", "bankAccounts", "books", "bools", "chapters", "chat", "class", "customTypes", "db", "dimensions", "domains", "emailAuthentication", "employees", "enumsFromElsewhere", "files", "identityTest", "images", "int8test", "my-table", "nameCounts", "numeric_test", "orderProducts", "orders", "paragraphs", "partition2026", "partitioned", "photos", "products", "stores", "stringreturning", "subjectPhotos", "subjects", "tableWithColumnWithSpaces", "tags", "testResults", "uniqueness", "urls", "extra.c", "extra.devices", "extra.tableInOtherSchema", "extra.uniqueness", "UK.constituencies", "UK.domains", "UK.mps", "UK.visitors", "US.districts", "US.representatives", "US.states", "my-schema.2024 \"stats\""];
    await db.truncate(tables, 'CASCADE').run(pool);
    assertResult(await db.count('authors', db.all).run(pool), 0);
  });
});
