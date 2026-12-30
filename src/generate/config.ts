/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

import * as fs from 'fs';
import * as path from 'path';
import type * as pg from 'pg';


export interface RequiredConfig {
  // nothing is required any more
}

export interface OptionalConfig {
  db: pg.ClientConfig;
  outDir: string;
  outExt: string;
  schemas: SchemaRules;
  debugListener: boolean | ((s: string) => void);
  progressListener: boolean | ((s: string) => void);
  warningListener: boolean | ((s: string) => void);
  customTypesTransform: 'PgMy_type' | 'my_type' | 'PgMyType' | ((s: string) => string);
  columnOptions: ColumnOptions;
  schemaJSDoc: boolean;
  unprefixedSchema: string | null;
  customJSONParsingForLargeNumbers: boolean;
  nonFiniteNumbers: boolean;
  infiniteDates: boolean;
}

interface SchemaRule {
  include: '*' | string[];
  exclude: '*' | string[];
}

interface SchemaRules {
  [schema: string]: Partial<SchemaRule>;
}

interface ColumnOptions {
  [k: string]: {  // table name or "*"
    [k: string]: {  // column name
      insert?: 'auto' | 'excluded' | 'optional';
      update?: 'auto' | 'excluded';
    };
  };
}

export type Config = RequiredConfig & Partial<OptionalConfig>;
export type CompleteConfig = RequiredConfig & Omit<OptionalConfig, 'schemas'> & { schemas: Record<string, SchemaRule> };

const defaultSchemaRule: SchemaRule = { include: '*', exclude: [] };

const defaultConfig: Config = {
  outDir: '.',
  outExt: '.d.ts',
  schemas: { public: defaultSchemaRule },
  debugListener: false,
  progressListener: false,
  warningListener: true,
  customTypesTransform: 'PgMy_type',
  columnOptions: {},
  schemaJSDoc: true,
  unprefixedSchema: 'public',
  customJSONParsingForLargeNumbers: false,
  nonFiniteNumbers: true,
  infiniteDates: false,
};

export const moduleRoot = () => {
  // __dirname could be either ./generate (ts) or ./dist/generate (js)
  const parentDir = path.join(__dirname, '..');
  return fs.existsSync(path.join(parentDir, 'package.json')) ?
    parentDir :
    path.join(parentDir, '..');
};

// the config usually comes from a JSON file, so TypeScript may not have checked it
const finaliseSchemaRules = (schemaRules: SchemaRules) =>
  Object.fromEntries(Object.entries(schemaRules).map(([schema, rule]) => {
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      throw new Error(
        `Zapatos config: the value for schema ${JSON.stringify(schema)} must be an object, such as ${JSON.stringify(defaultSchemaRule)}, but it's ${JSON.stringify(rule)}`
      );
    }

    const { include = defaultSchemaRule.include, exclude = defaultSchemaRule.exclude } = rule;
    for (const [key, value] of Object.entries({ include, exclude })) {
      if (value !== '*' && !(Array.isArray(value) && value.every(name => typeof name === 'string'))) {
        throw new Error(
          `Zapatos config: ${JSON.stringify(key)} for schema ${JSON.stringify(schema)} must be "*" or an array of table names, but it's ${JSON.stringify(value)}`
        );
      }
    }
    return [schema, { include, exclude }];
  }));

export const finaliseConfig = (config: Config) => {
  const finalConfig = { ...defaultConfig, ...config } as Required<Config>;
  return { ...finalConfig, schemas: finaliseSchemaRules(finalConfig.schemas) } as CompleteConfig;
};
