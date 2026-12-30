// how values of different Postgres types arrive, from shortcuts (via JSON) and from manual queries

process.env.TZ = 'America/New_York';

import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as c from 'zapatos/custom';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const { conditions: dc } = db;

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

    // this is an object with methods
    assertType<db.PostgresInterval | null>()(interval);
    assertResult({ ...interval! } as Record<string, unknown> as Record<string, number>, { years: 1, months: 2, days: 3, hours: 4, minutes: 5, seconds: 6 });
    assertResult(interval!.toPostgres(), '6 seconds 5 minutes 4 hours 3 days 2 months 1 years');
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

describe('domains whose types depend on the context', () => {
  const values = { bigNumber: 12, price: 1.5, moment: '2020-01-01T00:00:00+00:00', blob: '\\x0102' } as const;
  const columns = ['bigNumber', 'price', 'moment', 'blob'] as const;
  type Expected = {
    bigNumber: number | null;
    price: number | db.NonFiniteString | null;
    moment: db.TimestampTzString | null;
    blob: db.ByteArrayString | null;
  };

  test('shortcuts', async () => {
    const expected: Expected = values;
    assertResult(await db.insert('domains', values, { returning: columns }).run(pool), expected);
    assertResult(await db.selectOne('domains', { price: 1.5 }, { columns }).run(pool), expected);
    assertResult(await db.sum('domains', db.all, { column: 'price' }).run(pool), 1.5);
    assertResult(await db.max('domains', db.all, { column: 'bigNumber' }).run(pool), 12);
    assertResult(await db.update('domains', { price: db.sql`${db.self} + ${db.param(1)}` }, { price: dc.gt(1) }, { returning: ['price'] }).run(pool), [{ price: 2.5 }]);
  });

  test('manual queries', async () => {
    await db.insert('domains', values).run(pool);
    const [row] = await db.sql<s.domains.SQL, s.domains.Selectable[]>`SELECT * FROM ${'domains'} WHERE ${{ bigNumber: 12 }}`.run(pool);
    assertType<db.Int8String | null>()(row.bigNumber);
    assertType<db.NumericString | db.NonFiniteString | null>()(row.price);
    assertType<Date | null>()(row.moment);
    assertType<Buffer | null>()(row.blob);
    assert.deepEqual([row.bigNumber, row.price, row.moment, row.blob], ['12', '1.50', new Date(values.moment), Buffer.from([1, 2])]);
  });

  test('all the types an ordinary column accepts', async () => {
    for (const row of [
      { bigNumber: 12n, price: '1.5', moment: new Date(values.moment), blob: Buffer.from([1, 2]) },
      { bigNumber: '12', price: 1.5, moment: values.moment, blob: values.blob },
    ] satisfies s.domains.Insertable[]) {
      assertResult(await db.insert('domains', row, { returning: columns }).run(pool), values as Expected);
      assertResult(await db.deletes('domains', { bigNumber: row.bigNumber, price: row.price, moment: row.moment, blob: row.blob }, { returning: columns }).run(pool), [values as Expected]);
    }
  });

  test('type errors', () => {
    // @ts-expect-error
    const price: s.domains.Insertable = { price: true };
    // @ts-expect-error
    const moment: s.domains.Whereable = { moment: 1 };
    assert.ok(price && moment);
  });
});

describe('db.InContext', () => {
  type ByContext = db.TypeByContext<{ Selectable: string; JSONSelectable: number; Input: string | number }>;

  test('picks a type by context', () => {
    assertType<string>()('' as db.InContext<ByContext, 'Selectable'>);
    assertType<number>()(1 as db.InContext<ByContext, 'JSONSelectable'>);
    assertType<string | number>()('' as db.InContext<ByContext, 'Input'>);
  });

  test('leaves other types alone', () => {
    type Lookalike = { Selectable: string; JSONSelectable: number; Input: boolean };
    const lookalike: Lookalike = { Selectable: '', JSONSelectable: 1, Input: true };
    assertType<Lookalike>()(lookalike as db.InContext<Lookalike, 'Selectable'>);
    assertType<string | number[] | null>()(null as db.InContext<string | number[] | null, 'Input'>);
    assertType<db.JSONValue>()({} as db.InContext<db.JSONValue, 'JSONSelectable'>);

    // placeholders for unknown types are `any`, and that has to stay as it is
    type IsAny<T> = 0 extends (1 & T) ? true : false;
    assertType<true>()(true as IsAny<db.InContext<any, 'Selectable'>>);
  });

  test('needs every context', () => {
    // @ts-expect-error
    const incomplete = {} as db.TypeByContext<{ Selectable: string }>;
    assert.ok(incomplete);
  });
});

