// the shortcut functions select, selectOne, selectExactlyOne, count, sum, avg, min and max

import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { adams, austen, cholera, ferrante, marquez, pride, resetLibrary, solitude, untitled } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
await resetLibrary(pool);

const byId = { by: 'id', direction: 'ASC' } as const;

describe('basics', () => {
  test('select', async () => {
    const books = await db.select('books', { authorId: 2 }, { order: byId }).run(pool);
    assertType<s.books.JSONSelectable[]>()(books);
    assertResult(books, [cholera, solitude]);
  });

  test('select all', async () => {
    assertResult(await db.select('authors', db.all, { order: byId }).run(pool), [austen, marquez, adams, ferrante]);
    assertResult(await db.select('authors', {}, { order: byId }).run(pool), [austen, marquez, adams, ferrante]);
  });

  test('select with a SQLFragment as the condition', async () => {
    const authors = await db.select('authors', db.sql<s.authors.SQL>`${"name"} LIKE ${db.param('%s')}`).run(pool);
    assertResult(authors, [adams]);
  });

  test('select comparing columns (issue #190)', async () => {
    await db.insert('files', [1, 2].map(n => ({ path: `/${n}`, created_at: new Date(0), updated_at: new Date(0) }))).run(pool);
    await db.insert('images', [{ file_id: 1, width: 10, height: 10 }, { file_id: 2, width: 20, height: 10 }]).run(pool);
    const squares: s.images.JSONSelectable[] = [{ file_id: 1, width: 10, height: 10 }];

    assertResult(await db.select('images', db.sql`${"width"} = ${"height"}`).run(pool), squares);
    assertResult(await db.select('images', { width: db.sql`${db.self} = ${"height"}` }).run(pool), squares);
    assertResult(await db.select('images', { width: db.conditions.eq(db.sql`${"height"}`) }).run(pool), squares);
  });

  test('selectOne', async () => {
    const book = await db.selectOne('books', { authorId: 2 }, { order: { by: 'createdAt', direction: 'DESC' }, offset: 1 }).run(pool);
    assertType<s.books.JSONSelectable | undefined>()(book);
    assertResult(book, cholera);
  });

  test('selectExactlyOne', async () => {
    const author = await db.selectExactlyOne('authors', { id: 1 }).run(pool);
    assertType<s.authors.JSONSelectable>()(author);
    assertResult(author, austen);
  });

  test('nothing found (issue #149)', async () => {
    assertResult(await db.select('books', { id: -1 }).run(pool), []);
    assertResult(await db.selectOne('books', { id: -1 }).run(pool), undefined);
    assertResult(await db.count('books', { id: -1 }).run(pool), 0);

    const query = db.selectExactlyOne('books', { id: -1 });
    await assert.rejects(query.run(pool), (err: any) => err instanceof db.NotExactlyOneError && Object.is(err.query, query));
  });

  test('undefined is a type error, and matches nothing (issue #97)', async () => {
    // @ts-expect-error
    assertResult(await db.select('authors', { name: undefined }).run(pool), []);
  });

  test('from views', async () => {
    await pool.query('REFRESH MATERIALIZED VIEW "matBooks"');
    assertResult(await db.selectOne('matBooks', { title: 'Pride and Prejudice' }).run(pool), { name: 'Jane Austen', title: 'Pride and Prejudice' });
    assertResult(await db.selectOne('testview', { id: 4 }).run(pool), ferrante);
  });

  test('column name with spaces (issue #122)', async () => {
    await db.insert('tableWithColumnWithSpaces', { 'column name has spaces': 'x' }).run(pool);
    const row = await db.selectOne('tableWithColumnWithSpaces', { 'column name has spaces': 'x' }, { columns: ['column name has spaces'] }).run(pool);
    assertType<{ 'column name has spaces': string | null } | undefined>()(row);
    assertResult(row, { 'column name has spaces': 'x' });
  });
});

