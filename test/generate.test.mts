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
  udtSchema?: string;  // the default is the table's schema for an enum, or otherwise pg_catalog
  domainName?: string;
  description?: string;
  tableDescription?: string;
  defaultValue?: string;
  constraint?: string;
  enums?: Record<string, string[]>;  // in every schema in the config
  enumsBySchema?: Record<string, Record<string, string[]>>;
}

const useFakeDb = (fake: FakeDb, config: Config = {}) => {
  const { table = 't', tables = [table], relationType = 'table', enums = {}, udtName = 'text' } = fake;
  const { enumsBySchema = Object.fromEntries(Object.keys(config.schemas ?? { public: {} }).map(schema => [schema, enums])) } = fake;
  const rowsForQuery = (text: string, values: string[] = []) => {
    if (text.includes('information_schema.tables')) return tables.map(name => ({ schema: values[0], name, type: relationType, insertable: true, description: fake.tableDescription ?? null }));
    if (text.includes('pg_enum')) return Object.entries(enumsBySchema).flatMap(([schema, enums]) =>
      Object.entries(enums).flatMap(([name, labels]) => labels.map(value => ({ schema, name, value }))));
    if (text.includes('pg_constraint')) return [{ name: fake.constraint ?? 't_pkey' }];
    if (text.includes('AS "column"')) return [{
      column: fake.column ?? 'a',
      isNullable: false,
      isGenerated: false,
      hasDefault: fake.defaultValue !== undefined,
      defaultValue: fake.defaultValue ?? null,
      udtName,
      udtSchema: fake.udtSchema ?? (udtName in enums || udtName.slice(1) in enums ? values[1] : 'pg_catalog'),
      domainName: fake.domainName ?? null,
      description: fake.description ?? null,
    }];
    throw new Error(`Unexpected query: ${text}`);
  };
  mock.method(pg.Pool.prototype, 'query', async (q: pg.QueryConfig) => ({ rows: rowsForQuery(q.text, q.values) }));
};

