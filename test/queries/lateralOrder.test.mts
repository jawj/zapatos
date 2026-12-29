// sorting by the results of queries nested using the `lateral` option

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { adams, austen, marquez, resetLibrary } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
await resetLibrary(pool);

const byId = { by: 'id', direction: 'ASC' } as const;
const columns = ['id'] as const;
const author = db.selectExactlyOne('authors', { id: db.parent('authorId') }, { columns });
const firstBook = db.selectOne('books', { authorId: db.parent('id') }, { columns, order: byId });
const latestBook = db.selectOne('books', { authorId: db.parent('id') }, { columns, order: { by: 'id', direction: 'DESC' } });
const bookCount = db.count('books', { authorId: db.parent('id') });
const maxTitleless = db.max('books', { authorId: db.parent('id'), title: db.conditions.isNull }, { columns: ['id'] });

const ids = (rows: { id: number }[]) => rows.map(row => row.id);

describe('by a column of a single-row query', () => {
  test('that is not selected', async () => {
    const result = await db.select('books', db.all, {
      columns,
      lateral: { author },
      order: [{ lateral: 'author', by: 'name', direction: 'ASC' }, byId],
    }).run(pool);
    assertType<{ id: number; author: { id: number } }[]>()(result);
    // Douglas, Gabriel (twice), Jane; and nothing extra in the output
    assertResult(result, [{ id: 4, author: { id: 3 } }, { id: 2, author: { id: 2 } }, { id: 3, author: { id: 2 } }, { id: 1, author: { id: 1 } }]);
  });

  test('with order given first, and the nested query inline', async () => {
    const result = await db.select('books', db.all, {
      order: [{ lateral: 'who', by: 'name', direction: 'DESC' }, { by: 'id', direction: 'DESC' }],
      columns,
      lateral: { who: db.selectOne('authors', { id: db.parent('authorId') }, { alias: 'a', columns: ['name'] }) },
    }).run(pool);
    assertType<{ id: number; who: { name: string } | null }[]>()(result);
    assertResult(result, [
      { id: 1, who: { name: austen.name } }, { id: 3, who: { name: marquez.name } },
      { id: 2, who: { name: marquez.name } }, { id: 4, who: { name: adams.name } },
    ]);
  });

  test('by several columns, of several queries', async () => {
    const lateral = { firstBook, latestBook, bookCount };
    // number of books: 1, 2, 1, 0; first books: 1, 2, 4, none; latest books: 1, 3, 4, none
    const query = db.select('authors', db.all, {
      columns, lateral,
      order: [
        { lateral: 'bookCount', direction: 'DESC' },
        { lateral: 'latestBook', by: 'authorId', direction: 'DESC' },
        { lateral: 'firstBook', by: 'title', direction: 'ASC' },
        { lateral: 'firstBook', by: 'id', direction: 'ASC' },
        byId,
      ],
    });
    assert.deepEqual(ids(await query.run(pool)), [2, 3, 1, 4]);

    const { text } = query.compile();
    assert.ok(text.includes('ORDER BY "lateral_bookCount".zapatos_result DESC, "lateral_latestBook".zapatos_order_2 DESC, "lateral_firstBook".zapatos_order_3 ASC, "lateral_firstBook".zapatos_order_4 ASC, "id" ASC'), text);
  });

  test('nulls, whether in the column or because there is no row', async () => {
    // latest titles: Pride, One Hundred, null, no book
    const lateral = { latestBook };
    const run = (nulls: 'FIRST' | 'LAST') => db.select('authors', db.all, {
      columns, lateral, order: [{ lateral: 'latestBook', by: 'title', direction: 'ASC', nulls }, byId],
    }).run(pool);
    assert.deepEqual(ids(await run('LAST')), [2, 1, 3, 4]);
    assert.deepEqual(ids(await run('FIRST')), [3, 4, 2, 1]);
  });

  test('with limit, offset, conditions and selectOne', async () => {
    const order = [{ lateral: 'author', by: 'name', direction: 'ASC' }, byId] as const;
    const page = await db.select('books', { id: db.conditions.gt(1) }, { columns, lateral: { author }, order: [...order], limit: 1, offset: 1 }).run(pool);
    assert.deepEqual(ids(page), [2]);
    const first = await db.selectOne('books', db.all, { columns, lateral: { author }, order: [...order] }).run(pool);
    assertResult(first, { id: 4, author: { id: 3 } });
  });

  test('of the same table', async () => {
    const employees = await db.insert('employees', [{ name: 'Zoe' }, { name: 'Abe' }]).run(pool);
    const [zoe, abe] = ids(employees);
    await db.insert('employees', [{ name: 'Cy', managerId: zoe }, { name: 'Di', managerId: abe }]).run(pool);
    const manager = db.selectOne('employees', { id: db.parent('managerId') }, { alias: 'managers' });
    const result = await db.select('employees', { managerId: db.conditions.isNotNull }, {
      columns: ['name'], lateral: { manager }, order: { lateral: 'manager', by: 'name', direction: 'ASC' },
    }).run(pool);
    assert.deepEqual(result.map(row => row.name), ['Di', 'Cy']);
  });

  test('of a table in another schema', async () => {
    await db.insert('US.states', [{ stateId: 'NY', stateName: 'New York' }, { stateId: 'GA', stateName: 'Georgia' }]).run(pool);
    await db.insert('US.districts', [{ stateId: 'NY', ordinality: 1 }, { stateId: 'GA', ordinality: 2 }]).run(pool);
    const result = await db.select('US.districts', db.all, {
      columns: ['ordinality'],
      lateral: { state: db.selectExactlyOne('US.states', { stateId: db.parent('stateId') }, { columns: ['stateId'] }) },
      order: { lateral: 'state', by: 'stateName', direction: 'ASC' },
    }).run(pool);
    assertResult(result, [{ ordinality: 2, state: { stateId: 'GA' } }, { ordinality: 1, state: { stateId: 'NY' } }]);
  });

  test('timestamps are sorted as times, not text', async () => {
    const client = await pool.connect();
    try {
      // the clocks go back in between these, so the later one has the earlier local time
      await client.query(`BEGIN; SET LOCAL timezone = 'Europe/London'`);
      await db.insert('emailAuthentication', [
        { email: 'early', lastFailedLogin: '2020-10-25T00:45:00+00:00' }, { email: 'late', lastFailedLogin: '2020-10-25T01:15:00+00:00' },
      ]).run(client);
      const result = await db.select('emailAuthentication', db.all, {
        columns: ['email'],
        lateral: { self: db.selectExactlyOne('emailAuthentication', { email: db.parent('email') }, { alias: 'self', columns: ['lastFailedLogin'] }) },
        order: { lateral: 'self', by: 'lastFailedLogin', direction: 'ASC' },
      }).run(client);
      assertResult(result, [
        { email: 'early', self: { lastFailedLogin: '2020-10-25T01:45:00+01:00' } },
        { email: 'late', self: { lastFailedLogin: '2020-10-25T01:15:00+00:00' } },
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('by an aggregate', () => {
  test('max of timestamps, sorted as times, not text', async () => {
    const client = await pool.connect();
    try {
      // the clocks go back in between these, so the later one has the earlier local time
      await client.query(`BEGIN; SET LOCAL timezone = 'Europe/London'`);
      await db.insert('emailAuthentication', [
        { email: 'early', lastFailedLogin: '2020-10-25T00:45:00+00:00' }, { email: 'late', lastFailedLogin: '2020-10-25T01:15:00+00:00' },
      ]).run(client);
      const result = await db.select('emailAuthentication', db.all, {
        columns: ['email'],
        lateral: { last: db.max('emailAuthentication', { email: db.parent('email') }, { alias: 'self', columns: ['lastFailedLogin'] }) },
        order: { lateral: 'last', direction: 'ASC' },
      }).run(client);
      assertResult(result, [{ email: 'early', last: '2020-10-25T01:45:00+01:00' }, { email: 'late', last: '2020-10-25T01:15:00+00:00' }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  test('count', async () => {
    const result = await db.select('authors', db.all, { columns, lateral: { bookCount }, order: [{ lateral: 'bookCount', direction: 'DESC' }, byId] }).run(pool);
    assertType<{ id: number; bookCount: number }[]>()(result);
    assertResult(result, [{ id: 2, bookCount: 2 }, { id: 1, bookCount: 1 }, { id: 3, bookCount: 1 }, { id: 4, bookCount: 0 }]);
  });

  test('null', async () => {
    const result = await db.select('authors', db.all, { columns, lateral: { maxTitleless }, order: [{ lateral: 'maxTitleless', direction: 'DESC', nulls: 'LAST' }, byId] }).run(pool);
    assertResult(result, [{ id: 3, maxTitleless: 4 }, { id: 1, maxTitleless: null }, { id: 2, maxTitleless: null }, { id: 4, maxTitleless: null }]);
  });
});

test('at several levels', async () => {
  const result = await db.select('authors', { id: db.conditions.lte(2) }, {
    columns,
    lateral: {
      bookCount,
      firstBook: db.selectOne('books', { authorId: db.parent('id') }, {
        columns,
        lateral: { author, tagCount: db.count('tags', { bookId: db.parent('id') }) },
        order: [{ lateral: 'author', by: 'name', direction: 'ASC' }, { lateral: 'tagCount', direction: 'ASC' }],
      }),
    },
    order: { lateral: 'firstBook', by: 'title', direction: 'ASC' },
  }).run(pool);
  // the first (and only) of Austen's books, and whichever of García Márquez's has fewest tags
  assertResult(result, [
    { id: 2, bookCount: 2, firstBook: { id: 3, author: { id: 2 }, tagCount: 0 } },
    { id: 1, bookCount: 1, firstBook: { id: 1, author: { id: 1 }, tagCount: 2 } },
  ]);
});

test('nested queries can be reused and copied', async () => {
  const compiled = () => author.copy({ parentTable: 'books' }).compile().text;
  const before = compiled();
  const run = (nested: typeof author) => db.select('books', db.all, {
    columns, lateral: { author: nested }, order: [{ lateral: 'author', by: 'name', direction: 'ASC' }, byId],
  }).run(pool);
  for (const nested of [author, author.copy(), author.copy().prepared('x')]) assert.deepEqual(ids(await run(nested)), [4, 2, 3, 1]);
  assert.equal(compiled(), before);
  // with its SQL replaced, there's nowhere to add the column we'd sort by
  assert.throws(() => run(author.copy({ literals: ['SELECT 1 AS zapatos_result'], expressions: [] })), /Can't order by lateral query 'author'/);
});

test('names are quoted', () => {
  const key = 'a"b', lateral = { [key]: author };
  const { text } = db.select('books', db.all, { lateral, order: { lateral: key, by: 'name"; --' as any, direction: 'ASC' } }).compile();
  assert.ok(text.includes(`"authors"."name""; --" AS zapatos_order_1`), text);
  assert.ok(text.includes(`ORDER BY "lateral_a""b".zapatos_order_1 ASC`), text);
});

test('names that objects inherit', async () => {
  const order = [{ lateral: 'constructor', by: 'name', direction: 'ASC' }, byId] as const;
  assert.deepEqual(ids(await db.select('books', { id: 1 }, { columns, lateral: { constructor: author } }).run(pool)), [1]);
  assert.deepEqual(ids(await db.select('books', db.all, { columns, lateral: { constructor: author }, order: [...order] }).run(pool)), [4, 2, 3, 1]);
});

describe('mistakes are caught by both the types and at runtime', () => {
  const lateral = { author, tags: db.select('tags', { bookId: db.parent('id') }), n: db.count('tags', { bookId: db.parent('id') }), byHand: db.sql<s.tags.SQL, number>`SELECT 1 AS zapatos_result` };
  const direction = 'ASC';

  test('no such query', () => {
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'nope', by: 'name', direction } }), /no such query/);
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'toString', by: 'name', direction } }), /no such query/);
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { order: { lateral: 'author', by: 'name', direction } }), /no such query/);
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral: author, order: { lateral: 'author', by: 'name', direction } }), /no such query/);
  });

  test('a query of the wrong kind', () => {
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'tags', by: 'tag', direction } }), /must be a selectOne/);
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'byHand', direction } }), /must be a selectOne/);
  });

  test('a missing or unwanted column', () => {
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'author', direction } }), /must be one of its table's columns/);
    // @ts-expect-error
    assert.throws(() => db.select('books', db.all, { lateral, order: { lateral: 'n', by: 'tag', direction } }), /omit 'by'/);
  });

  test('a column that does not exist', async () => {
    // @ts-expect-error
    await assert.rejects(db.select('books', db.all, { lateral, order: { lateral: 'author', by: 'title', direction } }).run(pool), /column authors.title does not exist/);
  });
});

