// these tests put SQL injection attempts everywhere the API accepts a string,
// and check that they can't escape the quoting of the compiled query

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';

const { conditions: dc } = db;

type MakeQuery = (x: any) => db.SQLFragment<any, any>;

const payloads = [
  'x" INJECTED "y',    // breaks out of double-quotes
  '"x" INJECTED "y"',  // could be mistaken for something already quoted
  'x INJECTED y',      // works only where there are no quotes
];

const isInjected = (text: string) =>
  text.replace(/"(?:[^"]|"")*"/g, '').includes('INJECTED');

const fragment = db.sql`1`;
const selectWith = (options: any) => db.select('t', db.all, options);
const upsertWith = (options: any) => db.upsert('t', { a: 1 }, 'a', options);

const positions: Record<string, MakeQuery> = {
  // names
  'table': x => db.select(x, db.all),
  'string in sql template': x => db.sql`${x}`,
  'cols()': x => db.sql`${db.cols([x])}`,
  'parent()': x => selectWith({ lateral: { a: db.select('u', { b: db.parent(x) }) } }),
  'insert key': x => db.insert('t', { [x]: 1 }),
  'multi-row insert key': x => db.insert('t', [{ [x]: 1 }, { a: 1 }]),
  'update key': x => db.update('t', { [x]: 1 }, {}),
  'update where key': x => db.update('t', { a: 1 }, { [x]: 1 }),
  'deletes where key': x => db.deletes('t', { [x]: 1 }),
  'select where key': x => db.select('t', { [x]: 1 }),
  'select where string': x => db.select('t', x),
  'select where array': x => db.select('t', [x] as any),
  'dc.or key': x => dc.or({ [x]: 1 }, { id: 1 }),
  'dc.and key': x => dc.and({ [x]: 1 }, { id: 1 }),
  'dc.not key': x => dc.not({ [x]: 1 }),
  'returning': x => db.insert('t', { a: 1 }, { returning: [x] }),
  'columns': x => selectWith({ columns: [x] }),
  'extras key': x => selectWith({ extras: { [x]: fragment } }),
  'extras column': x => selectWith({ extras: { a: x } }),
  'order by': x => selectWith({ order: { by: x, direction: 'ASC' } }),
  'groupBy': x => selectWith({ groupBy: x }),
  'groupBy array': x => selectWith({ groupBy: [x] }),
  'having key': x => selectWith({ having: { [x]: 1 } }),
  'distinct': x => selectWith({ distinct: x }),
  'distinct array': x => selectWith({ distinct: [x] }),
  'alias': x => selectWith({ alias: x }),
  'lateral key': x => selectWith({ lateral: { [x]: db.select('u', db.all) } }),
  'lock of': x => selectWith({ lock: { for: 'UPDATE', of: x } }),
  'count column': x => db.count('t', db.all, { column: x }),
  'count column lateral': x => db.count('t', db.all, { column: { lateral: x }, lateral: { [x]: db.count('u', db.all) } } as any),
  'count columns': x => db.count('t', db.all, { columns: [x] }),
  'upsert key': x => db.upsert('t', { [x]: 1 }, 'a'),
  'upsert conflict column': x => db.upsert('t', { a: 1 }, x),
  'upsert constraint': x => db.upsert('t', { a: 1 }, db.constraint(x)),
  'upsert updateColumns': x => upsertWith({ updateColumns: [x] }),
  'upsert noNullUpdateColumns': x => upsertWith({ updateColumns: [x], noNullUpdateColumns: [x] }),
  'upsert updateValues key': x => upsertWith({ updateValues: { [x]: 1 } }),
  'truncate table': x => db.truncate(x),

  // values
  'param()': x => db.sql`${db.param(x)}`,
  'vals()': x => db.sql`${db.vals([x])}`,
  'insert value': x => db.insert('t', { a: x }),
  'multi-row insert value': x => db.insert('t', [{ a: x }, { b: x }]),
  'insert object value': x => db.insert('t', { a: { [x]: x } }),
  'insert array value': x => db.insert('t', { a: [x] }),
  'update value': x => db.update('t', { a: x }, {}),
  'deletes where value': x => db.deletes('t', { a: x }),
  'select where value': x => db.select('t', { a: x }),
  'select where object value': x => db.select('t', { a: { [x]: x } }),
  'select where array value': x => db.select('t', { a: [x] }),
  'having value': x => selectWith({ having: { a: x } }),
  'limit': x => selectWith({ limit: x }),
  'limit withTies': x => selectWith({ limit: x, withTies: true }),
  'offset': x => selectWith({ offset: x }),
  'upsert value': x => db.upsert('t', { a: x }, 'a'),
  'upsert updateValues value': x => upsertWith({ updateValues: { a: x } }),
  'upsert updateValues object': x => upsertWith({ updateValues: { a: { [x]: x } } }),
  'upsert updateValues array': x => upsertWith({ updateValues: { a: [x] } }),
  'prepared name': x => db.sql`1`.prepared(x),
  'dc.fromNow number': x => db.sql`${dc.fromNow(x)}`,
  'dc.fromNow unit': x => db.sql`${dc.fromNow(1, x)}`,
};

