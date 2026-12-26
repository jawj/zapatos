// these tests check compiled queries only, so they don't need a database

import { describe, test } from 'node:test';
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
    assert.equal(text, '("name" = CAST($1 AS "text"))');
    assert.deepEqual(values, ['a']);
  });

  test('in an array passed to vals()', () => {
    const { text, values } = db.sql`${db.vals([db.param(1, 'int4'), 2])}`.compile();
    assert.equal(text, 'CAST($1 AS "int4"), $2');
    assert.deepEqual(values, [1, 2]);
  });

  test('in an array passed to isIn()', () => {
    const { text, values } = db.sql`${{ id: dc.isIn([db.param(1, 'int4'), 2]) }}`.compile();
    assert.equal(text, '(("id" IN (CAST($1 AS "int4"), $2)))');
    assert.deepEqual(values, [1, 2]);
  });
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
    assert.deepEqual(compileUpdateValue(db.param('a', 'text')), { sql: 'CAST($3 AS "text")', params: ['a'] });
  });

  test('Default compiles to DEFAULT', () => {
    assert.deepEqual(compileUpdateValue(db.Default), { sql: 'DEFAULT', params: [] });
  });
});
