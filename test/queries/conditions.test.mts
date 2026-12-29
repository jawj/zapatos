// the helpers in db.conditions

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult } from './support/assertions.mts';
import { resetLibrary } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const { conditions: dc } = db;
const pool = await useTestDb();
await resetLibrary(pool);

// the ids of the authors or books that match
const byId = { by: 'id', direction: 'ASC' } as const;
const authors = async (where: s.authors.Whereable | db.SQLFragment<any>) =>
  (await db.select('authors', where, { order: byId }).run(pool)).map(a => a.id);
const books = async (where: s.books.Whereable | db.SQLFragment<any>) =>
  (await db.select('books', where, { order: byId }).run(pool)).map(b => b.id);

// authors: 1 Jane Austen, 2 Gabriel García Márquez, 3 Douglas Adams: isLiving false; 4 Elena Ferrante: isLiving null
// books: 1 Pride and Prejudice, 2 Love in the Time of Cholera, 3 One Hundred Years of Solitude, 4 null

test('null and boolean tests', async () => {
  assertResult(await books({ title: dc.isNull }), [4]);
  assertResult(await books({ title: dc.isNotNull }), [1, 2, 3]);
  assertResult(await authors({ isLiving: dc.isTrue }), []);
  assertResult(await authors({ isLiving: dc.isNotTrue }), [1, 2, 3, 4]);
  assertResult(await authors({ isLiving: dc.isFalse }), [1, 2, 3]);
  assertResult(await authors({ isLiving: dc.isNotFalse }), [4]);
  assertResult(await authors({ isLiving: dc.isUnknown }), [4]);
  assertResult(await authors({ isLiving: dc.isNotUnknown }), [1, 2, 3]);
});

test('comparisons', async () => {
  assertResult(await books({ id: dc.eq(2) }), [2]);
  assertResult(await books({ id: dc.ne(2) }), [1, 3, 4]);
  assertResult(await books({ id: dc.gt(2) }), [3, 4]);
  assertResult(await books({ id: dc.gte(2) }), [2, 3, 4]);
  assertResult(await books({ id: dc.lt(2) }), [1]);
  assertResult(await books({ id: dc.lte(2) }), [1, 2]);
  assertResult(await books({ title: dc.ne('Pride and Prejudice') }), [2, 3]);  // not null
  assertResult(await books({ title: dc.isDistinctFrom('Pride and Prejudice') }), [2, 3, 4]);
  assertResult(await books({ title: dc.isNotDistinctFrom('Pride and Prejudice') }), [1]);
  assertResult(await books({ id: dc.eq(db.sql<s.books.SQL>`${"authorId"}`) }), [1, 2]);
});

test('ranges', async () => {
  assertResult(await books({ id: dc.between(2, 3) }), [2, 3]);
  assertResult(await books({ id: dc.between(3, 2) }), []);
  assertResult(await books({ id: dc.betweenSymmetric(3, 2) }), [2, 3]);
  assertResult(await books({ id: dc.notBetween(2, 3) }), [1, 4]);
  assertResult(await books({ id: dc.notBetweenSymmetric(3, 2) }), [1, 4]);
});

test('patterns', async () => {
  assertResult(await books({ title: dc.like('%in the%') }), [2]);
  assertResult(await books({ title: dc.like('%IN THE%') }), []);
  assertResult(await books({ title: dc.notLike('%in the%') }), [1, 3]);
  assertResult(await books({ title: dc.ilike('one%') }), [3]);
  assertResult(await books({ title: dc.notIlike('one%') }), [1, 2]);
  assertResult(await books({ title: dc.similarTo('(Pride|Love)%') }), [1, 2]);
  assertResult(await books({ title: dc.notSimilarTo('(Pride|Love)%') }), [3]);
  assertResult(await books({ title: dc.reMatch('^P.*e$') }), [1]);
  assertResult(await books({ title: dc.reImatch('^p.*E$') }), [1]);
  assertResult(await books({ title: dc.notReMatch('^P.*e$') }), [2, 3]);
  assertResult(await books({ title: dc.notReImatch('^p.*E$') }), [2, 3]);
});

