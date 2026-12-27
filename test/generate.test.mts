// these tests feed awkward and malicious names, comments and defaults to the generator
// (via a stand-in for the database), and check what TypeScript makes of the output

import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import ts from 'typescript';
import { finaliseConfig, generate, tsForConfig, type Config } from 'zapatos/generate';

interface FakeDb {
  table?: string;
  relationType?: 'table' | 'view' | 'mview';
  column?: string;
  udtName?: string;
  domainName?: string;
  description?: string;
  defaultValue?: string;
  index?: string;
  enums?: Record<string, string[]>;
}

const useFakeDb = (fake: FakeDb) => {
  const { table = 't', relationType = 'table', enums = {} } = fake;
  const rowsForQuery = (text: string) => {
    if (text.includes('information_schema.tables')) return [{ name: table, type: relationType, insertable: true }];
    if (text.includes('pg_enum')) return Object.entries(enums).flatMap(([name, values]) => values.map(value => ({ name, value })));
    if (text.includes('pg_indexes')) return [{ indexname: fake.index ?? 't_pkey' }];
    if (text.includes('AS "column"')) return [{
      column: fake.column ?? 'a',
      isNullable: false,
      isGenerated: false,
      hasDefault: fake.defaultValue !== undefined,
      defaultValue: fake.defaultValue ?? null,
      udtName: fake.udtName ?? 'text',
      domainName: fake.domainName ?? null,
      description: fake.description ?? null,
    }];
    throw new Error(`Unexpected query: ${text}`);
  };
  mock.method(pg.Pool.prototype, 'query', async (q: pg.QueryConfig) => ({ rows: rowsForQuery(q.text) }));
};

const tsFor = async (fake: FakeDb, config: Config = {}) => {
  useFakeDb(fake);
  return (await tsForConfig(finaliseConfig({ warningListener: false, ...config }), () => { })).ts;
};

// the whole file should be one module declaration, containing only types
const assertOnlyTypes = (source: string) => {
  const file = ts.createSourceFile('schema.ts', source, ts.ScriptTarget.ES2022, true);
  const { diagnostics = [] } = ts.transpileModule(source, { reportDiagnostics: true });
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);

  assert.equal(file.statements.length, 1);
  const check = (node: ts.Node) => {
    if (ts.isModuleBlock(node)) for (const statement of node.statements) assert.ok(
      ts.isImportDeclaration(statement) || ts.isModuleDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement),
      `Unexpected statement: ${statement.getText()}`
    );
    ts.forEachChild(node, check);
  };
  check(file);
  return file;
};

