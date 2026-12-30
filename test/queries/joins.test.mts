// shortcut functions nested using the `lateral` option

import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import * as db from 'zapatos/db';
import type * as c from 'zapatos/custom';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { adams, austen, c19, cholera, ferrante, lovesickness, marquez, pride, resetLibrary, romance, solitude, untitled } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
await resetLibrary(pool);

const byId = { by: 'id', direction: 'ASC' } as const;
const byTag = { by: 'tag', direction: 'DESC' } as const;

describe('authors, books and tags', () => {
  test('one-to-many', async () => {
    const authors = await db.select('authors', db.all, {
      order: byId,
      lateral: { books: db.select('books', { authorId: db.parent('id') }, { order: byId }) },
    }).run(pool);
    assertType<(s.authors.JSONSelectable & { books: s.books.JSONSelectable[] })[]>()(authors);
    assertResult(authors, [
      { ...austen, books: [pride] },
      { ...marquez, books: [cholera, solitude] },
      { ...adams, books: [untitled] },
      { ...ferrante, books: [] },
    ]);
  });

  test('one-to-one plus one-to-many', async () => {
    const books = await db.select('books', { id: db.conditions.lte(2) }, {
      order: byId,
      lateral: {
        author: db.selectExactlyOne('authors', { id: db.parent('authorId') }),
        tags: db.select('tags', { bookId: db.parent('id') }, { order: byTag }),
      },
    }).run(pool);
    assertType<(s.books.JSONSelectable & { author: s.authors.JSONSelectable; tags: s.tags.JSONSelectable[] })[]>()(books);
    assertResult(books, [
      { ...pride, author: austen, tags: [romance, c19] },
      { ...cholera, author: marquez, tags: [lovesickness] },
    ]);
  });

  test('multi-level one-to-many', async () => {
    const author = await db.selectOne('authors', { id: 2 }, {
      lateral: {
        books: db.select('books', { authorId: db.parent<s.authors.Column>('id') }, {
          order: byId,
          lateral: { tags: db.select('tags', { bookId: db.parent('id') }) },
        }),
      },
    }).run(pool);
    assertType<s.authors.JSONSelectable & { books: (s.books.JSONSelectable & { tags: s.tags.JSONSelectable[] })[] } | undefined>()(author);
    assertResult(author, { ...marquez, books: [{ ...cholera, tags: [lovesickness] }, { ...solitude, tags: [] }] });
  });

  test('with no columns, and with extras', async () => {
    const lateral = { books: db.select('books', { authorId: db.parent('id') }, { columns: ['id'] }) };
    const noColumns = await db.select('authors', { id: 1 }, { columns: [], lateral }).run(pool);
    assertType<{ books: { id: number }[] }[]>()(noColumns);
    assertResult(noColumns, [{ books: [{ id: 1 }] }]);

    const extras = { idPlusOne: db.sql<db.SQL, number>`${"id"} + 1` };
    const withExtras = await db.select('authors', { id: 1 }, { columns: ['name'], lateral, extras }).run(pool);
    assertType<{ name: string; books: { id: number }[]; idPlusOne: number }[]>()(withExtras);
    assertResult(withExtras, [{ name: 'Jane Austen', books: [{ id: 1 }], idPlusOne: 2 }]);
  });

  test('nothing to join (issue #149)', async () => {
    const author = await db.selectOne('authors', { id: 1 }, {
      columns: ['id'],
      lateral: {
        none: db.selectOne('books', { authorId: db.parent('id'), title: db.sql`${db.self} LIKE '%bear%'` }),
        empty: db.select('books', { authorId: db.parent('id'), title: db.sql`${db.self} LIKE '%bear%'` }),
        zero: db.count('books', { authorId: db.parent('id'), title: db.sql`${db.self} LIKE '%bear%'` }),
      },
    }).run(pool);
    // note: selectOne gives undefined at the top level, but null when nested, since it's in JSON
    assertType<{ id: number; none: s.books.JSONSelectable | null; empty: s.books.JSONSelectable[]; zero: number } | undefined>()(author);
    assertResult(author, { id: 1, none: null, empty: [], zero: 0 });
  });

  test('ordered by the joined result (issue #108)', async () => {
    const books = await db.select('books', db.all, {
      columns: ['id'],
      lateral: { author: db.selectExactlyOne('authors', { id: db.parent('authorId') }, { columns: ['name'] }) },
      // a plain `zapatos_result` here would mean the author, not the book, and would be ambiguous with two joins
      order: [{ by: db.sql`"lateral_author".zapatos_result->>'name' COLLATE "C"`, direction: 'ASC' }, byId],
    }).run(pool);
    assertResult(books, [
      { id: 4, author: { name: 'Douglas Adams' } },
      { id: 2, author: { name: 'Gabriel García Márquez' } },
      { id: 3, author: { name: 'Gabriel García Márquez' } },
      { id: 1, author: { name: 'Jane Austen' } },
    ]);
  });
});