describe('columns', () => {
  test('given inline', async () => {
    const book = await db.selectOne('books', { id: 1 }, { columns: ['id', 'title'] }).run(pool);
    assertType<{ id: number; title: string | null } | undefined>()(book);
    assertResult(book, { id: 1, title: 'Pride and Prejudice' });
  });

  test('given as a variable (issue #135)', async () => {
    const columns: ('id' | 'title')[] = ['id', 'title'];
    const books = await db.select('books', { id: 1 }, { columns }).run(pool);
    assertType<{ id: number; title: string | null }[]>()(books);
    assertResult(books, [{ id: 1, title: 'Pride and Prejudice' }]);
  });

  test('given as a readonly variable (issue #135)', async () => {
    const columns = ['id', 'title'] as const;
    const books = await db.select('books', { id: 1 }, { columns }).run(pool);
    assertType<{ id: number; title: string | null }[]>()(books);
    assertResult(books, [{ id: 1, title: 'Pride and Prejudice' }]);
  });

  test('none', async () => {
    const authors = await db.select('authors', { id: 1 }, { columns: [] }).run(pool);
    assertType<{}[]>()(authors);
    assert.deepEqual(authors, [{}]);
  });
});

describe('a column named result', () => {
  // we used to name the output of our own queries `result` too (now it's `zapatos_result`), and the two got confused
  const rows: s.testResults.JSONSelectable[] = [{ id: 1, result: 'pass' }, { id: 2, result: 'fail' }, { id: 3, result: 'pass' }];
  before(() => db.insert('testResults', rows.map(({ result }) => ({ result }))).run(pool));

  const byResult = { by: 'result', direction: 'ASC' } as const;
  const lateral = { author: db.selectExactlyOne('authors', { id: db.parent('id') }, { columns: ['id'] }) };
  const [pass1, fail2, pass3] = rows.map(row => ({ ...row, author: { id: row.id } }));

  test('order', async () => {
    assertResult(await db.select('testResults', db.all, { order: [byResult, byId] }).run(pool), [rows[1], rows[0], rows[2]]);
    assertResult(await db.select('testResults', db.all, { order: [byResult, byId], lateral }).run(pool), [fail2, pass1, pass3]);
    assertResult(await db.select('testResults', db.all, { order: [byResult, byId], alias: 'tr', lateral }).run(pool), [fail2, pass1, pass3]);
  });

  test('columns and extras', async () => {
    const query = db.select('testResults', { id: 2 }, { columns: ['result'], extras: { alias: 'result' }, lateral });
    assertResult(await query.run(pool), [{ result: 'fail', alias: 'fail', author: { id: 2 } }]);
  });

  test('conditions', async () => {
    assertResult(await db.select('testResults', { result: 'fail' }).run(pool), [rows[1]]);
    assertResult(await db.select('testResults', { result: 'fail' }, { lateral }).run(pool), [fail2]);
    assertResult(await db.select('testResults', { result: db.conditions.like('p%'), id: 3 }, { lateral }).run(pool), [pass3]);
    assertResult(await db.count('testResults', { result: 'pass' }, { lateral }).run(pool), 2);
  });

  test('conditions within and, or, not and sql', async () => {
    const { and, or, not, eq } = db.conditions;
    assertResult(await db.select('testResults', or({ result: 'fail' }, { id: 3 }), { order: byId, lateral }).run(pool), [fail2, pass3]);
    assertResult(await db.select('testResults', and({ result: 'pass' }, not({ id: 1 })), { lateral }).run(pool), [pass3]);
    assertResult(await db.select('testResults', { result: not(eq('pass')) }, { lateral }).run(pool), [fail2]);
    assertResult(await db.select('testResults', db.sql`${"result"} = ${db.param('fail')}`, { lateral }).run(pool), [fail2]);
  });

  test('aggregates', async () => {
    assertResult(await db.count('testResults', { result: 'pass' }, { column: 'result', lateral }).run(pool), 2);
  });

  test('insert, upsert, update and deletes', async () => {
    const inserted = await db.insert('testResults', { result: 'new' }, { returning: ['result'] }).run(pool);
    assertResult(inserted, { result: 'new' });
    assertResult(await db.update('testResults', { result: 'newer' }, { result: 'new' }, { returning: ['result'] }).run(pool), [{ result: 'newer' }]);
    const upserted = await db.upsert('testResults', { id: 1, result: 'pass' }, 'id', { returning: ['result'] }).run(pool);
    assertResult(upserted, { result: 'pass', $action: 'UPDATE' });
    assertResult(await db.deletes('testResults', { result: 'newer' }, { returning: ['result'] }).run(pool), [{ result: 'newer' }]);
  });

  test('distinct and groupBy', async () => {
    assertResult(await db.select('testResults', db.all, { distinct: 'result', order: [byResult, byId], lateral }).run(pool), [fail2, pass1]);
    assertResult(await db.select('testResults', db.all, { distinct: ['result'], order: [byResult, byId] }).run(pool), [rows[1], rows[0]]);

    const extras = { howMany: db.sql<db.SQL, number>`count(*)` };
    const grouped = await db.select('testResults', db.all, { columns: ['result'], extras, groupBy: 'result', having: { result: 'pass' }, order: byResult }).run(pool);
    assertResult(grouped, [{ result: 'pass', howMany: 2 }]);
  });

  test('in parent()', async () => {
    const same = db.select('testResults', { result: db.parent() }, { alias: 'other', order: byId, columns: ['id'], lateral });
    const result = await db.selectOne('testResults', { id: 1 }, { columns: ['result'], lateral: { same } }).run(pool);
    assertResult(result, { result: 'pass', same: [{ id: 1, author: { id: 1 } }, { id: 3, author: { id: 3 } }] });
  });
});