// the values of the string literals in every type alias with the given name
const literalsIn = (file: ts.SourceFile, aliasName: string) => {
  const result: string[][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === aliasName) {
      const literals: string[] = [];
      const collect = (n: ts.Node) => {
        if (ts.isStringLiteral(n)) literals.push(n.text);
        ts.forEachChild(n, collect);
      };
      collect(node.type);
      if (literals.length > 0) result.push(literals);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return result;
};

const interfaceKeys = (file: ts.SourceFile) => {
  const result: Record<string, string[]> = {};
  const visit = (node: ts.Node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text !== 'schemaVersionCanary') {
      result[node.name.text] = node.members.map(m => {
        assert.ok(m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)));
        return m.name.text;
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return result;
};

afterEach(() => mock.restoreAll());

const configs: Record<string, Config> = {
  'unprefixed schema': {},
  'prefixed schema': { unprefixedSchema: null },
};

const awkwardStrings = [
  `it's`,
  `say "hi"`,
  'back\\slash',
  `trailing backslash\\`,
  `both \\' and \\"`,
  'new\nline',
  'carriage\rreturn',
  'line\u2028separator',
  '`${1}`',
  '*/ comment /*',
  `x'}} INJECTED(); /*`,
  `x": 1 }}} INJECTED(); /*`,
];

const awkwardComments = [
  '*/',
  '**/',
  '*/*',
  '*/5 * * * *',
  'matches src/**/*.ts',
  'over\ntwo lines',
  '*/ } } } INJECTED(); declare module "x" { namespace t { interface X { /*',
];

for (const [configName, config] of Object.entries(configs)) describe(configName, () => {

  for (const s of awkwardStrings) {
    const name = JSON.stringify(s);

    test(`enum label ${name}`, async () => {
      const file = assertOnlyTypes(await tsFor({ enums: { e: [s, 'other'] }, udtName: 'e' }, config));
      assert.deepEqual(literalsIn(file, 'e'), [[s, 'other'], [s, 'other']]);
    });

    test(`index name ${name}`, async () => {
      const file = assertOnlyTypes(await tsFor({ index: s }, config));
      assert.deepEqual(literalsIn(file, 'UniqueIndex'), [[s]]);
    });

    test(`column name ${name}`, async () => {
      const file = assertOnlyTypes(await tsFor({ column: s }, config));
      assert.deepEqual(interfaceKeys(file),
        { Selectable: [s], JSONSelectable: [s], Whereable: [s], Insertable: [s], Updatable: [s] });
    });
  }

  for (const s of awkwardComments) {
    const name = JSON.stringify(s);

    test(`column comment ${name}`, async () => {
      assertOnlyTypes(await tsFor({ description: s }, config));
      assertOnlyTypes(await tsFor({ description: s, relationType: 'mview' }, config));
    });

    test(`column default ${name}`, async () => {
      assertOnlyTypes(await tsFor({ defaultValue: s }, config));
    });

    test(`domain and type names ${name}`, async () => {
      assertOnlyTypes(await tsFor({ domainName: s }, config));
      assertOnlyTypes(await tsFor({ udtName: s }, config));
    });
  }
});

describe('names that must be identifiers', () => {
  const illegalNames = ['my-table', 'my table', '1st', '', 'a.b', `it's`, 'class', 'default', 't{}} INJECTED(); namespace q', 'x\n'];
  const legalNames = ['users', 'Users', '_private', 'with$dollar', 'user', 'order', 'type', 'café', '表', 'constructor'];

  for (const name of illegalNames) {
    const quoted = JSON.stringify(name);

    test(`table ${quoted} is refused`, async () => {
      await assert.rejects(tsFor({ table: name }), (e: Error) =>
        e.message.includes(`* table or view ${quoted} in schema "public"\n`));
    });

    test(`enum ${quoted} is refused`, async () => {
      await assert.rejects(tsFor({ enums: { [name]: ['a'] } }), (e: Error) =>
        e.message.includes(`* enum ${quoted} in schema "public"\n`));
    });

    test(`schema ${quoted} is refused`, async () => {
      await assert.rejects(tsFor({}, { schemas: { [name]: { include: '*', exclude: [] } } }), (e: Error) =>
        e.message.includes(`* schema ${quoted}\n`));
    });
  }

  for (const name of legalNames) test(`${name} is accepted`, async () => {
    assertOnlyTypes(await tsFor({ table: name }));
    assertOnlyTypes(await tsFor({}, { schemas: { [name]: { include: '*', exclude: [] } } }));
    if (name !== 'constructor') assertOnlyTypes(await tsFor({ enums: { [name]: ['a'] }, udtName: name }));
  });

  test('all illegal names are reported together', async () => {
    await assert.rejects(tsFor({ table: 'my-table', enums: { 'my-enum': ['a'] } }), (e: Error) =>
      e.message.includes('my-table') && e.message.includes('my-enum'));
  });

  test('an excluded table is not refused', async () => {
    assertOnlyTypes(await tsFor({ table: 'my-table' }, { schemas: { public: { include: '*', exclude: ['my-table'] } } }));
  });

  test('nothing is written when a name is refused', async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'zapatos-test-'));
    try {
      useFakeDb({ table: 'my-table' });
      await assert.rejects(generate({ outDir, warningListener: false }));
      assert.equal(existsSync(path.join(outDir, 'zapatos')), false);
    } finally {
      rmSync(outDir, { recursive: true });
    }
  });
});
