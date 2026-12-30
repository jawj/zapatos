import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as anyDb from 'zapatos/db';

const db: any = anyDb;  // there's no generated schema here, so the types wouldn't help

describe('how upsert tells an INSERT from an UPDATE', () => {
  afterEach(() => db.setConfig({ postgresVersion: undefined }));

  const returningFor = (postgresVersion: number | undefined, table = 't', options = {}) => {
    db.setConfig({ postgresVersion });
    return db.upsert(table, { a: 1 }, 'a', options).compile().text.match(/RETURNING.*$/s)[0];
  };

  for (const version of [undefined, 14, 17]) test(`xmax, when postgresVersion is ${version}`, () => {
    for (const table of ['t', 'old']) {
      const returning = returningFor(version, table);
      assert.match(returning, /CASE WHEN xmax = 0 THEN 'INSERT' ELSE 'UPDATE' END/);
      assert.doesNotMatch(returning, /\bold\.|OLD AS/);
    }
  });

  for (const version of [18, 19]) test(`old, when postgresVersion is ${version}`, () => {
    for (const table of ['t', 'old.t', 'told']) {
      const returning = returningFor(version, table);
      assert.match(returning, /CASE WHEN old\.\* IS NOT DISTINCT FROM NULL THEN 'INSERT' ELSE 'UPDATE' END/);
      assert.doesNotMatch(returning, /xmax|OLD AS/);
    }
  });

  test('old has another name if the table is itself called old', () => {
    for (const table of ['old', 's.old']) {
      const returning = returningFor(18, table);
      assert.match(returning, /^RETURNING WITH \(OLD AS zapatos_old\) .*CASE WHEN zapatos_old\.\* IS NOT DISTINCT FROM NULL THEN/s);
    }
  });

  test('neither, if the report is suppressed', () => {
    for (const version of [undefined, 18]) for (const table of ['t', 'old']) {
      assert.doesNotMatch(returningFor(version, table, { reportAction: 'suppress' }), /xmax|DISTINCT|zapatos_old/);
    }
  });
});
