// queries written by hand with db.sql

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult } from './support/assertions.mts';
import { adams, asRow, austen, c19, cholera, ferrante, marquez, pride, resetLibrary, romance, solitude, untitled } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
await resetLibrary(pool);

describe('SELECT', () => {
  test('with a Whereable', async () => {
    const authorId = 2;
    const books = await db.sql<s.books.SQL, s.books.Selectable[]>`
      SELECT * FROM ${"books"} WHERE ${{ authorId }} ORDER BY ${"id"}`.run(pool);
    assertResult(books, [asRow(cholera), asRow(solitude)]);
  });

  test('with a SQLFragment in a Whereable', async () => {
    const books = await db.sql<s.books.SQL, s.books.Selectable[]>`
      SELECT * FROM ${"books"}
      WHERE ${{
        authorId: 2,
        createdAt: db.sql<s.books.SQL>`${db.self} > ${db.param('2020-01-31')}::timestamptz + ${db.param(7)} * INTERVAL '1 DAY'`,
      }}`.run(pool);
    assertResult(books, [asRow(solitude)]);
  });

  test('of a subset of columns', async () => {
    const bookCols = ['id', 'title'] as const;
    const books = await db.sql<s.books.SQL, s.books.OnlyCols<typeof bookCols>[]>`
      SELECT ${db.cols(bookCols)} FROM ${"books"} WHERE ${"id"} < ${db.param(3)} ORDER BY ${"id"}`.run(pool);
    assertResult(books, [{ id: 1, title: 'Pride and Prejudice' }, { id: 2, title: 'Love in the Time of Cholera' }]);
  });

  test('with IN and vals', async () => {
    const authors = await db.sql<s.authors.SQL, s.authors.Selectable[]>`
      SELECT * FROM ${"authors"} WHERE ${"id"} IN (${db.vals([1, 3, 5])}) ORDER BY ${"id"}`.run(pool);
    assertResult(authors, [austen, adams]);
  });

  test('wrapping a shortcut query', async () => {
    const baseQuery = db.selectOne('authors', { id: 2 });
    const result = await db.sql<db.SQL, { zapatos_result: s.authors.JSONSelectable }[]>`${baseQuery} FOR UPDATE`.run(pool);
    assertResult(result, [{ zapatos_result: marquez }]);
  });

  test('across schemas', async () => {
    await db.sql<s.UK.constituencies.SQL>`
      INSERT INTO ${"UK.constituencies"} (${"constituencyName"}, ${"nation"})
      VALUES (${db.param('Brighton Pavilion')}, ${db.param('England')})`.run(pool);
    await db.sql<s.UK.mps.SQL>`
      INSERT INTO ${"UK.mps"} (${"mpName"}, ${"party"}, ${"constituencyId"})
      VALUES (${db.param('Caroline Lucas')}, ${db.param('Green')}, 1)`.run(pool);

    type Result = Pick<s.UK.mps.Selectable, 'mpName' | 'party'> & Pick<s.UK.constituencies.Selectable, 'constituencyName' | 'nation'>;
    const mps = await db.sql<s.UK.mps.SQL | s.UK.constituencies.SQL, Result[]>`
      SELECT ${"mpName"}, ${"party"}, ${"constituencyName"}, ${"nation"}
      FROM ${"UK.mps"} JOIN ${"UK.constituencies"} USING (${"constituencyId"})
      WHERE ${"party"} = ${db.param('Green')}`.run(pool);
    assertResult(mps, [{ mpName: 'Caroline Lucas', party: 'Green', constituencyName: 'Brighton Pavilion', nation: 'England' }]);
  });
});

describe('INSERT and UPDATE', () => {
  test('INSERT with cols and vals', async () => {
    const newAuthor: s.extra.tableInOtherSchema.Insertable = { id: db.Default, details: "it's \"quoted\"" };
    const inserted = await db.sql<s.extra.tableInOtherSchema.SQL, s.extra.tableInOtherSchema.Selectable[]>`
      INSERT INTO ${"extra.tableInOtherSchema"} (${db.cols(newAuthor)})
      VALUES (${db.vals(newAuthor)}) RETURNING *`.run(pool);
    assertResult(inserted, [{ id: 1, details: "it's \"quoted\"" }]);
  });

  test('UPDATE with cols and vals', async () => {
    const tag: s.nameCounts.Updatable = { name: 'b', count: db.sql`${db.self} + 1` };
    await db.insert('nameCounts', [{ name: 'a', count: 1 }, { name: 'z', count: 1 }]).run(pool);
    const updated = await db.sql<s.nameCounts.SQL, s.nameCounts.Selectable[]>`
      UPDATE ${"nameCounts"} SET (${db.cols(tag)}) = ROW(${db.vals(tag)})
      WHERE ${{ name: 'a' }} RETURNING *`.run(pool);
    assertResult(updated, [{ name: 'b', count: 2 }]);
  });
});