describe('extras', () => {
  test('alongside all columns', async () => {
    const book = await db.selectOne('books', { id: 1 }, {
      extras: {
        titleLength: db.sql<s.books.SQL, number | null>`char_length(${"title"})`,
        aliasedTitle: 'title',  // equivalent to db.sql`${"title"}`
        aliasedId: 'id',
      },
    }).run(pool);
    assertType<s.books.JSONSelectable & { titleLength: number | null; aliasedTitle: string | null; aliasedId: number } | undefined>()(book);
    assertResult(book, { ...pride, titleLength: 19, aliasedTitle: 'Pride and Prejudice', aliasedId: 1 });
  });

  test('without columns', async () => {
    const authors = await db.select('authors', { id: 1 }, {
      columns: [],
      extras: { idPlusOne: db.sql<db.SQL, number>`${"id"} + 1` },
    }).run(pool);
    assertType<{ idPlusOne: number }[]>()(authors);
    assertResult(authors, [{ idPlusOne: 2 }]);
  });

  test('aggregate', async () => {
    const result = await db.selectOne('books', db.all, {
      columns: [],
      extras: { longest: db.sql<s.books.SQL, number>`max(char_length(${"title"}))` },
    }).run(pool);
    assertResult(result, { longest: 29 });
  });
});

describe('ORDER BY, LIMIT and OFFSET (issue #89)', () => {
  const ids = async (options: Pick<NonNullable<Parameters<typeof db.select<'books', undefined, undefined, undefined>>[2]>, 'order' | 'limit' | 'offset' | 'withTies'>) =>
    (await db.select('books', db.all, options).run(pool)).map(book => book.id);

  test('order', async () => {
    assertResult(await ids({ order: { by: 'id', direction: 'DESC' } }), [4, 3, 2, 1]);
    assertResult(await ids({ order: [{ by: 'authorId', direction: 'DESC' }, { by: 'id', direction: 'ASC' }] }), [4, 2, 3, 1]);
    assertResult(await ids({ order: { by: db.sql<s.books.SQL>`- ${"id"}`, direction: 'ASC' } }), [4, 3, 2, 1]);
  });

  test('an empty order has no effect', async () => {
    assert.equal(db.select('books', db.all, { order: [] }).compile().text, db.select('books', db.all).compile().text);
    assertResult((await ids({ order: [] })).sort(), [1, 2, 3, 4]);
    assertResult((await ids({ order: [], limit: 2 })).length, 2);
  });

  test('order of nulls', async () => {
    assertResult((await ids({ order: { by: 'title', direction: 'ASC', nulls: 'FIRST' } }))[0], 4);
    assertResult((await ids({ order: { by: 'title', direction: 'ASC', nulls: 'LAST' } }))[3], 4);
  });

  test('limit and offset', async () => {
    assertResult(await ids({ limit: 2, order: byId }), [1, 2]);
    assertResult(await ids({ offset: 3, order: byId }), [4]);
    assertResult(await ids({ limit: 2, offset: 1, order: byId }), [2, 3]);
  });

  test('withTies', async () => {
    const byAuthor = { by: 'authorId', direction: 'ASC' } as const;
    assertResult(await ids({ limit: 1, withTies: true, order: byAuthor }), [1]);
    assertResult((await ids({ limit: 2, withTies: true, order: byAuthor })).sort(), [1, 2, 3]);
    assertResult((await ids({ limit: 1, offset: 1, withTies: true, order: byAuthor })).sort(), [2, 3]);
  });
});

