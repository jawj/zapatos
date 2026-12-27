// how values of different Postgres types arrive, from shortcuts (via JSON) and from manual queries

process.env.TZ = 'America/New_York';

import { beforeEach, describe, test } from 'node:test';
import * as db from 'zapatos/db';
import type * as c from 'zapatos/custom';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
beforeEach(() => emptyTables(pool));

describe('types represented as strings', () => {
  const bytes = Buffer.from('abc'.repeat(100));
  const values = {
    date: '2020-01-02',
    arrdate: ['2020-01-02', '1945-08-08'],
    time: '18:23:12.345',
    arrtime: ['18:23:12.345', '19:23:12.345'],
    timetz: '18:23:56.19+02:15',
    arrtimetz: ['18:23:56.19+02:15', '19:23:56.19+02:15'],
    timestamp: '2020-01-01T18:23:03.123',
    arrtimestamp: ['2020-01-01T18:23:03.123', '2020-01-02T18:23:03.123'],
    timestamptz: '2020-01-01T18:23:03.123Z',
    arrtimestamptz: ['2020-01-01T18:23:03.123Z', '2020-01-03T18:23:03.123Z'],
    interval: 'P1Y2M3DT4H5M6S',
    int4range: '(0,10]',
    int8range: '(0,10]',
    numrange: '(0,10]',
    tsrange: '[2020-01-01T18:23:03,2020-01-01T19:23:03)',
    tstzrange: '(2020-01-01T18:23:03Z,2020-01-01T19:23:03Z]',
    daterange: '[2020-01-01,2021-01-03)',
    bytea: bytes,
    int8: 123,
    money: 123.4,
    numeric: 123.4,
  } satisfies s.stringreturning.Insertable;

  test('from shortcuts', async () => {
    const result = await db.insert('stringreturning', values).run(pool);
    assertType<s.stringreturning.JSONSelectable>()(result);
    assertResult(result, {
      date: '2020-01-02',
      arrdate: ['2020-01-02', '1945-08-08'],
      time: '18:23:12.345',
      arrtime: ['18:23:12.345', '19:23:12.345'],
      timetz: '18:23:56.19+02:15',
      arrtimetz: ['18:23:56.19+02:15', '19:23:56.19+02:15'],
      timestamp: '2020-01-01T18:23:03.123',
      arrtimestamp: ['2020-01-01T18:23:03.123', '2020-01-02T18:23:03.123'],
      timestamptz: '2020-01-01T18:23:03.123+00:00',
      arrtimestamptz: ['2020-01-01T18:23:03.123+00:00', '2020-01-03T18:23:03.123+00:00'],
      interval: '1 year 2 mons 3 days 04:05:06',
      int4range: '[1,11)',
      int8range: '[1,11)',
      numrange: '(0,10]',
      tsrange: '["2020-01-01 18:23:03","2020-01-01 19:23:03")',
      tstzrange: '("2020-01-01 18:23:03+00","2020-01-01 19:23:03+00"]',
      daterange: '[2020-01-01,2021-01-03)',
      bytea: `\\x${bytes.toString('hex')}`,
      int8: 123,
      money: '$123.40',
      numeric: 123.4,
    });
    assertResult(db.toBuffer(result.bytea), bytes);
  });

  test('from manual queries', async () => {
    await db.insert('stringreturning', values).run(pool);
    const [{ interval, ...row }] = await db.sql<s.stringreturning.SQL, s.stringreturning.Selectable[]>`SELECT * FROM ${"stringreturning"}`.run(pool);
    assertResult(row, {
      date: new Date('2020-01-02T00:00:00-05:00'),  // midnight local time
      arrdate: [new Date('2020-01-02T00:00:00-05:00'), new Date('1945-08-08T00:00:00-04:00')],
      time: '18:23:12.345',
      arrtime: ['18:23:12.345', '19:23:12.345'],
      timetz: '18:23:56.19+02:15',
      arrtimetz: ['18:23:56.19+02:15', '19:23:56.19+02:15'],
      timestamp: new Date('2020-01-01T18:23:03.123-05:00'),  // taken as local time
      arrtimestamp: [new Date('2020-01-01T18:23:03.123-05:00'), new Date('2020-01-02T18:23:03.123-05:00')],
      timestamptz: new Date('2020-01-01T18:23:03.123Z'),
      arrtimestamptz: [new Date('2020-01-01T18:23:03.123Z'), new Date('2020-01-03T18:23:03.123Z')],
      int4range: '[1,11)',
      int8range: '[1,11)',
      numrange: '(0,10]',
      tsrange: '["2020-01-01 18:23:03","2020-01-01 19:23:03")',
      tstzrange: '("2020-01-01 18:23:03+00","2020-01-01 19:23:03+00"]',
      daterange: '[2020-01-01,2021-01-03)',
      bytea: bytes,
      int8: '123',
      money: '$123.40',
      numeric: '123.4',
    });

    // known problem: the type says this is a string, but pg returns an object
    assertType<string | null>()(interval);
    assertResult({ ...interval as unknown as Record<string, number> }, { years: 1, months: 2, days: 3, hours: 4, minutes: 5, seconds: 6 });
  });

  test('unbounded ranges', async () => {
    const result = await db.insert('stringreturning', { int4range: '(0,]', daterange: '[,2021-01-03)' }, { returning: ['int4range', 'daterange'] }).run(pool);
    assertResult(result, { int4range: '[1,)', daterange: '(,2021-01-03)' });
  });
});