describe('every type, and arrays of them', () => {
  // pg turns times without a time zone into local ones
  const localDate = new Date(2020, 0, 2), localTime = new Date(2020, 0, 2, 3, 4), time = new Date('2020-01-02T03:04:00Z');

  // the same in manual queries and shortcuts
  const same = {
    money: '$12.50', time: '03:04:00', timetz: '03:04:00+00',
    int4range: '[1,3)', int8range: '[1,3)', numrange: '[1,3)', daterange: '[2020-01-01,2020-01-02)',
    tsrange: '["2020-01-01 00:00:00","2020-01-02 00:00:00")', tstzrange: '["2020-01-01 00:00:00+00","2020-01-02 00:00:00+00")',
    bpchar: 'a', varchar: 'b', text: 'c', citext: 'd', name: 'e', char: 'f', enum: 'ok',
    uuid: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', inet: '1.2.3.4',
    int2: 1, int4: 2, float4: 1.5, float8: 2.5, bool: true, json: { a: 1 }, jsonb: { b: 2 },
  } as const;

  const fromShortcuts = {
    ...same, int8: 12, numeric: 1.5, bytea: '\\x0102', interval: '1 day 02:03:00', oid: '3',
    date: '2020-01-02', timestamp: '2020-01-02T03:04:00', timestamptz: '2020-01-02T03:04:00+00:00',
  } as const;

  const fromManualQueries = {
    ...same, int8: '12', numeric: '1.50', bytea: Buffer.from([1, 2]), oid: 3,
    date: localDate, timestamp: localTime, timestamptz: time,
  } as const;

  const insertable: s.allTypes.Insertable = { ...fromShortcuts, numeric: '1.50', json: db.param({ a: 1 }, true), jsonb: db.param({ b: 2 }, true) };

  const arraysInsertable = Object.fromEntries(Object.entries(insertable).map(([k, v]) => [k,
    k === 'json' || k === 'jsonb' ? [(v as db.Parameter).value] : [v]])) as s.allArrays.Insertable;

  type Row = s.allTypes.Selectable;
  type Arrays = s.allArrays.Selectable;

  test('from shortcuts', async () => {
    const result = await db.insert('allTypes', insertable).run(pool);
    assertResult(result, fromShortcuts);
    assertType<string | null>()(result.oid);
    assertType<string | null>()(result.interval);

    const { json, jsonb, ...others } = fromShortcuts;
    const arrays = await db.insert('allArrays', arraysInsertable).run(pool);
    assertResult(arrays, {
      ...Object.fromEntries(Object.entries(others).map(([k, v]) => [k, [v]])) as { [K in keyof typeof others]: (typeof others)[K][] },
      json: [{ a: 1 }], jsonb: [{ b: 2 }],
    });
    assertType<string[] | null>()(arrays.oid);
    assertType<s.extra.mood[] | null>()(arrays.enum);
  });

  test('from manual queries', async () => {
    await db.insert('allTypes', insertable).run(pool);
    const [{ interval, ...row }] = await db.sql<s.allTypes.SQL, Row[]>`SELECT * FROM ${'allTypes'}`.run(pool);
    assertResult(row, fromManualQueries);
    assertType<db.PostgresInterval | null>()(interval);
    assertResult([interval!.days, interval!.hours, interval!.minutes, interval!.toISO()], [1, 2, 3, 'P0Y0M1DT2H3M0S']);
  });

  test('arrays from manual queries: some are parsed by pg, and some are not', async () => {
    await db.insert('allArrays', arraysInsertable).run(pool);
    const [{ interval, ...row }] = await db.sql<s.allArrays.SQL, Arrays[]>`SELECT * FROM ${'allArrays'}`.run(pool);
    assertResult(row, {
      int8: ['12'], bytea: [Buffer.from([1, 2])], oid: [3],
      date: [localDate], timestamp: [localTime], timestamptz: [time],
      money: ['$12.50'], time: ['03:04:00'], timetz: ['03:04:00+00'], numrange: ['[1,3)'],
      bpchar: ['a'], varchar: ['b'], text: ['c'], uuid: [same.uuid], inet: ['1.2.3.4'],
      int2: [1], int4: [2], float4: [1.5], float8: [2.5], bool: [true], json: [{ a: 1 }], jsonb: [{ b: 2 }],

      numeric: [1.5],  // unlike a single numeric, which is a string

      citext: '{d}', name: '{e}', char: '{f}', enum: '{ok}',
      int4range: '{"[1,3)"}', int8range: '{"[1,3)"}', daterange: '{"[2020-01-01,2020-01-02)"}',
      tsrange: '{"[\\"2020-01-01 00:00:00\\",\\"2020-01-02 00:00:00\\")"}',
      tstzrange: '{"[\\"2020-01-01 00:00:00+00\\",\\"2020-01-02 00:00:00+00\\")"}',
    });
    assertType<number[] | null>()(row.numeric);
    assertType<string | null>()(row.enum);
    assertType<string | null>()(row.daterange);
    assertType<db.PostgresInterval[] | null>()(interval);
    assertResult(interval!.map(i => i.toISO()), ['P0Y0M1DT2H3M0S']);
  });

  test('intervals and oids can be passed back in', async () => {
    const { oid } = await db.insert('allTypes', insertable).run(pool);
    const [{ interval }] = await db.sql<s.allTypes.SQL, Row[]>`SELECT ${'interval'} FROM ${'allTypes'}`.run(pool);

    for (const castObjectParamsToJson of [false, true]) {
      db.setConfig({ castObjectParamsToJson });
      try {
        assertResult(await db.count('allTypes', { interval: interval!, oid: oid! }).run(pool), 1);
        assertResult(await db.count('allTypes', { interval: '26 hours 3 minutes', oid: 3 }).run(pool), 1);
        const updated = await db.update('allTypes', { interval: interval! }, { oid: 3 }, { returning: ['interval'] }).run(pool);
        assertResult(updated, [{ interval: '1 day 02:03:00' }]);
      } finally {
        db.setConfig({ castObjectParamsToJson: false });
      }
    }

    // @ts-expect-error -- a plain object doesn't work
    await assert.rejects(db.update('allTypes', { interval: { days: 1 } }, { oid: 3 }).run(pool), /invalid input syntax for type interval/);
  });
});