test('lists', async () => {
  assertResult(await books({ authorId: dc.isIn([1, 3]) }), [1, 4]);
  assertResult(await books({ authorId: dc.isNotIn([1, 3]) }), [2, 3]);
  assertResult(await books({ title: dc.isIn([]) }), []);
  assertResult(await books({ title: dc.isNotIn([]) }), [1, 2, 3, 4]);
  assertResult(await books({ authorId: db.sql`${db.self} IN (${db.vals([1, db.sql`1 + 2`])})` }), [1, 4]);
});

describe('and, or and not', () => {
  test('of conditions on one column', async () => {
    assertResult(await books({ id: dc.or(dc.lt(2), dc.gt(3)) }), [1, 4]);
    assertResult(await books({ id: dc.and(dc.gt(1), dc.lt(4)) }), [2, 3]);
    assertResult(await books({ id: dc.not(dc.eq(1)) }), [2, 3, 4]);
    assertResult(await books({ authorId: dc.or(dc.isNotIn([1, 2]), dc.isIn([1, 2])), id: dc.and(dc.gt(0), dc.lte(1000)), title: dc.ne('x') }), [1, 2, 3]);
  });

  test('of Whereables (issue #105)', async () => {
    const conditions = [{ name: 'Jane Austen' }, { isLiving: dc.isUnknown }];
    assertResult(await authors(dc.anyAndNotEmpty(...conditions)), [1, 4]);
    assertResult(await authors(dc.allOrEmpty(...conditions)), []);
    assertResult(await authors(dc.and({ name: dc.gt('E') }, { name: dc.lt('H') })), [2, 4]);
    assertResult(await authors(dc.not({ name: 'Jane Austen' })), [2, 3, 4]);
  });

  test('of SQLFragments that include their own AND or OR', async () => {
    const id1or2 = db.sql<s.books.SQL>`${"id"} = 1 OR ${"id"} = 2`;
    assertResult(await books(dc.and(id1or2, { authorId: 2 })), [2]);
    assertResult(await books(dc.and({ authorId: 2 }, id1or2)), [2]);
    assertResult(await books(dc.not(id1or2)), [3, 4]);
    assertResult(await books(dc.not(db.sql<s.books.SQL>`${"id"} > 1 AND ${"id"} < 4`)), [1, 4]);
    assertResult(await books(dc.or(db.sql<s.books.SQL>`${"id"} > 1 AND ${"id"} < 3`, { id: 4 })), [2, 4]);

    const self1or2 = db.sql`${db.self} = 1 OR ${db.self} = 2`;
    assertResult(await books({ id: dc.and(self1or2, dc.gt(1)) }), [2]);
    assertResult(await books({ id: dc.not(self1or2) }), [3, 4]);
  });

  test('nested in each other', async () => {
    assertResult(await books({ id: dc.not(dc.or(dc.eq(1), dc.and(dc.gt(2), dc.not(dc.eq(4))))) }), [2, 4]);
  });

  test('and() and or() need at least two conditions', () => {
    const atLeastTwo = /^Error: .*at least two conditions/, conditions: s.books.Whereable[] = [];
    // @ts-expect-error
    assert.throws(() => dc.and(), atLeastTwo);
    // @ts-expect-error
    assert.throws(() => dc.or(), atLeastTwo);
    // @ts-expect-error
    assert.throws(() => dc.and({ id: 1 }), atLeastTwo);
    // @ts-expect-error
    assert.throws(() => dc.or({ id: 1 }), atLeastTwo);
    // @ts-expect-error -- there's no telling how many there are, so allOrEmpty() or anyAndNotEmpty() is needed
    assert.throws(() => dc.and(...conditions), atLeastTwo);
    // @ts-expect-error
    assert.throws(() => dc.or(...conditions), atLeastTwo);
  });

  test('allOrEmpty() is and(), but true when empty', async () => {
    assertResult(await books(dc.allOrEmpty()), [1, 2, 3, 4]);
    assertResult(await books(dc.allOrEmpty({ authorId: 2 })), [2, 3]);
    assertResult(await books(dc.allOrEmpty({ authorId: 2 }, { id: dc.gt(2) })), [3]);
    assertResult(await books({ id: dc.allOrEmpty() }), [1, 2, 3, 4]);
    assertResult(await books({ id: dc.allOrEmpty(dc.gt(1), dc.lt(4)) }), [2, 3]);
    // inner ORs are kept apart
    assertResult(await books(dc.allOrEmpty(db.sql<s.books.SQL>`${"id"} = 1 OR ${"id"} = 2`, { authorId: 2 })), [2]);
  });

  test('anyAndNotEmpty() is or(), but false when empty', async () => {
    assertResult(await books(dc.anyAndNotEmpty()), []);
    assertResult(await books(dc.anyAndNotEmpty({ authorId: 2 })), [2, 3]);
    assertResult(await books(dc.anyAndNotEmpty({ authorId: 2 }, { id: 4 })), [2, 3, 4]);
    assertResult(await books({ id: dc.anyAndNotEmpty() }), []);
    assertResult(await books({ id: dc.anyAndNotEmpty(dc.lt(2), dc.gt(3)) }), [1, 4]);
  });

  test('allOrEmpty() and anyAndNotEmpty() within other conditions', async () => {
    const none: s.books.Whereable[] = [];
    assertResult(await books(dc.and({ id: 1 }, dc.allOrEmpty(...none))), [1]);
    assertResult(await books(dc.and({ id: 1 }, dc.anyAndNotEmpty(...none))), []);
    assertResult(await books(dc.or({ id: 1 }, dc.anyAndNotEmpty(...none))), [1]);
    assertResult(await books(dc.not(dc.allOrEmpty(...none))), []);
    assertResult(await books(dc.not(dc.anyAndNotEmpty(...none))), [1, 2, 3, 4]);
  });

  test('nested (issue #178)', async () => {
    const query = db.select('books', dc.and(
      { title: dc.isIn(['Pride and Prejudice', 'Love in the Time of Cholera']) },
      dc.or({ authorId: dc.isIn([2, 3]) }, { updatedAt: dc.isIn([new Date(0)]) }),
    ), { columns: ['id'] });
    assertResult(await query.run(pool), [{ id: 2 }]);
  });
});