describe('passing through a single nested query', () => {
  test('select inside selectOne (issue #116)', async () => {
    const books = await db.selectOne('authors', { name: 'Jane Austen' }, {
      lateral: db.select('books', { authorId: db.parent('id') }),
    }).run(pool);
    assertType<s.books.JSONSelectable[] | undefined>()(books);
    assertResult(books, [pride]);
  });
});

test('self-joins using aliases', async () => {
  await db.insert('employees', [
    { name: 'Anna' },
    { name: 'Beth', managerId: 1 },
    { name: 'Charlie', managerId: 1 },
    { name: 'Dougal', managerId: 2 },
  ]).run(pool);

  const people = await db.select('employees', db.all, {
    columns: ['name'],
    order: { by: 'name', direction: 'ASC' },
    lateral: {
      lineManager: db.selectOne('employees', { id: db.parent('managerId') }, { alias: 'managers', columns: ['name'] }),
      directReports: db.count('employees', { managerId: db.parent('id') }, { alias: 'reports' }),
    },
  }).run(pool);

  assertType<{ name: string; lineManager: { name: string } | null; directReports: number }[]>()(people);
  assertResult(people, [
    { name: 'Anna', lineManager: null, directReports: 2 },
    { name: 'Beth', lineManager: { name: 'Anna' }, directReports: 1 },
    { name: 'Charlie', lineManager: { name: 'Anna' }, directReports: 0 },
    { name: 'Dougal', lineManager: { name: 'Beth' }, directReports: 0 },
  ]);
});

test('joins beyond foreign keys, with PostGIS', async () => {
  const osgb36Point = (east: number, north: number) => db.sql`ST_SetSRID(ST_Point(${db.param(east)}, ${db.param(north)}), 27700)`;
  await db.insert('stores', [
    { name: 'Here', geom: osgb36Point(0, 0) },
    { name: 'Far', geom: osgb36Point(300, 400) },
    { name: 'Near', geom: osgb36Point(30, 40) },
    { name: 'Too far', geom: osgb36Point(3000, 4000) },
  ]).run(pool);

  const store = await db.selectOne('stores', { name: 'Here' }, {
    columns: ['name'],
    lateral: {
      alternatives: db.select('stores', db.sql<s.stores.SQL>`${"id"} <> ${db.parent("id")}`, {
        alias: 'nearby',
        columns: ['name', 'geom'],
        order: { by: db.sql<s.stores.SQL>`${"geom"} <-> ${db.parent("geom")}`, direction: 'ASC' },
        limit: 2,
        extras: { distance: db.sql<s.stores.SQL, number>`ST_Distance(${"geom"}, ${db.parent("geom")})` },
      }),
    },
  }).run(pool);

  assertType<{ name: string; alternatives: { name: string; geom: c.PgGeometry; distance: number }[] } | undefined>()(store);
  const alternatives = store?.alternatives.map(({ geom: { type, coordinates }, ...rest }) => ({ ...rest, geom: { type, coordinates } }));
  assertResult(alternatives, [
    { name: 'Near', geom: { type: 'Point', coordinates: [30, 40] }, distance: 50 },
    { name: 'Far', geom: { type: 'Point', coordinates: [300, 400] }, distance: 500 },
  ]);
});