describe('DISTINCT, GROUP BY and HAVING', () => {
  const columns: 'authorId'[] = ['authorId'];
  const byAuthor = { by: 'authorId', direction: 'ASC' } as const;

  test('distinct', async () => {
    // to_jsonb results aren't in the ORDER BY, so we can't order these in the database
    const authorIds = await db.select('books', db.all, { distinct: true, columns }).run(pool);
    assertResult(authorIds.map(b => b.authorId).sort(), [1, 2, 3]);
  });

  test('distinct on a column', async () => {
    const books = await db.select('books', db.all, { distinct: 'authorId', order: [byAuthor, { by: 'id', direction: 'DESC' }] }).run(pool);
    assertResult(books, [pride, solitude, untitled]);
  });

  test('distinct on several columns', async () => {
    const books = await db.select('books', db.all, { distinct: ['authorId', 'title'], order: [byAuthor, { by: 'title', direction: 'ASC' }] }).run(pool);
    assertResult(books, [pride, cholera, solitude, untitled]);
  });

  test('distinct on a SQLFragment', async () => {
    const isEven = db.sql<s.books.SQL>`${"id"} % 2`;
    const books = await db.select('books', db.all, { distinct: isEven, order: [{ by: isEven, direction: 'ASC' }, byId] }).run(pool);
    assertResult(books, [cholera, pride]);
  });

  test('empty distinct and groupBy have no effect', async () => {
    const plain = db.select('books', db.all, { order: byId });
    for (const empty of [{ distinct: [] }, { groupBy: [] }, { distinct: [], groupBy: [] }]) {
      const query = db.select('books', db.all, { ...empty, order: byId });
      assert.equal(query.compile().text, plain.compile().text);
      assertResult(await query.run(pool), [pride, cholera, solitude, untitled]);
    }
  });

  const extras = { howMany: db.sql<s.books.SQL, number>`count(*)` };

  test('groupBy a column', async () => {
    const result = await db.select('books', db.all, { columns: ['authorId'], extras, groupBy: 'authorId', order: byAuthor }).run(pool);
    assertType<{ authorId: number; howMany: number }[]>()(result);
    assertResult(result, [{ authorId: 1, howMany: 1 }, { authorId: 2, howMany: 2 }, { authorId: 3, howMany: 1 }]);
  });

  test('groupBy several columns, with having', async () => {
    const result = await db.select('books', db.all, { columns: [], extras, groupBy: ['authorId', 'title'], having: { authorId: 2 } }).run(pool);
    assertResult(result, [{ howMany: 1 }, { howMany: 1 }]);
  });

  test('groupBy and having with SQLFragments', async () => {
    const result = await db.select('books', db.all, {
      columns: [], extras, groupBy: db.sql`${"authorId"} + 1`, having: db.sql`count(*) > 1`,
    }).run(pool);
    assertResult(result, [{ howMany: 2 }]);
  });
});

