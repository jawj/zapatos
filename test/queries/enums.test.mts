// enums from a different schema to the table that uses them

import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';
import { emptyTables, useTestDb } from './support/testDb.mts';

const pool = await useTestDb();
const row = { mood: 'ok', appleEnvironment: 'orchard', secret: 'x' } as const;
const columns = ['mood', 'appleEnvironment', 'secret'] as const;

beforeEach(async () => {
  await emptyTables(pool);
  await db.insert('enumsFromElsewhere', row).run(pool);
});

test('from the unprefixed schema', async () => {
  const result = await db.selectExactlyOne('enumsFromElsewhere', { mood: 'ok' }, { columns }).run(pool);
  assertType<'sad' | 'ok' | 'happy'>()(result.mood);
  assertType<s.extra.appleEnvironment>()(result.appleEnvironment);
  assertType<'x' | 'y' | null>()(result.secret);
  assertResult(result, row);

  const updated = await db.update('enumsFromElsewhere', { appleEnvironment: 'fruit bowl' }, { appleEnvironment: 'orchard' }, { returning: ['appleEnvironment'] }).run(pool);
  assertResult(updated, [{ appleEnvironment: 'fruit bowl' }]);
});

test('arrays and domains', async () => {
  const result = await db.insert('enumsFromElsewhere', { ...row, moods: ['sad', 'happy'], moodList: ['ok'] }, { returning: ['moods', 'moodList'] }).run(pool);
  assertType<s.extra.mood[] | null>()(result.moods);
  assertType<s.extra.mood[] | null>()(result.moodList);
  assertResult(result, { moods: ['sad', 'happy'], moodList: ['ok'] });
});

test('from a prefixed schema', async () => {
  const visitor = await db.insert('UK.visitors', { party: 'Democrat', device: 'PROD' }).run(pool);
  assertType<s.US.parties>()(visitor.party);
  assertType<s.appleEnvironment | null>()(visitor.device);
  assertResult(visitor, { party: 'Democrat', device: 'PROD' });

  const device = await db.insert('extra.devices', { environment: 'Sandbox' }).run(pool);
  assertType<s.appleEnvironment>()(device.environment);
  assertResult(device, { environment: 'Sandbox' });
});

test('in views', async () => {
  const { mood, appleEnvironment } = row;
  const view = await db.selectExactlyOne('enumsView', db.all).run(pool);
  assertType<s.extra.appleEnvironment | null>()(view.appleEnvironment);
  assertResult(view, { mood, appleEnvironment });

  await pool.query('REFRESH MATERIALIZED VIEW "enumsMatView"');
  const matView = await db.selectExactlyOne('enumsMatView', db.all).run(pool);
  assertType<s.extra.appleEnvironment | null>()(matView.appleEnvironment);
  assertType<s.extra.mood[] | null>()(matView.moodList);
  assertResult(matView, { mood, appleEnvironment, moodList: null });
});

test("the wrong schema's values are rejected, by Postgres and TypeScript", async () => {
  // @ts-expect-error
  await assert.rejects(db.insert('enumsFromElsewhere', { ...row, appleEnvironment: 'PROD' }).run(pool), /invalid input value for enum extra."appleEnvironment"/);
  // @ts-expect-error
  await assert.rejects(db.insert('UK.visitors', { party: 'Labour' }).run(pool), /invalid input value for enum "US".parties/);
  // @ts-expect-error
  await assert.rejects(db.insert('enumsFromElsewhere', { ...row, secret: 'z' }).run(pool), /invalid input value for enum hidden.secret/);
});
