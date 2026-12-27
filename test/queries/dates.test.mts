// conversions between dates and strings: only the last of these needs the database

process.env.TZ = 'America/New_York';  // so that local time and UTC differ

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { asRow, resetLibrary, untitled } from './support/fixtures.mts';
import { useTestDb } from './support/testDb.mts';

const date = new Date('2021-05-25T23:25:12.987Z');
const lateDate = new Date('2021-05-26T01:02:03.004Z');  // still the 25th in New York
const maybe = <T,>(x: T): T | null => x;

test('toString', () => {
  const timestamptz = db.toString(date, 'timestamptz');
  assertType<db.TimestampTzString>()(timestamptz);
  assertResult(timestamptz, '2021-05-25T23:25:12.987Z');

  const timestamp = db.toString(date, 'timestamp:local');
  assertType<db.TimestampString>()(timestamp);
  assertResult(timestamp, '2021-05-25T19:25:12.987');
  assertResult(db.toString(lateDate, 'timestamp:UTC'), '2021-05-26T01:02:03.004');

  const dateString = db.toString(lateDate, 'date:local');
  assertType<db.DateString>()(dateString);
  assertResult(dateString, '2021-05-25');
  assertResult(db.toString(lateDate, 'date:UTC'), '2021-05-26');
});

test('toDate', () => {
  const converted = db.toDate('2021-05-25T23:25:12.987Z');
  assertType<Date>()(converted);
  assertResult(converted, date);
  assertResult(db.toDate('2021-05-25T19:25:12.987', 'local'), date);
  assertResult(db.toDate('2021-05-25T23:25:12.987', 'UTC'), date);
  assertResult(db.toDate('2021-05-25', 'local'), new Date('2021-05-25T04:00:00Z'));
  assertResult(db.toDate('2021-05-25', 'UTC'), new Date('2021-05-25T00:00:00Z'));

  // @ts-expect-error -- local or UTC must be specified
  db.toDate('2021-05-25');
});

test('nulls', () => {
  assertType<null>()(db.toDate(null));
  assertType<null>()(db.toString(null, 'timestamptz'));
  assertType<Date | null>()(db.toDate(maybe<db.TimestampTzString>('2021-05-25T23:25:12.987Z')));
  assertType<Date | null>()(db.toDate(maybe<db.DateString>('2021-05-25'), 'UTC'));
  assertType<db.TimestampTzString | null>()(db.toString(maybe(date), 'timestamptz'));
  assertType<db.DateString | null>()(db.toString(maybe(date), 'date:local'));
  assertResult(db.toDate(null), null);
  assertResult(db.toString(null, 'date:UTC'), null);
});

test('strict', () => {
  class CustomDate {
    iso: string;
    constructor(iso: string) { this.iso = iso; }
  }
  const toCustomDate = db.strict<db.TimestampTzString, CustomDate>(iso => new CustomDate(iso));

  const converted = toCustomDate('2021-05-25T23:25:12.987Z');
  assertType<CustomDate>()(converted);
  assertResult(converted, new CustomDate('2021-05-25T23:25:12.987Z'));
  assertType<CustomDate | null>()(toCustomDate(maybe<db.TimestampTzString>('2021-05-25T23:25:12.987Z')));

  const nothing = toCustomDate(null);
  assertType<null>()(nothing);
  assertResult(nothing, null);
});

describe('in queries', async () => {
  const pool = await useTestDb();
  await resetLibrary(pool);

  test('timestamptz is a string from shortcuts, but a Date from manual queries', async () => {
    const book = await db.selectExactlyOne('books', { id: 4 }).run(pool);
    assertType<db.TimestampTzString>()(book.createdAt);
    assertResult(book.createdAt, '2020-04-01T12:34:56.789012+00:00');

    const [row] = await db.sql<s.books.SQL, s.books.Selectable[]>`SELECT * FROM ${"books"} WHERE ${{ id: 4 }}`.run(pool);
    assertType<Date>()(row.createdAt);
    assertResult(row.createdAt, new Date('2020-04-01T12:34:56.789Z'));
  });

  test('a Date loses microseconds, so may not match', async () => {
    const { createdAt } = asRow(untitled);
    const find = async (condition: s.books.Whereable['createdAt'] & {}) => (await db.selectOne('books', { createdAt: condition }).run(pool))?.id;
    assert.equal(await find(createdAt), undefined);
    assert.equal(await find(db.toDate(untitled.createdAt)), undefined);
    assert.equal(await find(db.sql`date_trunc('milliseconds', ${db.self}) = ${db.param(createdAt)}`), 4);
    assert.equal(await find(untitled.createdAt), 4);
  });
});
