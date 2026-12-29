/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

import * as pg from 'pg';
import { identifierFor, stringLiteral } from './escape';


export type EnumData = { [k: string]: string[] };

export type EnumDataBySchema = { [schema: string]: EnumData };

/**
 * Fetches all enums in the database, since a table can use enums from any schema.
 */
export const enumDataBySchema = async (queryFn: (q: pg.QueryConfig) => Promise<pg.QueryResult<any>>) => {
  const
    { rows } = await queryFn({
      text: `
        SELECT
          n.nspname AS schema
        , t.typname AS name
        , e.enumlabel AS value
        FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_enum e ON t.oid = e.enumtypid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        ORDER BY n.nspname ASC, t.typname ASC, e.enumlabel ASC`,
    }),
    // with no prototype, names such as `constructor` need no special care
    result: EnumDataBySchema = Object.create(null);

  for (const { schema, name, value } of rows) {
    const enums = result[schema] ??= Object.create(null) as EnumData;
    (enums[name] ??= []).push(value);
  }
  return result;
};

export const enumValuesUnion = (values: string[]) => values.map(stringLiteral).join(' | ');

export const enumTypesForEnumData = (enums: EnumData) => {
  const types = Object.keys(enums)
    .map(name => `
export type ${identifierFor(name)} = ${enumValuesUnion(enums[name])};
export namespace every {
  export type ${identifierFor(name)} = [${enums[name].map(stringLiteral).join(', ')}];
}`)
    .join('');

  return types;
};
