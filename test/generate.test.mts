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
  tables?: string[];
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
  const { table = 't', tables = [table], relationType = 'table', enums = {} } = fake;
  const rowsForQuery = (text: string, schema: string) => {
    if (text.includes('information_schema.tables')) return tables.map(name => ({ schema, name, type: relationType, insertable: true }));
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
  mock.method(pg.Pool.prototype, 'query', async (q: pg.QueryConfig) => ({ rows: rowsForQuery(q.text, q.values![0]) }));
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

describe('names of tables, enums and schemas', () => {
  // the names of the namespaces and types directly inside the module or namespace with the given path
  const namesIn = (file: ts.SourceFile, ...namespacePath: string[]) => {
    let names: string[] = [];
    const visit = (statements: ts.NodeArray<ts.Statement>, [next, ...rest]: string[]) => {
      const found = statements.filter(s => ts.isModuleDeclaration(s) || ts.isTypeAliasDeclaration(s));
      if (next === undefined) names = names.concat(found.map(s => s.name.text));
      else for (const s of found) {
        if (ts.isModuleDeclaration(s) && s.name.text === next && s.body && ts.isModuleBlock(s.body)) visit(s.body.statements, rest);
      }
    };
    visit(file.statements, ['zapatos/schema', ...namespacePath]);
    return names;
  };

  // the types given by, e.g., SelectableForTable
  const lookup = (file: ts.SourceFile, aliasName: string) => {
    const result: Record<string, string> = {};
    const visit = (node: ts.Node) => {
      if (ts.isTypeAliasDeclaration(node) && node.name.text === aliasName) {
        assert.ok(ts.isIndexedAccessTypeNode(node.type) && ts.isTypeLiteralNode(node.type.objectType));
        for (const member of node.type.objectType.members) {
          assert.ok(ts.isPropertySignature(member) && (ts.isStringLiteral(member.name) || ts.isIdentifier(member.name)));
          result[member.name.text] = member.type!.getText();
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return result;
  };

  const schemas = (...names: string[]): Config => ({ schemas: Object.fromEntries(names.map(name => [name, { include: '*', exclude: [] }])) });

  const names: [name: string, identifier: string][] = [
    // legal names are left alone
    ...['users', 'Users', '_private', 'with$dollar', 'user', 'order', 'type', 'café', '表', 'constructor', 'my_table', 'class_']
      .map((name): [string, string] => [name, name]),

    ['my-table', 'my_table'],
    ['my table', 'my_table'],
    ['my - table', 'my_table'],
    ['-table-', '_table_'],
    ['1st', '_1st'],
    ['2024 stats', '_2024_stats'],
    ['café-表', 'café_表'],
    ['🙂', '_'],
    [`it's`, 'it_s'],
    [`say "hi"`, 'say_hi_'],
    ['back\\slash', 'back_slash'],
    ['x\n', 'x_'],
    ['*/ x /*', '_x_'],
    ['class', 'class_'],
    ['default', 'default_'],
    ['t{}} INJECTED(); namespace q', 't_INJECTED_namespace_q'],
  ];

  for (const [name, identifier] of names) {
    const title = `${JSON.stringify(name)} -> ${identifier}`;

    test(`table ${title}`, async () => {
      const file = assertOnlyTypes(await tsFor({ table: name }));
      assert.ok(namesIn(file).includes(identifier));
      assert.deepEqual(literalsIn(file, 'Table'), [[name]]);
      assert.deepEqual(lookup(file, 'SelectableForTable'), { [name]: `${identifier}.Selectable` });
    });

    test(`schema ${title}`, async () => {
      const file = assertOnlyTypes(await tsFor({}, schemas(name)));
      assert.deepEqual(namesIn(file, identifier).slice(0, 1), ['t']);
      assert.deepEqual(literalsIn(file, 'Table'), [[`${name}.t`]]);
      assert.deepEqual(literalsIn(file, 'Schema'), [[name]]);
      assert.deepEqual(literalsIn(file, 'AllSchemas'), [[name]]);
      assert.deepEqual(lookup(file, 'SelectableForTable'), { [`${name}.t`]: `${identifier}.t.Selectable` });
    });

    test(`unprefixed schema ${title}`, async () => {
      const file = assertOnlyTypes(await tsFor({}, { ...schemas(name), unprefixedSchema: name }));
      assert.ok(namesIn(file, identifier).includes('AllBaseTables'));
      assert.deepEqual(literalsIn(file, 'Table'), [['t']]);
    });

    if (name !== 'constructor') test(`enum ${title}`, async () => {
      const column = async (udtName: string) => {
        const source = await tsFor({ enums: { [name]: ['a'] }, udtName });
        const file = assertOnlyTypes(source);
        assert.ok(namesIn(file).includes(identifier));
        assert.deepEqual(namesIn(file, 'every'), [identifier]);
        return source.match(/interface Selectable \{[^]*?\n +a: (.*);/)?.[1];
      };
      assert.equal(await column(name), identifier);
      assert.equal(await column(`_${name}`), `${identifier}[]`);
    });
  }

  const assertRefused = async (fake: FakeDb, config: Config, ...problems: string[]) =>
    assert.rejects(tsFor(fake, config), (e: Error) => {
      assert.deepEqual(e.message.split('\n').filter(line => line.startsWith('* ')), problems.map(p => `* ${p}`));
      return true;
    });

  test('names that would become the same identifier are refused', async () => {
    await assertRefused({ tables: ['my-table', 'my_table'] }, {},
      'tables or views "my-table" and "my_table" in schema "public" would both be my_table');
    await assertRefused({ tables: ['a b', 'a-b', 'a_b'] }, schemas('extra'),
      'tables or views "a b", "a-b" and "a_b" in schema "extra" would all be a_b');
    await assertRefused({ enums: { 'my-enum': ['a'], 'my enum': ['a'] } }, {},
      'enums "my-enum" and "my enum" in schema "public" would both be my_enum');
    await assertRefused({}, schemas('my-schema', 'my_schema'),
      'schemas "my-schema" and "my_schema" would both be my_schema');
  });

  test('a prefixed schema and an unprefixed table that would become the same identifier are refused', async () => {
    await assertRefused({ table: 'my_name' }, schemas('public', 'my-name'),
      'schema "my-name" and table or view "my_name" in schema "public" would both be my_name');
  });

  test('names only clash with others of the same kind, in the same schema', async () => {
    assertOnlyTypes(await tsFor({ table: 'my-name', enums: { my_name: ['a'] } }));
    assertOnlyTypes(await tsFor({ table: 'my-name' }, schemas('public', 'extra')));
    assertOnlyTypes(await tsFor({ table: 'my-name' }, { ...schemas('my_name'), unprefixedSchema: null }));
  });

  test('tables and schemas with a dot are refused, since queries would misread them', async () => {
    await assertRefused({ table: 'a.b' }, {}, 'table or view "a.b" in schema "public" contains a dot');
    await assertRefused({}, schemas('a.b'), 'schema "a.b" contains a dot');
  });

  test('enums with a dot are accepted', async () => {
    assert.ok(namesIn(assertOnlyTypes(await tsFor({ enums: { 'a.b': ['a'] } }))).includes('a_b'));
  });

  test('all problems are reported together', async () => {
    await assertRefused({ tables: ['a.b', 'my-table', 'my_table'], enums: { 'my-enum': ['a'], my_enum: ['a'] } }, {},
      'table or view "a.b" in schema "public" contains a dot',
      'tables or views "my-table" and "my_table" in schema "public" would both be my_table',
      'enums "my-enum" and "my_enum" in schema "public" would both be my_enum');
  });

  test('an excluded table is not refused', async () => {
    const excluding = (table: string): Config => ({ schemas: { public: { include: '*', exclude: [table] } } });
    assertOnlyTypes(await tsFor({ table: 'a.b' }, excluding('a.b')));
    assertOnlyTypes(await tsFor({ tables: ['my-table', 'my_table'] }, excluding('my-table')));
  });

  test('nothing is written when a name is refused', async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'zapatos-test-'));
    try {
      useFakeDb({ table: 'a.b' });
      await assert.rejects(generate({ outDir, warningListener: false }));
      assert.equal(existsSync(path.join(outDir, 'zapatos')), false);
    } finally {
      rmSync(outDir, { recursive: true });
    }
  });
});