describe('joins', () => {
  test('many-to-one: each book with its one author', async () => {
    type BookAuthorSQL = s.books.SQL | s.authors.SQL | "author";
    type BookAuthor = s.books.Selectable & { author: s.authors.JSONSelectable };

    const bookAuthors = await db.sql<BookAuthorSQL, BookAuthor[]>`
      SELECT ${"books"}.*, to_jsonb(${"authors"}.*) as ${"author"}
      FROM ${"books"} JOIN ${"authors"} ON ${"books"}.${"authorId"} = ${"authors"}.${"id"}
      ORDER BY ${"books"}.${"id"}`.run(pool);

    assertResult(bookAuthors, [
      { ...asRow(pride), author: austen },
      { ...asRow(cholera), author: marquez },
      { ...asRow(solitude), author: marquez },
      { ...asRow(untitled), author: adams },
    ]);
  });

  type AuthorBooksSQL = s.authors.SQL | s.books.SQL;
  type AuthorBooks = s.authors.Selectable & { books: s.books.JSONSelectable[] };
  const authorBooks: AuthorBooks[] = [
    { ...austen, books: [pride] },
    { ...marquez, books: [cholera, solitude] },
    { ...adams, books: [untitled] },
    { ...ferrante, books: [] },
  ];

  test('one-to-many: each author with their many books, using GROUP BY', async () => {
    const result = await db.sql<AuthorBooksSQL, AuthorBooks[]>`
      SELECT ${"authors"}.*,
        coalesce(jsonb_agg(${"books"}.* ORDER BY ${"books"}.${"id"}) FILTER (WHERE ${"books"}.${"id"} IS NOT NULL), '[]') AS ${"books"}
      FROM ${"authors"} LEFT JOIN ${"books"} ON ${"authors"}.${"id"} = ${"books"}.${"authorId"}
      GROUP BY ${"authors"}.${"id"} ORDER BY ${"authors"}.${"id"}`.run(pool);
    assertResult(result, authorBooks);
  });

  test('one-to-many, using LATERAL', async () => {
    const result = await db.sql<AuthorBooksSQL, AuthorBooks[]>`
      SELECT ${"authors"}.*, bq.*
      FROM ${"authors"} CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(${"books"}.* ORDER BY ${"id"}), '[]') AS ${"books"}
        FROM ${"books"}
        WHERE ${"books"}.${"authorId"} = ${"authors"}.${"id"}
      ) bq ORDER BY ${"authors"}.${"id"}`.run(pool);
    assertResult(result, authorBooks);
  });

  test('multi-level one-to-many, using LATERAL', async () => {
    type AuthorBookTags = s.authors.Selectable & { books: (s.books.JSONSelectable & { tags: s.tags.JSONSelectable['tag'][] })[] };

    const result = await db.sql<AuthorBooksSQL | s.tags.SQL, AuthorBookTags[]>`
      SELECT ${"authors"}.*, bq.*
      FROM ${"authors"} CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(to_jsonb(${"books"}.*) || to_jsonb(tq.*) ORDER BY ${"id"}), '[]') AS ${"books"}
        FROM ${"books"} CROSS JOIN LATERAL (
          SELECT coalesce(jsonb_agg(${"tags"}.${"tag"} ORDER BY ${"tag"} COLLATE "C"), '[]') AS ${"tags"}
          FROM ${"tags"}
          WHERE ${"tags"}.${"bookId"} = ${"books"}.${"id"}
        ) tq
        WHERE ${"books"}.${"authorId"} = ${"authors"}.${"id"}
      ) bq
      WHERE ${"id"} <= 2 ORDER BY ${"id"}`.run(pool);

    assertResult(result, [
      { ...austen, books: [{ ...pride, tags: [c19.tag, romance.tag] }] },
      { ...marquez, books: [{ ...cholera, tags: ['Lovesickness'] }, { ...solitude, tags: [] }] },
    ]);
  });
});

describe('nested SQLFragments (issues #115 and #116)', () => {
  const authorQuery = db.sql<s.authors.SQL>`SELECT ${"id"} FROM ${"authors"} WHERE ${{ name: 'Jane Austen' }}`;

  test('in a Whereable', async () => {
    const books = await db.sql<s.books.SQL, s.books.Selectable[]>`
      SELECT * FROM ${"books"} WHERE ${{ title: 'Pride and Prejudice', authorId: db.sql`${db.self} = (${authorQuery})` }}`.run(pool);
    assertResult(books, [asRow(pride)]);
  });

  test('interpolated directly', async () => {
    const books = await db.sql<s.books.SQL, s.books.Selectable[]>`
      SELECT * FROM ${"books"} WHERE ${"authorId"} = (${authorQuery})`.run(pool);
    assertResult(books, [asRow(pride)]);
  });
});