describe('int8 (PR #68)', () => {
  test('a number from shortcuts, but a string from manual queries', async () => {
    const inserted = await db.insert('int8test', { num: 12 }).run(pool);
    assertType<{ num: number | null }>()(inserted);
    assertResult(inserted, { num: 12 });
    assertResult(await db.selectOne('int8test', { num: '12' }).run(pool), { num: 12 });
    assertResult(await db.selectOne('int8test', { num: 12n }).run(pool), { num: 12 });

    const rows = await db.sql<s.int8test.SQL, s.int8test.Selectable[]>`SELECT * FROM ${"int8test"}`.run(pool);
    assertType<{ num: db.Int8String | null }[]>()(rows);
    assertResult(rows, [{ num: '12' }]);

    const viaJSON = await db.sql<s.int8test.SQL, { result: s.int8test.JSONSelectable[] }[]>`SELECT jsonb_agg(i.*) AS result FROM ${"int8test"} i`.run(pool);
    assertResult(viaJSON, [{ result: [{ num: 12 }] }]);
  });
});

describe('enums and custom types', () => {
  test('enums', () => {
    const all: s.every.appleEnvironment = ['PROD', 'Sandbox'];
    assertType<'PROD' | 'Sandbox'>()(all[0] as s.appleEnvironment);
  });

  test('domains, JSON, geometry and arrays', async () => {
    db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true });
    try {
      const location: c.PgGeometry = { type: 'Point', coordinates: [1, 2] };
      const inserted = await db.insert('customTypes', {
        structuredDocument: [1, 'two', { three: null }],
        location,
        otherLocation: db.param({ type: 'LineString', coordinates: [[1, 2], [3, 4]] }, true),
        name: 'x', alsoName: 'y', bar: '12', blah: 1.5,
        numbers: db.param([1, 2, 3], false),
      }, { returning: ['structuredDocument', 'location', 'otherLocation', 'name', 'alsoName', 'bar', 'blah', 'numbers', 'furtherLocations'] }).run(pool);

      const plain = <T extends c.PgGeometry>({ type, coordinates }: T) => ({ type, coordinates });  // drops `crs`, if present
      assertResult({ ...inserted, location: plain(inserted.location!), otherLocation: plain(inserted.otherLocation!) }, {
        structuredDocument: [1, 'two', { three: null }],
        location: { type: 'Point', coordinates: [1, 2] },
        otherLocation: { type: 'LineString', coordinates: [[1, 2], [3, 4]] },
        name: 'x', alsoName: 'y', bar: '12', blah: 1.5,
        numbers: [1, 2, 3],
        furtherLocations: null,
      });
    } finally {
      db.setConfig({ castArrayParamsToJson: false, castObjectParamsToJson: false });
    }
  });
});
