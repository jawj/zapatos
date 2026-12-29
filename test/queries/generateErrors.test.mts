// what happens when generating types fails: the caller gets the error, the process carries on,
// connections are closed, and nothing is written

import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { generate, type Config } from 'zapatos/generate';
import { useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
const connectionString = pool.options.connectionString!;
const nowhere = 'postgresql://postgres@localhost:1/nowhere';
const schemas = { public: {}, UK: {} };

let outDir: string;
beforeEach(() => { outDir = mkdtempSync(path.join(tmpdir(), 'zapatos-test-')); });
afterEach(() => {
  mock.restoreAll();
  rmSync(outDir, { recursive: true });
});

describe('generate', () => {
  // if the process were to exit, the test runner would report this file as failed
  const failsWith = async (expected: object, config: Config) => {
    const end = mock.method(pg.Pool.prototype, 'end');
    await assert.rejects(generate({ outDir, warningListener: false, schemas, ...config }), expected);
    assert.equal(end.mock.callCount(), 1);
    assert.deepEqual(readdirSync(outDir), []);
  };

  const connections = async () => {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'zapatos-generate-test'`);
    return rows[0].n as number;
  };

  test('when it fails to connect', () => failsWith({ code: 'ECONNREFUSED' }, { db: { connectionString: nowhere } }));

  test('when a query fails, while others are running and waiting', async () => {
    // swap one of the queries for one that fails
    const query: (...args: any[]) => Promise<pg.QueryResult> = pg.Pool.prototype.query;
    let columnQueries = 0, connectionsBefore = 0;
    mock.method(pg.Pool.prototype, 'query', async function (this: pg.Pool, q: pg.QueryConfig) {
      if (this === pool || !q.text.includes('AS "column"') || columnQueries++ !== 15) return query.call(this, q);
      connectionsBefore = await connections();
      return query.call(this, 'SELECT "nonexistent"');
    });

    const errors: string[] = [];
    await failsWith({ code: '42703', message: 'column "nonexistent" does not exist' }, {
      db: { connectionString, application_name: 'zapatos-generate-test' },
      debugListener: message => { if (message.includes('*** error')) errors.push(message); },
    });

    assert.ok(connectionsBefore > 1);
    // (any after the first are from queries that were still to come, and found the pool closed)
    assert.match(errors[0], /column "nonexistent" does not exist/);

    // Postgres can take a moment to notice that a connection has closed
    for (let i = 0; i < 50 && await connections() > 0; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(await connections(), 0);
  });

  test('when a listener or custom function throws', () => failsWith({ message: 'oh no' }, {
    db: { connectionString },
    customTypesTransform: () => { throw new Error('oh no'); },
  }));

  test('losing an idle connection is not an error', async () => {
    const query: (...args: any[]) => Promise<pg.QueryResult> = pg.Pool.prototype.query;
    mock.method(pg.Pool.prototype, 'query', async function (this: pg.Pool, q: pg.QueryConfig) {
      const result = await query.call(this, q);
      if (this !== pool) this.emit('error', new Error('Connection terminated unexpectedly'), undefined as any);
      return result;
    });
    await generate({ db: { connectionString }, outDir, warningListener: false, schemas });
    assert.deepEqual(readdirSync(outDir), ['zapatos']);
  });
});

describe('the command-line tool', () => {
  const cli = path.join(import.meta.dirname, '..', '..', 'dist', 'generate', 'cli.js');
  const run = (config: object) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, JSON.stringify({ warningListener: false, ...config })], { cwd: outDir, encoding: 'utf8' });
    return { status, stdout, stderr, files: readdirSync(outDir) };
  };

  test('success', () => {
    assert.deepEqual(run({ db: { connectionString }, schemas }), { status: 0, stdout: '', stderr: '', files: ['zapatos'] });
  });

  for (const [description, config, expected] of [
    ['failure to connect', { db: { connectionString: nowhere } }, /ECONNREFUSED/],
    ['invalid config', { schemas: { public: '*' } }, /Error: Zapatos config: the value for schema "public" must be an object/],
  ] as const) test(`${description} is reported, with an exit code of 1`, () => {
    const { status, stdout, stderr, files } = run(config);
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.match(stderr, expected);
    assert.deepEqual(files, []);
  });
});