test('variadic arguments, using mapWithSeparator (issue #145)', async () => {
  const args = db.mapWithSeparator(['a', "b's", 'c'], db.sql`, `, x => db.param(x));
  const result = await db.sql<db.SQL, { joined: string }[]>`SELECT variadicfunction(${args}) AS joined`.run(pool);
  assertResult(result, [{ joined: "a:b's:c" }]);
});

test('param with a cast', async () => {
  const result = await db.sql<db.SQL, { a: number; b: string }[]>`
    SELECT ${db.param('12', 'int4')} + 1 AS a, ${db.param(12, 'text')} AS b`.run(pool);
  assertResult(result, [{ a: 13, b: '12' }]);
});

test('raw', async () => {
  const result = await db.sql<db.SQL, { x: number }[]>`SELECT ${db.raw('1 + 1')} AS x`.run(pool);
  assertResult(result, [{ x: 2 }]);
});

test('prepared statements (issue #78)', async () => {
  // all on one client, since prepared statements belong to a connection
  const client = await pool.connect();
  try {
    const bookById = (id: number) => db.selectOne('books', { id }).prepared('bookById');
    assertResult(await bookById(1).run(client), pride);
    assertResult(await bookById(2).run(client), cholera);

    const query = db.select('authors', { id: 1 }).prepared();
    assertResult(await query.run(client), [austen]);
    assertResult(await query.run(client), [austen]);

    const statements = await db.sql<db.SQL, { name: string }[]>`
      SELECT name FROM pg_prepared_statements ORDER BY name COLLATE "C"`.run(client);
    assertResult(statements, [{ name: '_zapatos_prepared_0' }, { name: 'bookById' }]);

  } finally {
    client.release();
  }
});

describe('nested prepared statements', () => {
  const inner = () => db.selectOne('authors', { id: 1 }, { columns: ['name'] }).prepared('inner');

  test("don't pass their names to the query they are nested in", async () => {
    const outer = db.sql<db.SQL, { name: string }[]>`SELECT zapatos_result->>'name' AS name FROM (${inner()}) AS sq`;
    assert.equal('name' in outer.compile(), false);
    assert.equal(outer.prepared('outer').compile().name, 'outer');
    assert.equal(inner().compile().name, 'inner');

    const withLateral = db.selectOne('books', { id: 1 }, { columns: ['id'], lateral: { author: inner() } });
    assert.equal('name' in withLateral.compile(), false);
  });

  test("so can be used in several queries", async () => {
    const client = await pool.connect();
    try {
      for (const id of [1, 2]) {
        const result = await db.sql<db.SQL, { n: number; zapatos_result: { name: string } }[]>`SELECT ${db.raw(String(id))} AS n, sq.* FROM (${inner()}) AS sq`.run(client);
        assertResult(result, [{ n: id, zapatos_result: { name: 'Jane Austen' } }]);
      }
    } finally {
      client.release();
    }
  });
});

test('copy() behaves like the original', async () => {
  assertResult(await db.select('authors', { id: 1 }).copy().run(pool), [austen]);
  assertResult(await db.selectOne('authors', { id: 1 }).copy().run(pool), austen);
  assertResult(await db.selectOne('authors', { id: -1 }).copy().run(pool), undefined);
  assertResult(await db.count('authors', db.all).copy().run(pool), 4);
  assertResult(await db.insert('authors', []).copy().run(pool), []);
  await assert.rejects(db.selectExactlyOne('authors', { id: -1 }).copy().run(pool), db.NotExactlyOneError);
  assert.equal(db.select('authors', db.all).prepared('x').copy().compile().name, 'x');
  assert.equal(db.select('authors', db.all).prepared('x').copy({ preparedName: 'y' }).compile().name, 'y');
});

test('query and result listeners', async () => {
  const queries: db.SQLQuery[] = [], results: unknown[] = [];
  db.setConfig({ queryListener: q => queries.push(q), resultListener: r => results.push(r) });
  try {
    await db.selectOne('authors', { id: 1 }, { columns: ['name'] }).run(pool);
  } finally {
    db.setConfig({ queryListener: () => { }, resultListener: () => { } });
  }
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].values, ['name', 1, 1]);
  assert.deepEqual(results, [{ name: 'Jane Austen' }]);
});

test('global `self` used by mistake for db.self is caught', () => {
  const globalSelf: any = globalThis;
  assert.throws(
    () => db.select('authors', { id: db.sql<s.authors.SQL>`${globalSelf} IN (${db.vals([1, 2])})` }).compile(),
    /^Error: Did you use `self`/
  );
});
