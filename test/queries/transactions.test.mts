// db.transaction and its shortcuts

import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
beforeEach(async () => {
  await emptyTables(pool);
  await db.insert('bankAccounts', [{ balance: 50 }, { balance: 50 }, { balance: 50 }]).run(pool);
});

const balancesFrom = async (queryable: db.Queryable) =>
  (await db.select('bankAccounts', db.all, { order: { by: 'id', direction: 'ASC' } }).run(queryable)).map(a => a.balance);

const balances = () => balancesFrom(pool);

// there's a constraint that balances must be positive
const isOverdrawn = (err: any) => db.isDatabaseError(err, 'IntegrityConstraintViolation_CheckViolation');

const transferMoney = (from: number, to: number, amount: number, txnClientOrQueryable: db.Queryable | db.TxnClientForSerializable) =>
  db.serializable(txnClientOrQueryable, txnClient => Promise.all([
    db.update('bankAccounts', { balance: db.sql`${db.self} - ${db.param(amount)}` }, { id: from }).run(txnClient),
    db.update('bankAccounts', { balance: db.sql`${db.self} + ${db.param(amount)}` }, { id: to }).run(txnClient),
  ]));

const usingPool = (fn: (queryable: db.Queryable) => Promise<void>) => fn(pool);

const usingPoolClient = async (fn: (queryable: db.Queryable) => Promise<void>) => {
  const client = await pool.connect();
  try { await fn(client); } finally { client.release(); }
};

const usingClient = async (fn: (queryable: db.Queryable) => Promise<void>) => {
  const client = new pg.Client(pool.options);
  await client.connect();
  try { await fn(client); } finally { await client.end(); }
};

for (const [name, using] of Object.entries({ Pool: usingPool, PoolClient: usingPoolClient, Client: usingClient })) {
  describe(`given a ${name}`, () => {
    test('commits, and returns what the callback does', () => using(async queryable => {
      const result = await transferMoney(1, 2, 20, queryable);
      assertType<[s.bankAccounts.JSONSelectable[], s.bankAccounts.JSONSelectable[]]>()(result);
      assertResult(result, [[{ id: 1, balance: 30 }], [{ id: 2, balance: 70 }]]);
      assertResult(await balances(), [30, 70, 50]);
    }));

    test('rolls back on error', () => using(async queryable => {
      await assert.rejects(transferMoney(1, 2, 60, queryable), isOverdrawn);
      assertResult(await balances(), [50, 50, 50]);
      // the connection is still usable
      assertResult(await db.sql<db.SQL, { one: number }[]>`SELECT 1 AS one`.run(queryable), [{ one: 1 }]);
    }));

    test('composes: nested transactions join the outer one', () => using(async queryable => {
      await assert.rejects(db.serializable(queryable, async txnClient => {
        await transferMoney(1, 2, 40, txnClient);  // fine by itself
        await transferMoney(1, 3, 40, txnClient);
      }), isOverdrawn);
      assertResult(await balances(), [50, 50, 50]);
    }));
  });
}

test('isolation levels', async () => {
  const level = async (txnClient: db.Queryable) => {
    const [row] = await db.sql<db.SQL, { isolation: string; readOnly: string; deferrable: string }[]>`
      SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS "readOnly",
        current_setting('transaction_deferrable') AS deferrable`.run(txnClient);
    return row;
  };
  const off = 'off', on = 'on';
  assertResult(await db.serializable(pool, level), { isolation: 'serializable', readOnly: off, deferrable: off });
  assertResult(await db.repeatableRead(pool, level), { isolation: 'repeatable read', readOnly: off, deferrable: off });
  assertResult(await db.readCommitted(pool, level), { isolation: 'read committed', readOnly: off, deferrable: off });
  assertResult(await db.serializableRO(pool, level), { isolation: 'serializable', readOnly: on, deferrable: off });
  assertResult(await db.repeatableReadRO(pool, level), { isolation: 'repeatable read', readOnly: on, deferrable: off });
  assertResult(await db.readCommittedRO(pool, level), { isolation: 'read committed', readOnly: on, deferrable: off });
  assertResult(await db.serializableRODeferrable(pool, level), { isolation: 'serializable', readOnly: on, deferrable: on });
  assertResult(await db.transaction(pool, db.IsolationLevel.Serializable, level), { isolation: 'serializable', readOnly: off, deferrable: off });
});

test('a transaction client with too weak an isolation level is a type error', async () => {
  const needsSerializable = async (_txnClient: db.TxnClientForSerializable) => { };
  const needsReadCommitted = async (_txnClient: db.TxnClientForReadCommitted) => { };
  // @ts-expect-error
  await db.readCommitted(pool, txnClient => needsSerializable(txnClient));
  await db.serializable(pool, txnClient => needsReadCommitted(txnClient));  // stronger is fine
});

