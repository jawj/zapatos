// db.enableCustomJSONParsingForLargeNumbers, which has a file to itself because it affects pg globally

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import * as db from 'zapatos/db';
import { assertResult } from './support/assertions.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();

// the type of a result, as generated when `customJSONParsingForLargeNumbers` is true in the config
type LargeNum = { num: number | db.Int8String | null };
type Float = number | db.FloatString | null;

test('large numbers are inexact by default', async () => {
  const result = await db.insert('int8test', { num: '9007199254740993' }).run(pool);
  assertResult(result, { num: 9007199254740992 });
});

test('large numbers are strings when enabled, and others still numbers (issues #172 and #175)', async () => {
  db.enableCustomJSONParsingForLargeNumbers(pg);
  for (const num of ['29007199254740990', '9007199254740993', '-9007199254740993'] as const) {
    const inserted: LargeNum = await db.insert('int8test', { num }).run(pool);
    assertResult(inserted, { num });
    const selected: LargeNum = await db.selectExactlyOne('int8test', { num: BigInt(num) }, { order: { by: 'num', direction: 'ASC' } }).run(pool);
    assertResult(selected, { num });
  }
  assertResult(await db.insert('int8test', { num: 12 }).run(pool), { num: 12 });
});

test('large whole floats are strings too when enabled, and convert back exactly', async () => {
  db.enableCustomJSONParsingForLargeNumbers(pg);
  const cases: [float8: number, expected: Float][] = [
    [1.5, 1.5],
    [0.1234567890123456, 0.1234567890123456],
    [Number.MAX_SAFE_INTEGER, 9007199254740991],
    [1e16, '10000000000000000'],
    [-1e17, '-100000000000000000'],
    [6.02214076e23, '602214076000000000000000'],
    [Number.MAX_VALUE, `${BigInt(Number.MAX_VALUE)}`.slice(0, 17).padEnd(309, '0') as db.FloatString],
  ];
  for (const [float8, expected] of cases) {
    const { float8: single } = await db.insert('allTypes', { float8 }).run(pool) as { float8: Float };
    assertResult(single, expected);
    assert.equal(Number(single), float8);

    const { float8: array } = await db.insert('allArrays', { float8: [float8] }).run(pool) as { float8: Float[] | null };
    assertResult(array, [expected]);

    // the result can be passed back in, and `pg` itself always gives a number
    const rows = await db.sql<db.SQL, { float8: number }[]>`SELECT ${db.param(single)}::float8 AS "float8"`.run(pool);
    assertResult(rows, [{ float8 }]);
  }
});