describe('aggregates', () => {
  test('count, sum, avg, min and max', async () => {
    const column = 'id';
    const count = await db.count('books', db.all).run(pool);
    assertType<number>()(count);
    assertResult(count, 4);
    assertResult(await db.count('books', db.all, { column: 'title' }).run(pool), 3);  // nulls aren't counted
    assertResult(await db.sum('books', { authorId: 2 }, { column }).run(pool), 5);
    assertResult(await db.avg('books', { authorId: 2 }, { column }).run(pool), 2.5);
    assertResult(await db.min('books', { authorId: 2 }, { column }).run(pool), 2);
    assertResult(await db.max('books', { authorId: 2 }, { column }).run(pool), 3);
  });

  test('of nothing', async () => {
    const column = 'id', nowhere = { id: -1 };
    assertResult(await db.count('books', nowhere, { column }).run(pool), 0);
    for (const aggregate of [db.sum, db.avg]) {
      const result = await aggregate('books', nowhere, { column }).run(pool);
      assertType<number | null>()(result);
      assertResult(result, null);
    }
    for (const aggregate of [db.min, db.max]) {
      const result = await aggregate('books', nowhere, { column }).run(pool);
      assertType<number | null>()(result);
      assertResult(result, null);
    }
  });

  test("min and max return the column's own type", async () => {
    const title = await db.max('books', db.all, { column: 'title' }).run(pool);
    assertType<string | null>()(title);
    assertResult(title, 'Pride and Prejudice');

    // as for select, this is a string from JSON, not a Date
    const createdAt = await db.min('books', db.all, { column: 'createdAt' }).run(pool);
    assertType<db.TimestampTzString | null>()(createdAt);
    assertResult(createdAt, pride.createdAt);

    const id = await db.max('books', db.all, { column: 'id', alias: 'b' }).run(pool);
    assertType<number | null>()(id);
    assertResult(id, 4);

    const party = await db.min('US.representatives', db.all, { column: 'party' }).run(pool);
    assertType<s.US.parties | null>()(party);
    assertResult(party, null);

    assertResult(await db.max('books', db.all, { column: 'title' }).copy().run(pool), 'Pride and Prejudice');
  });

  test('min and max, nested', async () => {
    const where = { authorId: db.parent('id') };
    const latest = db.max('books', where, { column: 'createdAt' });
    const authors = await db.select('authors', db.all, {
      columns: ['id'], order: byId, lateral: { latest, firstTitle: db.min('books', where, { column: 'title' }) },
    }).run(pool);
    assertType<{ id: number; latest: db.TimestampTzString | null; firstTitle: string | null }[]>()(authors);
    assertResult(authors, [
      { id: 1, latest: pride.createdAt, firstTitle: pride.title },
      { id: 2, latest: solitude.createdAt, firstTitle: cholera.title },
      { id: 3, latest: untitled.createdAt, firstTitle: null },
      { id: 4, latest: null, firstTitle: null },
    ]);

    // passed through
    const passedThrough = await db.selectOne('authors', { id: 1 }, { lateral: latest }).run(pool);
    assertType<db.TimestampTzString | null | undefined>()(passedThrough);
    assertResult(passedThrough, pride.createdAt);
    assertResult(await db.select('authors', { id: 1 }, { lateral: latest }).run(pool), [pride.createdAt]);

    // in SQL, a nested result is an ordinary value, not JSON
    const since = db.sql`"lateral_latest".zapatos_result >= ${db.param(solitude.createdAt)}::timestamptz`;
    assertResult(await db.count('authors', since, { lateral: { latest } }).run(pool), 2);
    const lastIds = { lastId: db.max('books', where, { column: 'id' }) };
    assertResult(await db.sum('authors', db.all, { column: 'zapatos_result' as any, lateral: lastIds }).run(pool), 8);
  });

  test('sum and avg need a number column', async () => {
    const one = { interval: '1 hour', money: 5, int8: 3, numeric: 1.5 };
    await db.insert('stringreturning', [one, one, {}]).run(pool);

    assertResult(await db.sum('stringreturning', db.all, { column: 'int8' }).run(pool), 6);
    assertResult(await db.sum('stringreturning', db.all, { column: 'numeric' }).run(pool), 3);
    assertResult(await db.avg('stringreturning', db.all, { column: 'numeric' }).run(pool), 1.5);

    // Postgres can aggregate these, but the results aren't numbers (we rely on the types to prevent this)
    // @ts-expect-error
    db.sum('stringreturning', db.all, { column: 'money' });
    // @ts-expect-error
    db.sum('stringreturning', db.all, { column: 'interval' });
    // @ts-expect-error
    db.avg('stringreturning', db.all, { column: 'interval' });
    // Postgres can't aggregate this
    // @ts-expect-error
    await assert.rejects(db.sum('books', db.all, { column: 'title' }).run(pool), /function sum\(text\) does not exist/);

    // min and max are fine
    assertResult(await db.max('stringreturning', db.all, { column: 'money' }).run(pool), '$5.00');
    assertResult(await db.max('stringreturning', db.all, { column: 'interval' }).run(pool), '01:00:00');
  });

  test('NaN in the database is still a number', async () => {
    await db.truncate('stringreturning').run(pool);
    await db.insert('stringreturning', { numeric: db.sql`'NaN'` }).run(pool);
    assertResult(await db.sum('stringreturning', db.all, { column: 'numeric' }).run(pool), NaN);
  });

  test('with an alias and lateral queries', async () => {
    const author = db.selectExactlyOne('authors', { id: db.parent('authorId') });
    const byGabriel = db.sql`"lateral_author".zapatos_result->>'name' LIKE 'Gabriel%'`;
    assertResult(await db.count('books', byGabriel, { alias: 'b', lateral: { author } }).run(pool), 2);
    assertResult(await db.count('books', byGabriel, { alias: 'b', lateral: { author }, column: 'title' }).run(pool), 2);
    assertResult(await db.sum('books', byGabriel, { alias: 'b', lateral: { author }, column: 'id' }).run(pool), 5);
  });

  test('lateral must be an object, not a single query', () => {
    const author = db.selectExactlyOne('authors', { id: db.parent('authorId') });
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { lateral: author }), /^Error: .*`lateral` option .*`count`/);
    // @ts-expect-error
    assert.throws(() => db.sum('books', db.all, { column: 'id', lateral: author }), /^Error: .*`lateral` option .*`sum`/);
  });

  test('columns is a deprecated alternative to column', async () => {
    const columns = ['id'] as const, where = { authorId: 2 };
    assertResult(await db.count('books', db.all, { columns: ['title'] }).run(pool), 3);
    assertResult(await db.sum('books', where, { columns }).run(pool), 5);
    assertResult(await db.avg('books', where, { columns }).run(pool), 2.5);
    assertResult(await db.min('books', where, { columns }).run(pool), 2);

    const title = await db.max('books', db.all, { columns: ['title'] }).run(pool);
    assertType<string | null>()(title);
    assertResult(title, 'Pride and Prejudice');

    // @ts-expect-error -- not a number column
    db.sum('stringreturning', db.all, { columns: ['money'] });

    assert.deepEqual(db.max('books', where, { column: 'id' }).compile(), db.max('books', where, { columns }).compile());
  });

  test('sum, avg, min and max need exactly one column', () => {
    const variable: 'id'[] = ['id', 'id'], both = /^Error: .*`column` or `columns`, not both/;
    // these are separate loops because the types differ, and we want to be sure we get the right type errors
    for (const [name, aggregate] of Object.entries({ sum: db.sum, avg: db.avg })) {
      const oneColumn = new RegExp(`^Error: .*\`${name}\`.* one column`);
      aggregate('books', db.all, { column: 'id' });  // OK
      // @ts-expect-error -- options are required
      assert.throws(() => aggregate('books', db.all), oneColumn);
      // @ts-expect-error -- column is required
      assert.throws(() => aggregate('books', db.all, {}), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { alias: 'b' }), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { column: undefined }), oneColumn);
      // @ts-expect-error -- arrays are for columns
      assert.throws(() => aggregate('books', db.all, { column: ['id'] }), oneColumn);
      // @ts-expect-error -- no such column
      aggregate('books', db.all, { column: 'name' });

      // the old way
      aggregate('books', db.all, { columns: ['id'] });  // OK
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { columns: [] }), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { columns: ['id', 'authorId'] }), oneColumn);
      // @ts-expect-error -- there's no telling how many there are
      assert.throws(() => aggregate('books', db.all, { columns: variable }), oneColumn);
      // @ts-expect-error -- no such column
      aggregate('books', db.all, { columns: ['name'] });

      // @ts-expect-error -- one or the other
      assert.throws(() => aggregate('books', db.all, { column: 'id', columns: ['id'] }), both);
    }
    for (const [name, aggregate] of Object.entries({ min: db.min, max: db.max })) {
      const oneColumn = new RegExp(`^Error: .*\`${name}\`.* one column`);
      aggregate('books', db.all, { column: 'id' });  // OK
      // @ts-expect-error -- options are required
      assert.throws(() => aggregate('books', db.all), oneColumn);
      // @ts-expect-error -- column is required
      assert.throws(() => aggregate('books', db.all, {}), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { alias: 'b' }), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { column: undefined }), oneColumn);
      // @ts-expect-error -- arrays are for columns
      assert.throws(() => aggregate('books', db.all, { column: ['id'] }), oneColumn);
      // @ts-expect-error -- no such column
      aggregate('books', db.all, { column: 'name' });

      // the old way
      aggregate('books', db.all, { columns: ['id'] });  // OK
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { columns: [] }), oneColumn);
      // @ts-expect-error
      assert.throws(() => aggregate('books', db.all, { columns: ['id', 'authorId'] }), oneColumn);
      // @ts-expect-error -- there's no telling how many there are
      assert.throws(() => aggregate('books', db.all, { columns: variable }), oneColumn);
      // @ts-expect-error -- no such column
      aggregate('books', db.all, { columns: ['name'] });

      // @ts-expect-error -- one or the other
      assert.throws(() => aggregate('books', db.all, { column: 'id', columns: ['id'] }), both);
    }
  });

  test('count takes at most one column', () => {
    const oneColumn = /^Error: .*`count`.* one column/, variable: 'id'[] = ['id', 'id'];
    db.count('books', db.all, {});  // OK
    // @ts-expect-error -- arrays are for columns
    assert.throws(() => db.count('books', db.all, { column: ['id'] }), oneColumn);
    // @ts-expect-error -- no such column
    db.count('books', db.all, { column: 'name' });

    // the old way
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { columns: [] }), oneColumn);
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { columns: ['authorId', 'title'] }), oneColumn);
    // @ts-expect-error -- there's no telling how many there are
    assert.throws(() => db.count('books', db.all, { columns: variable }), oneColumn);
    // @ts-expect-error -- no such column
    db.count('books', db.all, { columns: ['name'] });

    // @ts-expect-error -- one or the other
    assert.throws(() => db.count('books', db.all, { column: 'id', columns: ['id'] }), /^Error: .*`column` or `columns`, not both/);
  });

  test('other options for select are not supported', () => {
    // these would be errors in Postgres, or be ignored, or give a misleading answer
    const unsupported = (option: string) => new RegExp(`^Error: .*\`${option}\` option .*\`(count|sum)\``);

    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { limit: 2 }), unsupported('limit'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { offset: 1 }), unsupported('offset'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { limit: 2, withTies: true, column: 'id' }), unsupported('(limit|withTies)'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { order: byId }), unsupported('order'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { distinct: true, column: 'authorId' }), unsupported('distinct'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { groupBy: 'authorId' }), unsupported('groupBy'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { having: { id: 1 } }), unsupported('having'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { extras: { name: 'title' } }), unsupported('extras'));
    // @ts-expect-error
    assert.throws(() => db.count('books', db.all, { lock: { for: 'UPDATE' } }), unsupported('lock'));

    // @ts-expect-error
    assert.throws(() => db.sum('books', db.all, { column: 'id', limit: 2 }), unsupported('limit'));
    // @ts-expect-error
    assert.throws(() => db.sum('books', db.all, { column: 'id', groupBy: 'authorId' }), unsupported('groupBy'));

    // TypeScript lets extra properties through when they're not in an object literal, so it's as well that we check
    const options = { column: 'id', limit: 2 } as const;
    assert.throws(() => db.count('books', db.all, options), unsupported('limit'));
  });

  test('of zero', async () => {
    const column = 'count';
    await db.insert('nameCounts', { name: 'a', count: 0 }).run(pool);
    for (const aggregate of [db.sum, db.avg]) assertResult(await aggregate('nameCounts', db.all, { column }).run(pool), 0);
    for (const aggregate of [db.min, db.max]) assertResult(await aggregate('nameCounts', db.all, { column }).run(pool), 0);
  });
});