const tsFor = async (fake: FakeDb, config: Config = {}) => {
  useFakeDb(fake, config);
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

    test(`constraint name ${name}`, async () => {
      const file = assertOnlyTypes(await tsFor({ constraint: s }, config));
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

    test(`table comment ${name}`, async () => {
      assertOnlyTypes(await tsFor({ tableDescription: s }, config));
      assertOnlyTypes(await tsFor({ tableDescription: s, relationType: 'view' }, config));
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

describe('the include and exclude config options', () => {
  const tables = ['posts', 'user', 'users'];
  const tablesFor = async (config: Config) =>
    literalsIn(assertOnlyTypes(await tsFor({ tables }, config)), 'Table').flat().sort();

  const cases: [rules: NonNullable<Config['schemas']>[string], expected: string[]][] = [
    [{ include: '*', exclude: [] }, tables],
    [{ include: '*' }, tables],
    [{ exclude: [] }, tables],
    [{}, tables],
    [{ include: ['users'] }, ['users']],
    [{ include: [] }, []],
    [{ exclude: ['users'] }, ['posts', 'user']],
    [{ exclude: '*' }, []],
    [{ include: ['user', 'users'], exclude: ['users'] }, ['user']],
    [{ include: ['users'], exclude: '*' }, []],
  ];
  for (const [rules, expected] of cases) test(JSON.stringify(rules), async () => {
    assert.deepEqual(await tablesFor({ schemas: { public: rules } }), expected);
  });

  test('defaults apply to each schema separately, and leave the original alone', async () => {
    const config: Config = { schemas: { public: { include: ['users'] }, extra: { exclude: ['users'] }, other: {} } };
    const original = structuredClone(config);
    assert.deepEqual(await tablesFor(config), ['extra.posts', 'extra.user', 'other.posts', 'other.user', 'other.users', 'users']);
    assert.deepEqual(config, original);
  });

  const invalid: [rules: unknown, message: string][] = [
    [{ include: 'users' }, `"include" for schema "public" must be "*" or an array of table names, but it's "users"`],
    [{ include: '*', exclude: 'users' }, `"exclude" for schema "public" must be "*" or an array of table names, but it's "users"`],
    [{ exclude: true }, `"exclude" for schema "public" must be "*" or an array of table names, but it's true`],
    [{ exclude: null }, `"exclude" for schema "public" must be "*" or an array of table names, but it's null`],
    [{ include: ['users', 1] }, `"include" for schema "public" must be "*" or an array of table names, but it's ["users",1]`],
    ['*', `the value for schema "public" must be an object, such as {"include":"*","exclude":[]}, but it's "*"`],
    [['users'], `the value for schema "public" must be an object, such as {"include":"*","exclude":[]}, but it's ["users"]`],
    [null, `the value for schema "public" must be an object, such as {"include":"*","exclude":[]}, but it's null`],
  ];
  for (const [rules, message] of invalid) test(`${JSON.stringify(rules)} is refused`, () => {
    assert.throws(() => finaliseConfig({ schemas: { public: rules } } as Config), { message: `Zapatos config: ${message}` });
  });
});

describe('placeholders for custom types and domains', () => {
  const placeholderFor = async (fake: FakeDb, config: Config = {}) => {
    useFakeDb(fake, config);
    const { customTypeSourceFiles } = await tsForConfig(finaliseConfig({ warningListener: false, ...config }), () => { });
    const sources = Object.values(customTypeSourceFiles);
    assert.equal(sources.length, 1);
    return assertOnlyTypes(sources[0]);
  };

  // the imports, and the type, in a placeholder file
  const summarise = (file: ts.SourceFile) => {
    const { body } = file.statements[0] as ts.ModuleDeclaration;
    assert.ok(body && ts.isModuleBlock(body));
    return {
      imports: body.statements.filter(ts.isImportDeclaration).map(i => i.getText()),
      types: body.statements.filter(ts.isTypeAliasDeclaration).map(t => t.type.getText()),
    };
  };

  const
    dbImport = `import type * as db from 'zapatos/db';`,
    schemaImport = `import type * as s from 'zapatos/schema';`,
    enums = { mood: ['sad', 'ok'], 'my-enum': ['a'] };

  // these have the same type in every context
  const cases: [udtName: string, type: string, ...imports: string[]][] = [
    ['text', 'string'],
    ['int4', 'number'],
    ['_text', 'string[]'],
    ['hstore', 'any'],
    ['time', 'db.TimeString', dbImport],
    ['int4range', 'db.NumberRangeString', dbImport],
    ['jsonb', 'db.JSONValue', dbImport],
    ['_jsonb', 'db.JSONValue[]', dbImport],
    ['mood', 's.mood', schemaImport],
    ['my-enum', 's.my_enum', schemaImport],
  ];

  for (const [udtName, type, ...imports] of cases) test(`domain over ${udtName}`, async () => {
    assert.deepEqual(summarise(await placeholderFor({ domainName: 'd', udtName, enums })), { imports, types: [type] });
  });

  // and these don't
  const casesByContext: [udtName: string, Selectable: string, JSONSelectable: string, Input: string][] = [
    ['int8', 'db.Int8String', 'number', 'number | db.Int8String | bigint'],
    ['numeric', 'db.NumericString | db.NonFiniteString', 'number | db.NonFiniteString', 'number | db.NumericString | db.NonFiniteString'],
    ['float4', 'number', 'number | db.NonFiniteString', 'number | db.NonFiniteString'],
    ['float8', 'number', 'number | db.NonFiniteString', 'number | db.NonFiniteString'],
    ['money', 'string', 'string', 'number | string'],
    ['date', 'Date', 'db.DateString', 'db.DateString | Date'],
    ['timestamp', 'Date', 'db.TimestampString', 'db.TimestampString | Date'],
    ['timestamptz', 'Date', 'db.TimestampTzString', 'db.TimestampTzString | Date'],
    ['bytea', 'Buffer', 'db.ByteArrayString', 'db.ByteArrayString | Buffer'],
    ['_int8', 'db.Int8String[]', 'number[]', '(number | db.Int8String | bigint)[]'],
    ['_numeric', 'number[]', '(number | db.NonFiniteString)[]', '(number | db.NumericString | db.NonFiniteString)[]'],
    ['_float8', 'number[]', '(number | db.NonFiniteString)[]', '(number | db.NonFiniteString)[]'],
    ['interval', 'db.PostgresInterval', 'string', 'string | db.PostgresInterval'],
    ['_interval', 'db.PostgresInterval[]', 'string[]', '(string | db.PostgresInterval)[]'],
    ['oid', 'number', 'string', 'number | string'],
    ['_daterange', 'string', 'db.DateRangeString[]', 'db.DateRangeString[]'],
  ];

  for (const [udtName, ...types] of casesByContext) test(`domain over ${udtName}, by context`, async () => {
    const { imports, types: [type, ...others] } = summarise(await placeholderFor({ domainName: 'd', udtName }));
    assert.deepEqual(imports, [dbImport]);
    assert.deepEqual(others, []);
    assert.match(type, /^db\.TypeByContext<\{[^]*\}>$/);
    assert.deepEqual([...type.matchAll(/^ *(\w+): (.*);  \/\/ /gm)].map(([, key, value]) => [key, value]),
      [['Selectable', types[0]], ['JSONSelectable', types[1]], ['Input', types[2]]]);
  });

  // with this setting, shortcuts return large whole numbers as strings, whichever type they come from
  const casesForLargeNumbers: [udtName: string, Selectable: string, JSONSelectable: string, Input: string][] = [
    ['int8', 'db.Int8String', 'number | db.Int8String', 'number | db.Int8String | bigint'],
    ['numeric', 'db.NumericString | db.NonFiniteString', 'number | db.NumericString | db.NonFiniteString', 'number | db.NumericString | db.NonFiniteString'],
    ['float4', 'number', 'number | db.FloatString | db.NonFiniteString', 'number | db.FloatString | db.NonFiniteString'],
    ['float8', 'number', 'number | db.FloatString | db.NonFiniteString', 'number | db.FloatString | db.NonFiniteString'],
    ['_int8', 'db.Int8String[]', '(number | db.Int8String)[]', '(number | db.Int8String | bigint)[]'],
    ['_float8', 'number[]', '(number | db.FloatString | db.NonFiniteString)[]', '(number | db.FloatString | db.NonFiniteString)[]'],
  ];

  for (const [udtName, ...types] of casesForLargeNumbers) test(`domain over ${udtName}, with customJSONParsingForLargeNumbers`, async () => {
    const { imports, types: [type] } = summarise(await placeholderFor({ domainName: 'd', udtName }, { customJSONParsingForLargeNumbers: true }));
    assert.deepEqual(imports, [dbImport]);
    assert.deepEqual([...type.matchAll(/^ *(\w+): (.*);  \/\/ /gm)].map(([, key, value]) => [key, value]),
      [['Selectable', types[0]], ['JSONSelectable', types[1]], ['Input', types[2]]]);
  });

  test('customJSONParsingForLargeNumbers makes no difference to int4', async () => {
    const file = await placeholderFor({ domainName: 'd', udtName: 'int4' }, { customJSONParsingForLargeNumbers: true });
    assert.deepEqual(summarise(file), { imports: [], types: ['number'] });
  });

  // with this setting, we assume that there's no NaN, Infinity or -Infinity in the database
  const casesForFiniteNumbers: [udtName: string, largeNumbers: boolean, Selectable: string, JSONSelectable: string, Input: string][] = [
    ['numeric', false, 'db.NumericString', 'number', 'number | db.NumericString'],
    ['numeric', true, 'db.NumericString', 'number | db.NumericString', 'number | db.NumericString'],
    ['_numeric', false, 'number[]', 'number[]', '(number | db.NumericString)[]'],
    ['float4', true, 'number', 'number | db.FloatString', 'number | db.FloatString'],
    ['float8', true, 'number', 'number | db.FloatString', 'number | db.FloatString'],
    ['_float8', true, 'number[]', '(number | db.FloatString)[]', '(number | db.FloatString)[]'],
  ];

  for (const [udtName, customJSONParsingForLargeNumbers, ...types] of casesForFiniteNumbers) {
    test(`domain over ${udtName}, without nonFiniteNumbers, and with${customJSONParsingForLargeNumbers ? '' : 'out'} customJSONParsingForLargeNumbers`, async () => {
      const { types: [type] } = summarise(await placeholderFor({ domainName: 'd', udtName }, { nonFiniteNumbers: false, customJSONParsingForLargeNumbers }));
      assert.deepEqual([...type.matchAll(/^ *(\w+): (.*);  \/\/ /gm)].map(([, key, value]) => [key, value]),
        [['Selectable', types[0]], ['JSONSelectable', types[1]], ['Input', types[2]]]);
    });
  }

  for (const [udtName, type] of [['float4', 'number'], ['float8', 'number'], ['_float8', 'number[]']]) test(`domain over ${udtName}, without nonFiniteNumbers`, async () => {
    const file = await placeholderFor({ domainName: 'd', udtName }, { nonFiniteNumbers: false });
    assert.deepEqual(summarise(file), { imports: [], types: [type] });
  });

  // with this setting, we allow for infinity and -infinity, which pg converts to JavaScript numbers
  const casesForInfiniteDates: [udtName: string, Selectable: string, JSONSelectable: string, Input: string][] = [
    ['date', 'Date | number', 'db.DateString | db.InfiniteDateString', 'db.DateString | db.InfiniteDateString | Date'],
    ['timestamp', 'Date | number', 'db.TimestampString | db.InfiniteDateString', 'db.TimestampString | db.InfiniteDateString | Date'],
    ['timestamptz', 'Date | number', 'db.TimestampTzString | db.InfiniteDateString', 'db.TimestampTzString | db.InfiniteDateString | Date'],
    ['_date', '(Date | number)[]', '(db.DateString | db.InfiniteDateString)[]', '(db.DateString | db.InfiniteDateString | Date)[]'],
    ['_timestamptz', '(Date | number)[]', '(db.TimestampTzString | db.InfiniteDateString)[]', '(db.TimestampTzString | db.InfiniteDateString | Date)[]'],
    // these already allow for infinity
    ['interval', 'db.PostgresInterval', 'string', 'string | db.PostgresInterval'],
    ['_daterange', 'string', 'db.DateRangeString[]', 'db.DateRangeString[]'],
  ];

  for (const [udtName, ...types] of casesForInfiniteDates) test(`domain over ${udtName}, with infiniteDates`, async () => {
    const { imports, types: [type] } = summarise(await placeholderFor({ domainName: 'd', udtName }, { infiniteDates: true }));
    assert.deepEqual(imports, [dbImport]);
    assert.deepEqual([...type.matchAll(/^ *(\w+): (.*);  \/\/ /gm)].map(([, key, value]) => [key, value]),
      [['Selectable', types[0]], ['JSONSelectable', types[1]], ['Input', types[2]]]);
  });

  test('the schema gives the context wherever it uses a custom type', async () => {
    const source = await tsFor({ domainName: 'd', udtName: 'text' });
    const contexts = Object.fromEntries([...source.matchAll(/export interface (\w+) \{[^]*?\n +a\??: (.*);/g)]
      .map(([, name, type]) => [name, Array.from(new Set(type.match(/db\.InContext<.*?>|\bc\.\w+/g)))]));
    assert.deepEqual(contexts, {
      Selectable: [`db.InContext<c.PgD, 'Selectable'>`],
      JSONSelectable: [`db.InContext<c.PgD, 'JSONSelectable'>`],
      Whereable: [`db.InContext<c.PgD, 'Input'>`],
      Insertable: [`db.InContext<c.PgD, 'Input'>`],
      Updatable: [`db.InContext<c.PgD, 'Input'>`],
    });
  });

  const arrayOfMood = 'db.TypeByContext<{\n    Selectable: string;  // from manual queries\n    JSONSelectable: s.mood[];  // from shortcuts\n    Input: s.mood[];  // to INSERT, UPDATE or WHERE\n  }>';

  test('domain over an array of enums', async () => {
    assert.deepEqual(summarise(await placeholderFor({ domainName: 'd', udtName: '_mood', enums })), { imports: [dbImport, schemaImport], types: [arrayOfMood] });
  });

  test('domain over an enum in a prefixed schema', async () => {
    const schemas = { 'my-schema': { include: '*' as const, exclude: [] } };
    assert.deepEqual(summarise(await placeholderFor({ domainName: 'd', udtName: 'mood', enums }, { schemas })),
      { imports: [schemaImport], types: ['s.my_schema.mood'] });
    assert.deepEqual(summarise(await placeholderFor({ domainName: 'd', udtName: '_mood', enums }, { schemas, unprefixedSchema: 'my-schema' })),
      { imports: [dbImport, schemaImport], types: [arrayOfMood] });
  });
});

describe('enums are looked up by schema as well as name', () => {
  const all = { include: '*' as const, exclude: [] };
  const config: Config = { schemas: { public: all, shared: all, 'my-schema': all } };
  const enumsBySchema = {
    public: { status: ['draft'], date: ['today'], constructor: ['new'] },
    shared: { status: ['on'], mood: ['sad'], _odd: ['x'] },
    'my-schema': { 'my-enum': ['a'] },
    hidden: { secret: [`it's`, 'a s.b'], status: ['gone'], single: ['one'] },
    hidden2: { secret: ['z'] },
  };

  // the JSONSelectable type of table t's column in the given schema, and any custom types' declarations
  const typesFor = async (tableSchema: string, udtSchema: string, udtName: string, fake: FakeDb = {}) => {
    useFakeDb({ enumsBySchema, udtSchema, udtName, ...fake }, config);
    const { ts: source, customTypeSourceFiles } = await tsForConfig(finaliseConfig({ warningListener: false, ...config }), () => { });
    assertOnlyTypes(source);
    const types = [...source.matchAll(/interface JSONSelectable \{[^]*?\n +a: (.*);/g)].map(m => m[1]);
    assert.equal(types.length, 3);
    return {
      type: types[Object.keys(config.schemas!).indexOf(tableSchema)],
      importsSelf: source.includes(`\n  import type * as s from 'zapatos/schema';\n`),
      custom: Object.values(customTypeSourceFiles).map(file => {
        assertOnlyTypes(file);
        return file.slice(file.indexOf('{') + 1).trim().split('\n').slice(0, -1).map(line => line.trim());
      }),
    };
  };

  // pg doesn't parse arrays of enums, so they're strings in manual queries
  const byContext = (name: string, arrayType: string) => [
    '// replace with your custom types or interfaces as desired',
    `export type ${name} = db.TypeByContext<{`,
    'Selectable: string;  // from manual queries',
    `JSONSelectable: ${arrayType};  // from shortcuts`,
    `Input: ${arrayType};  // to INSERT, UPDATE or WHERE`,
    '}>;',
  ];

  const cases: [description: string, tableSchema: string, udtSchema: string, udtName: string, type: string][] = [
    ['same schema', 'shared', 'shared', 'mood', 'mood'],
    ['same schema, unprefixed', 'public', 'public', 'status', 'status'],
    ['prefixed, from unprefixed', 'public', 'shared', 'mood', 's.shared.mood'],
    ['prefixed, from prefixed', 'my-schema', 'shared', 'mood', 's.shared.mood'],
    ['prefixed, where the name also exists here', 'public', 'shared', 'status', 's.shared.status'],
    ['unprefixed, where the name also exists here', 'shared', 'public', 'status', 's.status'],
    ['array', 'public', 'shared', '_mood', 's.shared.mood[]'],
    ['adapted names', 'public', 'my-schema', 'my-enum', 's.my_schema.my_enum'],
    ['name with an underscore', 'public', 'shared', '_odd', 's.shared._odd'],
    ['array of name with an underscore', 'public', 'shared', '__odd', 's.shared._odd[]'],
    ['name of a built-in type', 'public', 'public', 'date', 'date'],
    ['array of name of a built-in type', 'public', 'public', '_date', 'date[]'],
    ['name of an object property', 'public', 'public', 'constructor', 'constructor'],
  ];
  for (const [description, tableSchema, udtSchema, udtName, type] of cases) test(description, async () => {
    assert.deepEqual(await typesFor(tableSchema, udtSchema, udtName), { type, importsSelf: true, custom: [] });
  });

  test('built-in types are unaffected by enums with the same name', async () => {
    assert.deepEqual(await typesFor('public', 'pg_catalog', 'date'), { type: 'db.DateString', importsSelf: false, custom: [] });
  });

  test('comments that mention s have no effect', async () => {
    assert.equal((await typesFor('public', 'pg_catalog', 'text', { description: 'see s.id (s.x)' })).importsSelf, false);
  });

  test('extension types are recognised in any schema', async () => {
    assert.deepEqual(await typesFor('public', 'extensions', 'citext'), { type: 'string', importsSelf: false, custom: [] });
  });

  test('materialized views', async () => {
    assert.equal((await typesFor('public', 'shared', 'status', { relationType: 'mview' })).type, 's.shared.status');
  });

  test('domains', async () => {
    assert.deepEqual(await typesFor('public', 'shared', '_status', { domainName: 'd' }), {
      type: `db.InContext<c.PgD, 'JSONSelectable'>`,
      importsSelf: false,
      custom: [[
        `import type * as db from 'zapatos/db';`,
        `import type * as s from 'zapatos/schema';`,
        ...byContext('PgD', 's.shared.status[]'),
      ]],
    });
  });

  describe("in a schema that isn't in the config", () => {
    const comment = '// replace with your custom type or interface as desired';

    test('the placeholder has its values', async () => {
      assert.deepEqual(await typesFor('public', 'hidden', 'secret'), {
        type: `db.InContext<c.PgSecret, 'JSONSelectable'>`,
        importsSelf: false,
        custom: [[`export type PgSecret = 'it\\'s' | 'a s.b';  ${comment}`]],
      });
      assert.deepEqual((await typesFor('public', 'hidden', '_secret')).custom, [[`import type * as db from 'zapatos/db';`, ...byContext('Pg_secret', `('it\\'s' | 'a s.b')[]`)]]);
      assert.deepEqual((await typesFor('public', 'hidden', '_single')).custom, [[`import type * as db from 'zapatos/db';`, ...byContext('Pg_single', `'one'[]`)]]);
    });

    test('an enum with the same name in the config is not used instead', async () => {
      assert.deepEqual((await typesFor('public', 'hidden', 'status')).custom, [[`export type PgStatus = 'gone';  ${comment}`]]);
    });
  });

  test('custom types with the same name but different definitions get a placeholder of any', async () => {
    useFakeDb({ enumsBySchema, udtName: 'secret' }, config);
    const original = pg.Pool.prototype.query as unknown as (q: pg.QueryConfig) => Promise<{ rows: any[] }>;
    mock.method(pg.Pool.prototype, 'query', async (q: pg.QueryConfig) => {
      const { rows } = await original(q);
      const udtSchemas: Record<string, string> = { public: 'hidden', shared: 'hidden2', 'my-schema': 'hidden' };
      return { rows: q.text.includes('AS "column"') ? rows.map(row => ({ ...row, udtSchema: udtSchemas[q.values![1]] })) : rows };
    });
    const { customTypeSourceFiles } = await tsForConfig(finaliseConfig({ warningListener: false, ...config }), () => { });
    assert.match(customTypeSourceFiles.PgSecret, /export type PgSecret = any;/);
  });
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
    ['db', 'db_'],  // these three are names we import
    ['c', 'c_'],
    ['s', 's_'],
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

    test(`enum ${title}`, async () => {
      const column = async (udtName: string) => {
        const source = await tsFor({ enums: { [name]: ['a'] }, udtName });
        const file = assertOnlyTypes(source);
        assert.ok(namesIn(file).includes(identifier));
        assert.deepEqual(namesIn(file, 'every'), [identifier]);
        return source.match(/interface JSONSelectable \{[^]*?\n +a: (.*);/)?.[1];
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

  test('an adapted import name can clash too', async () => {
    await assertRefused({ tables: ['db', 'db_'] }, {}, 'tables or views "db" and "db_" in schema "public" would both be db_');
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
