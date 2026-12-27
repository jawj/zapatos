// db.enableCustomJSONParsingForLargeNumbers, which has a file to itself because it affects pg globally

import { test } from 'node:test';
import pg from 'pg';
import * as db from 'zapatos/db';
import { assertResult } from './support/assertions.mts';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();

// the type of a result, as generated when `customJSONParsingForLargeNumbers` is true in the config
type LargeNum = { num: number | db.Int8String | null };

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