describe('NaN, Infinity and -Infinity', () => {
  type MaybeNumber = number | db.NonFiniteString | null;
  // Infinity in a numeric is not supported until Postgres 14
  const cases = [['NaN', NaN, true], ['Infinity', Infinity, false], ['-Infinity', -Infinity, false]] as const;

  for (const [string, number, inNumeric] of cases) test(string, async () => {
    const numeric = inNumeric ? string : null;

    // they come from shortcuts as strings, whether supplied as strings or numbers
    for (const value of [string, number]) {
      const values: s.allTypes.Insertable = { float4: value, float8: value, numeric: inNumeric ? value : null };
      const row = await db.insert('allTypes', values, { returning: ['float4', 'float8', 'numeric'] }).run(pool);
      assertType<{ float4: MaybeNumber; float8: MaybeNumber; numeric: MaybeNumber }>()(row);
      assertResult(row, { float4: string, float8: string, numeric });
      assert.deepEqual([Number(row.float4), Number(row.float8)], [number, number]);

      // and results can be passed back in
      assertResult((await db.update('allTypes', row, { float8: row.float8! }).run(pool)).length, 1);
      assertResult(await db.count('allTypes', { float4: value, float8: db.conditions.eq(value) }).run(pool), 1);

      const arrays = await db.insert('allArrays', { float8: [value, 1.5] }, { returning: ['float8'] }).run(pool);
      assertType<{ float8: (number | db.NonFiniteString)[] | null }>()(arrays);
      assertResult(arrays, { float8: [string, 1.5] });

      const max = await db.max('allTypes', db.all, { column: 'float8' }).run(pool);
      assertType<MaybeNumber>()(max);
      assertResult(max, string);
      const sum = await db.sum('allTypes', db.all, { column: 'float8' }).run(pool);
      assertType<number | null>()(sum);
      assertResult(sum, number);

      // in manual queries, pg turns only the floats into numbers
      const [manual] = await db.sql<s.allTypes.SQL, s.allTypes.Selectable[]>`SELECT * FROM ${'allTypes'}`.run(pool);
      assertType<number | null>()(manual.float8);
      assertType<db.NumericString | db.NonFiniteString | null>()(manual.numeric);
      assertResult([manual.float4, manual.float8, manual.numeric], [number, number, numeric]);

      await db.truncate('allTypes').run(pool);
    }
  });

  test('type errors', () => {
    const { float8 } = { float8: 1 } as s.allTypes.JSONSelectable;
    // @ts-expect-error -- might be a string
    assert.equal(float8! + 1, 2);
    assert.equal(Number(float8) + 1, 2);
    // @ts-expect-error
    const values: s.allTypes.Insertable = { float8: 'nan' };
    assert.ok(values);
  });
});