test('dates', async () => {
  assertResult(await books({ createdAt: dc.before(new Date('2020-02-15T00:00:00Z')) }), [1, 2]);
  assertResult(await books({ createdAt: dc.after('2020-02-15T00:00:00Z') }), [3, 4]);
  assertResult(await books({ createdAt: dc.lt(dc.now) }), [1, 2, 3, 4]);
  assertResult(await books({ createdAt: dc.gt(dc.fromNow(-1, 'day')) }), []);
  assertResult(await books({ createdAt: dc.lt(dc.fromNow(2, 'centuries')) }), [1, 2, 3, 4]);
});

test('arithmetic, in updates', async () => {
  await db.insert('nameCounts', { name: 'a', count: 5 }).run(pool);
  assertResult(await db.update('nameCounts', { count: dc.add(3) }, { name: 'a' }).run(pool), [{ name: 'a', count: 8 }]);
  assertResult(await db.update('nameCounts', { count: dc.subtract(6) }, { name: 'a' }).run(pool), [{ name: 'a', count: 2 }]);
});

test('arrays', async () => {
  await db.insert('customTypes', [{ numbers: [1, 2, 3] }, { numbers: [3, 4] }]).run(pool);
  const ids = async (condition: db.SQLFragment<any, any>) =>
    (await db.select('customTypes', { numbers: condition }, { order: byId }).run(pool)).map(row => row.id);
  assertResult(await ids(dc.arrayContains([3])), [1, 2]);
  assertResult(await ids(dc.arrayContains([1, 3])), [1]);
  assertResult(await ids(dc.arrayContainedIn([3, 4, 5])), [2]);
  assertResult(await ids(dc.arrayOverlaps([1, 9])), [1]);
});

test('type errors', () => {
  // @ts-expect-error -- wrong type of value
  db.select('books', { id: dc.eq('one') });
  // @ts-expect-error -- wrong type of list
  db.select('books', { id: dc.isIn(['one']) });
  // @ts-expect-error -- no such column
  db.select('books', { idd: dc.eq(1) });
  assert.ok(true);
});
