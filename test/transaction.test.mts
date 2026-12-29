// these tests check how transactions treat what they're given, using stand-ins for the database
// (for tests against a real database, see queries/transactions.test.mts)

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import Module from 'node:module';
import type Pg from 'pg';
import * as db from 'zapatos/db';

// `pg.native` needs the `pg-native` package, which has to be compiled, so substitute an empty class:
// that's enough to create real `pg.native` clients and pools, though not to connect them
// (this has to be in place before `pg` is loaded, because importing it as an ES module looks up `pg.native`)
const
  moduleLoader = Module as unknown as { _load: (name: string, ...args: unknown[]) => unknown },
  originalLoad = moduleLoader._load;

moduleLoader._load = function (name, ...args) {
  return name === 'pg-native' ? class { } : originalLoad.call(this, name, ...args);
};
const
  pg: typeof Pg = Module.createRequire(import.meta.url)('pg'),
  native = pg.native!;
moduleLoader._load = originalLoad;

for (const [name, { Client, Pool }] of Object.entries({ 'pg': pg, 'pg.native': native })) {
  describe(`${name} clients and pools are told apart`, () => {
    const standIns = () => {
      const
        log: string[] = [],
        client = new Client(),
        pool = new Pool();

      Object.assign(client, {
        connect: async () => { log.push('client.connect'); },
        query: async ({ text }: { text: string }) => { log.push(text); return { rows: [] }; },
        release: () => { log.push('client.release'); },
      });
      Object.assign(pool, {
        connect: async () => { log.push('pool.connect'); return client; },
      });
      return { log, client, pool };
    };

    const queries = ['START TRANSACTION ISOLATION LEVEL SERIALIZABLE', 'SELECT 1', 'COMMIT'];

    test('a client is used as it is', async () => {
      const { log, client } = standIns();
      await db.serializable(client, txnClient => db.sql`SELECT 1`.run(txnClient));
      assert.deepEqual(log, queries);
    });

    test('a client is checked out of a pool, and released', async () => {
      const { log, pool } = standIns();
      await db.serializable(pool, txnClient => db.sql`SELECT 1`.run(txnClient));
      assert.deepEqual(log, ['pool.connect', ...queries, 'client.release']);
    });
  });
}

test("zapatos/db doesn't load pg", () => {
  const loaded = execFileSync(process.execPath, ['-e', `
    require('zapatos/db');
    console.log(JSON.stringify(Object.keys(require.cache)));
  `], { cwd: import.meta.dirname, encoding: 'utf8' });

  const paths: string[] = JSON.parse(loaded);
  assert.ok(paths.some(path => /[\\/]db[\\/]transaction\.js$/.test(path)), 'Expected zapatos/db to be loaded');
  assert.deepEqual(paths.filter(path => /[\\/]node_modules[\\/]pg[\\/]/.test(path)), []);
});