describe('locking', () => {
  test('one lock', async () => {
    assertResult(await db.select('authors', { id: 1 }, { lock: { for: 'NO KEY UPDATE' } }).run(pool), [austen]);
    assertResult(await db.select('authors', { id: 1 }, { lock: { for: 'UPDATE', of: 'authors', wait: 'NOWAIT' } }).run(pool), [austen]);
    assertResult(await db.select('authors', { id: 1 }, { alias: 'a', lock: { for: 'SHARE', of: 'a' } }).run(pool), [austen]);
  });

  test('locks take effect', async () => {
    await db.readCommitted(pool, async txnClient => {
      await db.select('authors', { id: 1 }, { lock: { for: 'UPDATE' } }).run(txnClient);

      const others = await db.select('authors', db.all, { order: byId, lock: { for: 'UPDATE', wait: 'SKIP LOCKED' } }).run(pool);
      assertResult(others, [marquez, adams, ferrante]);

      await assert.rejects(
        db.select('authors', { id: 1 }, { lock: { for: 'UPDATE', wait: 'NOWAIT' } }).run(pool),
        (err: any) => db.isDatabaseError(err, 'ObjectNotInPrerequisiteState_LockNotAvailable')
      );
    });
  });

  test('several locks', () => {
    // senseless, but produces valid SQL
    const { text } = db.select('authors', db.all, {
      lock: [
        { for: 'UPDATE', of: ['authors', 'books'], wait: 'SKIP LOCKED' },
        { for: 'SHARE', of: 'tags' },
      ],
    }).compile();
    assert.ok(text.includes(' FOR UPDATE OF "authors", "books" SKIP LOCKED FOR SHARE OF "tags")'), text);
  });

  test('of no tables: no lock', async () => {
    const plain = db.select('authors', { id: 1 }).compile().text;
    const query = db.select('authors', { id: 1 }, { lock: { for: 'UPDATE', of: [] } });
    assert.equal(query.compile().text, plain);  // and not FOR UPDATE, which would lock all tables
    assertResult(await query.run(pool), [austen]);
    assert.equal(db.select('authors', { id: 1 }, { lock: { for: 'UPDATE', of: [], wait: 'NOWAIT' } }).compile().text, plain);

    // other locks are unaffected
    const { text } = db.select('authors', { id: 1 }, { lock: [{ for: 'UPDATE', of: [] }, { for: 'SHARE', of: 'authors' }] }).compile();
    assert.equal(text, db.select('authors', { id: 1 }, { lock: { for: 'SHARE', of: 'authors' } }).compile().text);
  });

  test('in another schema (issue #118)', async () => {
    const [{ updatedAt: _, ...inserted }] = await db.insert('UK.constituencies', [{ constituencyName: 'Exeter', nation: 'England' }]).run(pool);
    assertResult(inserted, { constituencyId: 1, constituencyName: 'Exeter', nation: 'England' });

    const columns: 'constituencyId'[] = ['constituencyId'];
    const expected = [{ constituencyId: 1 }];
    assertResult(await db.select('UK.constituencies', db.all, { columns, lock: { for: 'NO KEY UPDATE' } }).run(pool), expected);
    assertResult(await db.select('UK.constituencies', db.all, { columns, alias: 'uc', lock: { for: 'UPDATE', of: 'uc', wait: 'NOWAIT' } }).run(pool), expected);
    assertResult(await db.select('UK.constituencies', db.all, { columns, lock: { for: 'UPDATE', of: 'constituencies' } }).run(pool), expected);

    // @ts-expect-error -- Postgres doesn't allow a schema name here
    db.select('UK.constituencies', db.all, { lock: { for: 'UPDATE', of: 'UK.constituencies' } });
    // @ts-expect-error -- not a table or this query's alias
    db.select('UK.constituencies', db.all, { alias: 'cons', lock: { for: 'UPDATE', of: 'con' } });
  });
});