describe('infinity and -infinity as dates and timestamps', () => {
  // the test schema is generated without `infiniteDates`, so these are the types we'd get with it
  type WithInfinity<T> = { [K in keyof T]: T[K] | db.InfiniteDateString };
  type Column = 'date' | 'timestamp' | 'timestamptz';
  const columns: Column[] = ['date', 'timestamp', 'timestamptz'];

  for (const [string, number] of [['infinity', Infinity], ['-infinity', -Infinity]] as const) test(string, async () => {
    const values: WithInfinity<Pick<s.allTypes.Insertable, Column>> = { date: string, timestamp: string, timestamptz: string };

    // they come from shortcuts as strings
    const row = await db.insert('allTypes', values as s.allTypes.Insertable, { returning: columns }).run(pool);
    assert.deepEqual(row, values);
    assertResult(await db.count('allTypes', values as s.allTypes.Whereable).run(pool), 1);
    assert.equal(await db.max('allTypes', db.all, { column: 'timestamptz' }).run(pool), string);

    const arrays = await db.insert('allArrays', { timestamptz: [string as db.TimestampTzString] }, { returning: ['timestamptz'] }).run(pool);
    assert.deepEqual(arrays, { timestamptz: [string] });

    // in manual queries, pg turns them into numbers
    const [manual] = await db.sql<s.allTypes.SQL>`SELECT ${db.cols(columns)} FROM ${'allTypes'}`.run(pool);
    assert.deepEqual(manual, { date: number, timestamp: number, timestamptz: number });
    const [manualArrays] = await db.sql<s.allArrays.SQL>`SELECT ${'timestamptz'} FROM ${'allArrays'}`.run(pool);
    assert.deepEqual(manualArrays, { timestamptz: [number] });
  });

  test('type errors', () => {
    // @ts-expect-error -- needs `infiniteDates`
    const values: s.allTypes.Insertable = { date: 'infinity' };
    assert.ok(values);

    const toDate = (d: db.TimestampTzString | db.InfiniteDateString) => {
      // @ts-expect-error -- there's no infinite Date
      db.toDate(d);
      return d === 'infinity' || d === '-infinity' ? null : db.toDate(d);
    };
    assert.equal(toDate('infinity'), null);
    assertResult(toDate('2020-01-01T00:00:00Z'), new Date(Date.UTC(2020, 0, 1)));
  });
});
