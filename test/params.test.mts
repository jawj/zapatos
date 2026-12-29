// these tests check compiled queries only, so they don't need a database

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';

const { conditions: dc } = db;

describe('db.param() values are passed through, not wrapped a second time', () => {
  test('in a Whereable', () => {
    const { text, values } = db.sql`${{ name: db.param('a') }}`.compile();
    assert.equal(text, '("name" = $1)');
    assert.deepEqual(values, ['a']);
  });

  test('in a Whereable, with a cast', () => {
    const { text, values } = db.sql`${{ name: db.param('a', 'text') }}`.compile();
    assert.equal(text, '("name" = CAST($1 AS text))');
    assert.deepEqual(values, ['a']);
  });

  test('in an array passed to vals()', () => {
    const { text, values } = db.sql`${db.vals([db.param(1, 'int4'), 2])}`.compile();
    assert.equal(text, 'CAST($1 AS int4), $2');
    assert.deepEqual(values, [1, 2]);
  });

  test('in an array passed to isIn()', () => {
    const { text, values } = db.sql`${{ id: dc.isIn([db.param(1, 'int4'), 2]) }}`.compile();
    assert.equal(text, '(("id" IN (CAST($1 AS int4), $2)))');
    assert.deepEqual(values, [1, 2]);
  });
});

describe('db.param() with a SQLFragment as the cast', () => {
  test('is interpolated as SQL', () => {
    const { text, values } = db.sql`${db.param('a', db.sql`${'mySchema.myType'}`)}, ${db.param(2)}`.compile();
    assert.equal(text, 'CAST($1 AS "mySchema"."myType"), $2');
    assert.deepEqual(values, ['a', 2]);
  });

  test('keeps parameters in order, if it has any', () => {
    const { text, values } = db.sql`${db.param('a', db.sql`x(${db.param('b')})`)}, ${db.param('c')}`.compile();
    assert.equal(text, 'CAST($1 AS x($2)), $3');
    assert.deepEqual(values, ['a', 'b', 'c']);
  });
});

describe('db.param() with castArrayParamsToJson and castObjectParamsToJson on', () => {
  before(() => { db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true }); });
  after(() => { db.setConfig({ castArrayParamsToJson: false, castObjectParamsToJson: false }); });

  const
    array = [1, 2],
    object = { a: 1 },
    compile = (value: unknown, cast?: boolean | string | db.SQLFragment<any, any>) => {
      const { text, values } = db.sql`${db.param(value, cast)}`.compile();
      return [text, ...values];
    };

  test('no cast, or true, means json', () => {
    for (const cast of [undefined, true]) {
      assert.deepEqual(compile(array, cast), ['CAST($1 AS "json")', '[1,2]']);
      assert.deepEqual(compile(object, cast), ['CAST($1 AS "json")', '{"a":1}']);
    }
  });

  test('false means no cast', () => {
    assert.deepEqual(compile(array, false), ['$1', array]);
    assert.deepEqual(compile(object, false), ['$1', object]);
  });

  test('any other type is used, and the value is passed through', () => {
    assert.deepEqual(compile(array, 'int[]'), ['CAST($1 AS int[])', array]);
    assert.deepEqual(compile(array, 'jsonb[]'), ['CAST($1 AS jsonb[])', array]);
    assert.deepEqual(compile(array, db.sql`int[]`), ['CAST($1 AS int[])', array]);
    assert.deepEqual(compile(object, 'text'), ['CAST($1 AS text)', object]);
  });

  test('a JSON type is used, and the value is converted to JSON', () => {
    for (const type of ['json', 'jsonb', 'JSONB', '"jsonb"', 'pg_catalog.jsonb']) {
      assert.deepEqual(compile(array, type), [`CAST($1 AS ${type})`, '[1,2]']);
      assert.deepEqual(compile(object, type), [`CAST($1 AS ${type})`, '{"a":1}']);
    }
    assert.deepEqual(compile(array, db.sql`jsonb`), ['CAST($1 AS jsonb)', '[1,2]']);
    assert.deepEqual(compile(object, db.sql`${'jsonb'}`), ['CAST($1 AS "jsonb")', '{"a":1}']);
  });

  test('other values are never converted', () => {
    assert.deepEqual(compile('[1]', 'jsonb'), ['CAST($1 AS jsonb)', '[1]']);
    assert.deepEqual(compile(null, 'jsonb'), ['CAST($1 AS jsonb)', null]);
  });

  test('an invalid type is still rejected', () => {
    assert.throws(() => compile(array, 'int); --'), /^Error: Invalid type for param cast/);
  });

  test('each setting applies only to its own kind of value', () => {
    db.setConfig({ castObjectParamsToJson: false });
    try {
      assert.deepEqual(compile(array, 'jsonb'), ['CAST($1 AS jsonb)', '[1,2]']);
      assert.deepEqual(compile(object, 'jsonb'), ['CAST($1 AS jsonb)', object]);
    } finally {
      db.setConfig({ castObjectParamsToJson: true });
    }
  });
});