describe('retries', () => {
  const add = (queryable: db.Queryable, amount: number) =>
    db.update('bankAccounts', { balance: db.conditions.add(amount) }, { id: 1 }).run(queryable);

  const conflictingTransaction = (conflicts: number) => {
    let attempts = 0;
    return db.serializable(pool, async txnClient => {
      attempts += 1;
      await db.select('bankAccounts', db.all).run(txnClient);
      if (attempts <= conflicts) await add(pool, 100);  // outside the transaction, so ours must now fail
      const [account] = await add(txnClient, 1);
      return { attempts, account };
    });
  };

  const withConfig = async (fn: (messages: string[]) => Promise<void>) => {
    const messages: string[] = [], { transactionAttemptsMax, transactionRetryDelay } = db.getConfig();
    db.setConfig({ transactionAttemptsMax: 3, transactionRetryDelay: { minMs: 1, maxMs: 5 }, transactionListener: m => messages.push(m) });
    try { await fn(messages); } finally {
      db.setConfig({ transactionAttemptsMax, transactionRetryDelay, transactionListener: () => { } });
    }
  };

  test('after a serialization failure', () => withConfig(async messages => {
    const result = await conflictingTransaction(2);
    assertType<{ attempts: number; account: s.bankAccounts.JSONSelectable }>()(result);
    assertResult(result, { attempts: 3, account: { id: 1, balance: 251 } });
    assert.equal(messages.filter(m => m.startsWith('Retrying transaction')).length, 2);
  }));

  test('up to a limit', () => withConfig(async messages => {
    await assert.rejects(conflictingTransaction(Infinity), (err: any) => db.isDatabaseError(err, 'TransactionRollback_SerializationFailure'));
    assertResult(await balances(), [350, 50, 50]);  // from the three conflicting updates only
    assert.match(messages.at(-1)!, /attempt 3 of 3, giving up$/);
  }));
});

describe('when the rollback fails too', () => {
  const original = new Error('The original error');

  // kills the client's connection, and waits until the client knows about it
  const disconnect = async (client: db.Queryable) => {
    const [{ pid }] = await db.sql<db.SQL, [{ pid: number }]>`SELECT pg_backend_pid() AS pid`.run(client);
    const ended = new Promise(resolve => (client as pg.Client).once('end', resolve));
    await db.sql`SELECT pg_terminate_backend(${db.param(pid)})`.run(pool);
    await ended;
  };

  const usingOwnPool = async (options: pg.PoolConfig, fn: (ownPool: pg.Pool) => Promise<void>) => {
    const ownPool = new pg.Pool({ ...pool.options, max: 1, ...options });
    try { await fn(ownPool); } finally { await ownPool.end(); }
  };

  // note: with no 'error' listeners here, these also check that a lost connection isn't an uncaught exception
  test('the original error is thrown', () => usingOwnPool({}, async ownPool => {
    await assert.rejects(db.serializable(ownPool, async txnClient => {
      await disconnect(txnClient);
      throw original;
    }), err => err === original);
    assert.deepEqual(await balancesFrom(ownPool), [50, 50, 50]);  // the pool is still usable
  }));

  test('the original error is thrown, given a Client', async () => {
    const client = new pg.Client(pool.options);
    client.on('error', () => { });  // it's not our client, so this is up to the user
    await client.connect();
    await assert.rejects(db.serializable(client, async txnClient => {
      await disconnect(txnClient);
      throw original;
    }), err => err === original);
  });

  test('losing the connection is an error even if the callback succeeds', () => usingOwnPool({}, ownPool =>
    assert.rejects(db.serializable(ownPool, disconnect), /not queryable|Connection terminated/)));

  test('there is no retry', () => usingOwnPool({}, async ownPool => {
    const failure = Object.assign(new pg.DatabaseError('Serialization failure', 0, 'error'), { code: '40001' });
    let attempts = 0;
    await assert.rejects(db.serializable(ownPool, async txnClient => {
      attempts += 1;
      await disconnect(txnClient);
      throw failure;
    }), err => err === failure);
    assert.equal(attempts, 1);
  }));

  test('the connection is not reused with its transaction still open', () => usingOwnPool({ query_timeout: 200 }, async ownPool => {
    // the rollback has to wait for the slow query, so it times out as well
    await assert.rejects(db.serializable(ownPool, async txnClient => {
      await db.update('bankAccounts', { balance: 99 }, { id: 1 }).run(txnClient);
      await db.sql`SELECT pg_sleep(0.6)`.run(txnClient);
    }), /timeout/);
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.deepEqual(await balancesFrom(ownPool), [50, 50, 50]);
  }));

  test('error listeners are not left on pooled clients', () => usingOwnPool({}, async ownPool => {
    const listenerCount = async () => {
      const client = await ownPool.connect();
      try { return client.listenerCount('error'); } finally { client.release(); }
    };
    const before = await listenerCount();
    for (let i = 0; i < 3; i++) await db.serializable(ownPool, async () => { });
    assert.equal(await listenerCount(), before);
  }));
});