// all other condition helpers, called with as many arguments as they take
const handledSeparately = ['or', 'and', 'not', 'fromNow'];
const takesArray = ['isIn', 'isNotIn', 'arrayContains', 'arrayContainedIn', 'arrayOverlaps'];
for (const [name, helper] of Object.entries<any>(dc)) {
  if (typeof helper !== 'function' || handledSeparately.includes(name)) continue;
  positions[`dc.${name}`] = x => {
    const arg = takesArray.includes(name) ? [x] : x;
    return db.sql`${{ a: helper(...Array(helper.length).fill(arg)) }}`;
  };
}

describe('injection attempts stay inside quotes or parameters', () => {
  for (const [name, makeQuery] of Object.entries(positions)) {
    test(name, () => {
      for (const payload of payloads) {
        const { text } = makeQuery(payload).compile();
        assert.ok(!isInjected(text), `Injected: ${text}`);
      }
    });
  }
});

describe('unrecognised SQL keywords are rejected', () => {
  const keywordPositions: Record<string, MakeQuery> = {
    'order direction': x => selectWith({ order: { by: 'a', direction: x } }),
    'order nulls': x => selectWith({ order: { by: 'a', direction: 'ASC', nulls: x } }),
    'lock for': x => selectWith({ lock: { for: x } }),
    'lock wait': x => selectWith({ lock: { for: 'UPDATE', wait: x } }),
    'truncate option': x => db.truncate('t', x),
    'aggregate function': x => db.select('t', db.all, {}, db.SelectResultMode.Numeric, x),
  };
  for (const [name, makeQuery] of Object.entries(keywordPositions)) {
    test(name, () => {
      for (const payload of payloads) assert.throws(() => makeQuery(payload), { name: 'Error' });
    });
  }
});

describe('param() casts must look like types', () => {
  const compiled = (cast: any) => db.sql`${db.param(1, cast)}`.compile().text;

  test('anything else is rejected', () => {
    const notTypes = [
      'int) INJECTED (x', 'int); INJECTED --', 'int)', '(int', 'int(', 'int((1))', 'int(1)(2)', 'int(1) INJECTED (x)',
      'int -- INJECTED', 'int /* INJECTED */', 'int; INJECTED', "int 'INJECTED'", 'int $$INJECTED$$', 'int, INJECTED', 'int = INJECTED',
      'int(INJECTED())', "int('INJECTED')", 'int(1 INJECTED)', 'int[INJECTED]', 'int[', 'int]', 'int[1] INJECTED', 'int[]INJECTED',
      '"x" INJECTED "y"', '"x" "y"', '"x', 'x"', '"x"y"', '""', 'x" INJECTED "y', '"x"")', '"x""") INJECTED ("y"',
      '', ' ', '.', 'x.', '.x', 'x..y', '1', '1x', 'int\n--', 'int\n', 'int\0', 'int\u2028',
    ];
    for (const notType of notTypes) assert.throws(() => compiled(notType), /^Error: .*cast/, notType);
  });

  test('as are other kinds of value', () => {
    for (const notType of [1, null, {}, ['int'], { toString: () => 'int' }, Symbol('int')]) assert.throws(() => compiled(notType), /^Error: .*cast/);
  });

  test('odd names are fine if quoted', () => {
    for (const type of ['"x INJECTED y"', '"x""; INJECTED --"', '"a.b"."c)"[]']) assert.equal(compiled(type), `CAST($1 AS ${type})`);
  });

  test('long input is rejected quickly', () => {
    const n = 20_000;
    const long = ['x '.repeat(n) + ';', 'x'.repeat(n) + ';', 'x' + '[]'.repeat(n) + ';', '"' + '""'.repeat(n), 'x(' + '1,'.repeat(n) + ';', 'x' + ' '.repeat(n) + ';', 'x' + '.x'.repeat(n) + ';'];
    for (const notType of long) {
      const start = performance.now();
      assert.throws(() => compiled(notType), /^Error: .*cast/);
      assert.ok(performance.now() - start < 1000, `Took too long: ${notType.slice(0, 10)}…`);
    }
  });
});

describe('legitimate names and keywords still work', () => {
  const compiled = (name: string) => db.sql`${name}`.compile().text;

  test('plain name', () => assert.equal(compiled('myTable'), '"myTable"'));
  test('schema-qualified name', () => assert.equal(compiled('mySchema.myTable'), '"mySchema"."myTable"'));
  test('already-quoted name', () => assert.equal(compiled('"myTable"'), '"myTable"'));
  test('already-quoted, schema-qualified name', () => assert.equal(compiled('"mySchema"."myTable"'), '"mySchema"."myTable"'));
  test('already-quoted name with an escaped quote', () => assert.equal(compiled('"we""ird"'), '"we""ird"'));
  test('name containing a quote', () => assert.equal(compiled('we"ird'), '"we""ird"'));

  test('lock options', () => {
    assert.match(selectWith({ lock: { for: 'NO KEY UPDATE', of: 't', wait: 'SKIP LOCKED' } }).compile().text, / FOR NO KEY UPDATE OF "t" SKIP LOCKED/);
  });
  test('truncate options', () => {
    assert.equal(db.truncate(['t', 'u'], 'RESTART IDENTITY', 'CASCADE').compile().text, 'TRUNCATE "t", "u" RESTART IDENTITY CASCADE');
  });
});
