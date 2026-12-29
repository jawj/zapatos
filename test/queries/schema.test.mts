// checks that the types in ./support/zapatos, which the other tests are type-checked against,
// are what the generator produces from schema.sql

import { describe, test } from 'node:test';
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

describe('comments in the database are included', () => {
  const source = readFileSync(path.join(import.meta.dirname, 'support', 'zapatos', 'schema.d.ts'), 'utf8');

  // the lines of the JSDoc comments with a given title
  const docsFor = (name: string) => {
    const docs = [...source.matchAll(/\/\*\*\n([^]*?)\*\//g)]
      .map(([, content]) => content.split('\n').map(line => line.trim().replace(/^\* ?/, '')).slice(0, -1))
      .filter(([title]) => title === `**${name}**`);
    assert.notEqual(docs.length, 0);
    for (const doc of docs) assert.deepEqual(doc, docs[0]);
    return docs[0].slice(1);
  };

  const cases: [name: string, ...doc: string[]][] = [
    ['authors', '', 'People who write books', '- Table in database'],
    ['authors.name', '', 'Full name of author', '- `text` in database', '- `NOT NULL`, no default'],
    ['partitioned', '', 'A partitioned table', '- Table in database'],
    ['partitioned.date', '', 'Column of a partitioned table', '- `date` in database', '- `NOT NULL`, no default'],
    ['testview', '', 'A view', '- View in database'],
    ['testview.name', '', 'Column of a view', '- `text` in database', '- Nullable, no default'],
    ['matBooks', '', 'A materialized view', '- Materialized view in database'],
    ['matBooks.title', '', 'Full title of book', '- `text` in database', '- Materialized view column'],
    ['words', '', 'A foreign table', '- Foreign table in database'],
    ['words.word', '', 'Column of a foreign table', '- `text` in database', '- `NOT NULL`, no default'],
    ['extra.tableInOtherSchema', '', 'A table in another schema, src/**\\/*.sql', '- Table in database'],

    // these don't have comments of their own, and shouldn't get anyone else's
    ['books', '- Table in database'],
    ['partition2026', '- Table in database'],
    ['partition2026.date', '- `date` in database', '- `NOT NULL`, no default'],
    ['matBooks.name', '- `text` in database', '- Materialized view column'],
  ];
  for (const [name, ...doc] of cases) test(name, () => assert.deepEqual(docsFor(name), doc));
});