describe('many-to-many', () => {
  before(async () => {
    await db.insert('products', [{ productName: 'Flushed grollings' }, { productName: 'Jigged olive-spantles' }, { productName: 'Unordered' }]).run(pool);
    await db.insert('orders', { userEmail: 'stephen@privacy.net' }).run(pool);
    await db.insert('orderProducts', [{ orderId: 1, productId: 1 }, { orderId: 1, productId: 2 }]).run(pool);
  });
  const byProduct = { by: 'productId', direction: 'ASC' } as const;

  test('with nesting', async () => {
    const order = await db.selectOne('orders', { id: 1 }, {
      lateral: {
        orderProducts: db.select('orderProducts', { orderId: db.parent('id') }, {
          order: byProduct,
          lateral: { product: db.selectExactlyOne('products', { id: db.parent('productId') }) },
        }),
      },
    }).run(pool);
    assertType<s.orders.JSONSelectable & {
      orderProducts: (s.orderProducts.JSONSelectable & { product: s.products.JSONSelectable })[];
    } | undefined>()(order);
    assertResult(order, {
      id: 1, userEmail: 'stephen@privacy.net', orderProducts: [
        { orderId: 1, productId: 1, product: { id: 1, productName: 'Flushed grollings' } },
        { orderId: 1, productId: 2, product: { id: 2, productName: 'Jigged olive-spantles' } },
      ],
    });
  });

  test('passing through the join table', async () => {
    const order = await db.selectOne('orders', { id: 1 }, {
      lateral: {
        products: db.select('orderProducts', { orderId: db.parent('id') }, {
          order: byProduct,
          lateral: db.selectExactlyOne('products', { id: db.parent('productId') }),
        }),
      },
    }).run(pool);
    assertType<s.orders.JSONSelectable & { products: s.products.JSONSelectable[] } | undefined>()(order);
    assertResult(order, {
      id: 1, userEmail: 'stephen@privacy.net',
      products: [{ id: 1, productName: 'Flushed grollings' }, { id: 2, productName: 'Jigged olive-spantles' }],
    });
  });
});

test('ordering and filtering by joined results (issue #62)', async () => {
  const created_at = '2020-01-01T00:00:00+00:00', later = '2020-01-02T00:00:00+00:00';
  const fileA: s.files.JSONSelectable = { id: 1, created_at: later, updated_at: later, path: '/a.jpg' };
  const fileB: s.files.JSONSelectable = { id: 2, created_at, updated_at: created_at, path: '/b.jpg' };
  const imageA: s.images.JSONSelectable = { file_id: 1, height: 100, width: 200 };
  const imageB: s.images.JSONSelectable = { file_id: 2, height: 200, width: 100 };
  await db.insert('files', [fileA, fileB]).run(pool);
  await db.insert('images', [imageA, imageB]).run(pool);
  const lateral = { file: db.selectExactlyOne('files', { id: db.parent('file_id') }) };

  const sorted = await db.select('images', db.all, { lateral, order: { by: db.sql`"lateral_file".zapatos_result->'created_at'`, direction: 'ASC' } }).run(pool);
  assertResult(sorted, [{ ...imageB, file: fileB }, { ...imageA, file: fileA }]);

  const matching = await db.select('images', db.sql`"lateral_file".zapatos_result->>'path' = ${db.param('/b.jpg')}`, { lateral }).run(pool);
  assertResult(matching, [{ ...imageB, file: fileB }]);
});