test('db.param() converts arrays to JSON for JSON types, whatever the configuration', () => {
  const compile = (value: unknown, cast: string | db.SQLFragment<any, any>) => {
    const { text, values } = db.sql`${db.param(value, cast)}`.compile();
    return [text, ...values];
  };
  assert.deepEqual(compile([1, 2], 'jsonb'), ['CAST($1 AS jsonb)', '[1,2]']);
  assert.deepEqual(compile([], 'json'), ['CAST($1 AS json)', '[]']);
  assert.deepEqual(compile([], db.sql`jsonb`), ['CAST($1 AS jsonb)', '[]']);
  assert.deepEqual(compile([1, 2], 'int[]'), ['CAST($1 AS int[])', [1, 2]]);
  assert.deepEqual(compile([1, 2], 'jsonb[]'), ['CAST($1 AS jsonb[])', [1, 2]]);
});

describe('upsert updateValues', () => {
  // compiles an upsert, and returns the SQL for the updated column plus any
  // query parameters that follow the two inserted values
  const compileUpdateValue = (value: unknown) => {
    const { text, values } = db.upsert('t', { id: 1, name: 'x' }, 'id', {
      updateColumns: ['name'],
      updateValues: { name: value },
    }).compile();

    const match = text.match(/ DO UPDATE SET \("name"\) = ROW\((.*)\) RETURNING /);
    assert.ok(match, `Unexpected query: ${text}`);
    assert.deepEqual(values.slice(0, 2), [1, 'x']);
    return { sql: match[1], params: values.slice(2) };
  };

  const date = new Date(0);
  const plainValues: [string, unknown][] = [
    ['string', 'plain'],
    ['SQL injection attempt', 't.name" || (select current_user) || "t.name'],
    ['number', 5],
    ['boolean', false],
    ['null', null],
    ['Date', date],
    ['object', { a: 1 }],
    ['array', ['a', 'b']],
  ];

  for (const [description, value] of plainValues) {
    test(`${description} becomes a query parameter`, () => {
      assert.deepEqual(compileUpdateValue(value), { sql: '$3', params: [value] });
    });
  }

  // these already work, and need to carry on working

  test('SQLFragment is interpolated as SQL', () => {
    assert.deepEqual(compileUpdateValue(db.sql`${'t'}.${'name'} || '!'`), { sql: `"t"."name" || '!'`, params: [] });
  });

  test('Parameter is passed through', () => {
    assert.deepEqual(compileUpdateValue(db.param('a', 'text')), { sql: 'CAST($3 AS text)', params: ['a'] });
  });

  test('Default compiles to DEFAULT', () => {
    assert.deepEqual(compileUpdateValue(db.Default), { sql: 'DEFAULT', params: [] });
  });
});
