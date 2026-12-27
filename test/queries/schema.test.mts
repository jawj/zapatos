// checks that the types in ./support/zapatos, which the other tests are type-checked against,
// are what the generator produces from schema.sql

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generate } from 'zapatos/generate';
import { useTestDb } from './support/testDb.mts';
import { zapatosConfig } from './support/zapatosConfig.mts';

const pool = await useTestDb();

test('generated types are as expected (if a change is intended, run `npm run test:schema`)', async () => {
  const outDir = mkdtempSync(path.join(tmpdir(), 'zapatos-test-'));
  try {
    await generate({ ...zapatosConfig, warningListener: false, outDir, db: { connectionString: pool.options.connectionString! } });
    const read = (dir: string) => readFileSync(path.join(dir, 'zapatos', 'schema.d.ts'), 'utf8');
    const customTypes = (dir: string) => readdirSync(path.join(dir, 'zapatos', 'custom')).sort();
    assert.equal(read(outDir), read(path.join(import.meta.dirname, 'support')));
    assert.deepEqual(customTypes(outDir), customTypes(path.join(import.meta.dirname, 'support')));
  } finally {
    rmSync(outDir, { recursive: true });
  }
});