describe('nested counts and sums (issues #96 and #191)', () => {
  before(async () => {
    // book 1 has two chapters, of two and three paragraphs, and book 2 has one, of one paragraph
    await db.insert('chapters', [{ bookId: 1 }, { bookId: 1 }, { bookId: 2 }]).run(pool);
    await db.insert('paragraphs', [1, 1, 2, 2, 2, 3].map(chapterId => ({ chapterId }))).run(pool);
  });
  const where = { id: db.conditions.lte(2) };
  const paragraphs = db.count('paragraphs', { chapterId: db.parent('id') });

  test('count passed through', async () => {
    const books = await db.select('books', where, {
      columns: ['id'], order: byId,
      lateral: { chapterLengths: db.select('chapters', { bookId: db.parent('id') }, { order: byId, lateral: paragraphs }) },
    }).run(pool);
    assertType<{ id: number; chapterLengths: number[] }[]>()(books);
    assertResult(books, [{ id: 1, chapterLengths: [2, 3] }, { id: 2, chapterLengths: [1] }]);
  });

  test('sum of nested counts, by hand', async () => {
    const books = await db.select('books', where, {
      columns: ['id'], order: byId,
      lateral: {
        length: db.sql<s.chapters.SQL, number>`
          SELECT sum("my_join"."zapatos_result") AS "zapatos_result" FROM ${"chapters"}
          LEFT JOIN LATERAL (${db.count('paragraphs', { chapterId: db.sql`${db.self} = ${"chapters"}.${"id"}` })}) AS "my_join" ON TRUE
          WHERE ${{ bookId: db.parent('id') }}`,
      },
    }).run(pool);
    assertType<{ id: number; length: number }[]>()(books);
    assertResult(books, [{ id: 1, length: 5 }, { id: 2, length: 1 }]);
  });

  test('sum of nested counts, with db.sum', async () => {
    const books = await db.select('books', { id: db.conditions.lte(3) }, {
      columns: ['id'], order: byId,
      lateral: {
        length: db.sum('chapters', { bookId: db.parent('id') }, {
          column: { lateral: 'count' },
          lateral: { count: paragraphs },
        }),
      },
    }).run(pool);
    assertType<{ id: number; length: number | null }[]>()(books);
    assertResult(books, [{ id: 1, length: 5 }, { id: 2, length: 1 }, { id: 3, length: null }]);
  });

  test('every aggregate of every aggregate', async () => {
    const
      where = { chapterId: db.parent('id') },
      column = 'id',
      lateral = {
        count: paragraphs,
        sum: db.sum('paragraphs', where, { column }),
        avg: db.avg('paragraphs', where, { column }),
        min: db.min('paragraphs', where, { column }),
        max: db.max('paragraphs', where, { column }),
      };
    // chapter 1 has paragraphs 1 and 2; chapter 2 has 3, 4 and 5; and chapter 3 has 6
    const expected = {
      count: { count: 3, sum: 6, avg: 2, min: 1, max: 3 },
      sum: { count: 3, sum: 21, avg: 7, min: 3, max: 12 },
      avg: { count: 3, sum: 11.5, avg: 11.5 / 3, min: 1.5, max: 6 },
      min: { count: 3, sum: 10, avg: 10 / 3, min: 1, max: 6 },
      max: { count: 3, sum: 13, avg: 13 / 3, min: 2, max: 6 },
    };
    for (const key of ['count', 'sum', 'avg', 'min', 'max'] as const) {
      const options = { column: { lateral: key }, lateral };
      assertResult({
        count: await db.count('chapters', db.all, options).run(pool),
        sum: await db.sum('chapters', db.all, options).run(pool),
        avg: await db.avg('chapters', db.all, options).run(pool),
        min: await db.min('chapters', db.all, options).run(pool),
        max: await db.max('chapters', db.all, options).run(pool),
      }, expected[key]);
    }
  });

  test('aggregates of aggregates that are not numbers', async () => {
    const where = { authorId: db.parent('id') };
    const lateral = { title: db.min('books', where, { column: 'title' }), 'latest "book"': db.max('books', where, { column: 'createdAt' }) };

    const title = await db.max('authors', db.all, { column: { lateral: 'title' }, lateral }).run(pool);
    assertType<string | null>()(title);
    assertResult(title, 'Pride and Prejudice');

    const latest = await db.max('authors', db.all, { column: { lateral: 'latest "book"' }, lateral, alias: 'a' }).run(pool);
    assertType<db.TimestampTzString | null>()(latest);
    assertResult(latest, await db.max('books', db.all, { column: 'createdAt' }).run(pool));

    // authors 3 and 4 have no titled books, and nulls aren't counted
    assertResult(await db.count('authors', db.all, { column: { lateral: 'title' }, lateral }).run(pool), 2);

    // @ts-expect-error -- not a number
    db.sum('authors', db.all, { column: { lateral: 'title' }, lateral });
    // @ts-expect-error
    db.avg('authors', db.all, { column: { lateral: 'latest "book"' }, lateral });
  });

  test('only a nested aggregate can be aggregated', () => {
    const
      lateral = { count: paragraphs, one: db.selectOne('books', { id: db.parent('bookId') }), many: db.select('books', db.all), sql: db.sql<db.SQL, number>`SELECT 1 AS zapatos_result` },
      noSuchQuery = /^Error: .*lateral query '\w+': there is no such query/,
      notAggregate = /^Error: .*lateral query '\w+': it must be a count, sum, avg, min or max query/;

    // as elsewhere, these are separate because the types differ
    db.sum('chapters', db.all, { column: { lateral: 'count' }, lateral });  // OK
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'nope' }, lateral }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'toString' }, lateral }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'count' } }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'one' }, lateral }), notAggregate);
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'many' }, lateral }), notAggregate);
    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: { lateral: 'sql' }, lateral }), notAggregate);

    db.max('chapters', db.all, { column: { lateral: 'count' }, lateral });  // OK
    // @ts-expect-error
    assert.throws(() => db.max('chapters', db.all, { column: { lateral: 'nope' }, lateral }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.max('chapters', db.all, { column: { lateral: 'count' } }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.max('chapters', db.all, { column: { lateral: 'one' }, lateral }), notAggregate);

    db.count('chapters', db.all, { column: { lateral: 'count' }, lateral });  // OK
    // @ts-expect-error
    assert.throws(() => db.count('chapters', db.all, { column: { lateral: 'nope' }, lateral }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.count('chapters', db.all, { column: { lateral: 'count' } }), noSuchQuery);
    // @ts-expect-error
    assert.throws(() => db.count('chapters', db.all, { column: { lateral: 'one' }, lateral }), notAggregate);

    // @ts-expect-error
    assert.throws(() => db.sum('chapters', db.all, { column: {}, lateral }), /^Error: .*`sum`.* one column/);
  });
});

test('multiple schemas, and db.parent() without a column', async () => {
  await db.insert('US.states', [{ stateId: 'NY', stateName: 'New York' }, { stateId: 'GA', stateName: 'Georgia' }]).run(pool);
  await db.insert('US.districts', [{ stateId: 'NY', ordinality: 14 }, { stateId: 'GA', ordinality: 5 }]).run(pool);
  await db.insert('US.representatives', [
    { representativeName: 'Alexandria Ocasio-Cortez', districtId: 1, party: 'Democrat' },
    { representativeName: 'Nikema Williams', districtId: 2, party: 'Democrat' },
  ]).run(pool);

  const reps = await db.select('US.representatives', db.all, {
    columns: ['representativeName', 'party'],
    order: { by: 'representativeId', direction: 'ASC' },
    lateral: {
      district: db.selectExactlyOne('US.districts', { districtId: db.parent() }, {
        columns: ['ordinality'],
        lateral: { state: db.selectExactlyOne('US.states', { stateId: db.parent() }) },
      }),
    },
  }).run(pool);

  assertType<{
    representativeName: string;
    party: 'Democrat' | 'Republican' | 'Green' | 'Other';
    district: { ordinality: number; state: { stateId: string; stateName: string } };
  }[]>()(reps);
  assertResult(reps, [
    { representativeName: 'Alexandria Ocasio-Cortez', party: 'Democrat', district: { ordinality: 14, state: { stateId: 'NY', stateName: 'New York' } } },
    { representativeName: 'Nikema Williams', party: 'Democrat', district: { ordinality: 5, state: { stateId: 'GA', stateName: 'Georgia' } } },
  ]);
});
