/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

import type { CompleteConfig } from './config';

type TypeContext = 'JSONSelectable' | 'Selectable' | 'Insertable' | 'Updatable' | 'Whereable';

/** Returns the TS type for the enum with this exact schema and name, or `null` if there isn't one */
export type EnumTypeFn = (schema: string, name: string) => string | null;


let warnedAboutInt8AndNumeric = false;

const baseTsTypeForBasePgType = (pgType: string, context: TypeContext, config: CompleteConfig) => {
  const
    warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0),
    orNonFinite = config.nonFiniteNumbers ? ' | db.NonFiniteString' : '',  // JSON has no NaN or Infinity, so Postgres uses strings
    orInfiniteDate = config.infiniteDates ? ' | db.InfiniteDateString' : '',
    selectableDate = config.infiniteDates ? 'Date | number' : 'Date';  // `pg` converts infinite dates to the numbers Infinity and -Infinity

  function warnAboutLargeNumbers() {
    if (warnedAboutInt8AndNumeric || config.customJSONParsingForLargeNumbers) return;
    warn(`Note: this database has bigint/int8 and/or numeric/decimal columns, for which JSON.parse may lose precision. Please read the docs: https://jawj.github.io/zapatos/#custom-json-parsing-for-bigint-and-numeric`);
    warnedAboutInt8AndNumeric = true;
  }

  switch (pgType) {
    case 'money':
      return context === 'JSONSelectable' || context === 'Selectable' ? 'string' :
        'number | string';
    case 'int8':
      warnAboutLargeNumbers();
      return context === 'JSONSelectable' ? (config.customJSONParsingForLargeNumbers ? 'number | db.Int8String' : 'number') :
        context === 'Selectable' ? 'db.Int8String' : 'number | db.Int8String | bigint';
    case 'numeric':
      warnAboutLargeNumbers();
      return (context === 'JSONSelectable' ? (config.customJSONParsingForLargeNumbers ? 'number | db.NumericString' : 'number') :
        context === 'Selectable' ? 'db.NumericString' : 'number | db.NumericString') + orNonFinite;
    case 'bytea':
      return context === 'JSONSelectable' ? 'db.ByteArrayString' :
        context === 'Selectable' ? 'Buffer' :
          'db.ByteArrayString | Buffer';
    case 'date':
      return context === 'Selectable' ? selectableDate :
        'db.DateString' + orInfiniteDate + (context === 'JSONSelectable' ? '' : ' | Date');
    case 'timestamp':
      return context === 'Selectable' ? selectableDate :
        'db.TimestampString' + orInfiniteDate + (context === 'JSONSelectable' ? '' : ' | Date');
    case 'timestamptz':
      return context === 'Selectable' ? selectableDate :
        'db.TimestampTzString' + orInfiniteDate + (context === 'JSONSelectable' ? '' : ' | Date');
    case 'time':
      return 'db.TimeString';
    case 'timetz':
      return 'db.TimeTzString';
    case "int4range":
    case "int8range":
    case "numrange":
      return 'db.NumberRangeString';
    case "tsrange":    // bounds format depends on pg DateStyle, hence only string-typed
    case "tstzrange":  // ditto
    case "daterange":  // ditto
      return 'db.DateRangeString';
    case 'interval':  // string format depends on IntervalStyle, hence only string-typed
      return context === 'JSONSelectable' ? 'string' :
        context === 'Selectable' ? 'db.PostgresInterval' :
          'string | db.PostgresInterval';
    case 'bpchar':
    case 'char':
    case 'varchar':
    case 'text':
    case 'citext':
    case 'uuid':
    case 'inet':
    case 'name':
      return 'string';
    case 'int2':
    case 'int4':
      return 'number';
    case 'float4':
    case 'float8':  // in JSON, a large whole number looks just like an int8, so custom parsing makes it a string too
      return context === 'Selectable' ? 'number' :
        (config.customJSONParsingForLargeNumbers ? 'number | db.FloatString' : 'number') + orNonFinite;
    case 'oid':  // Postgres converts these to JSON as strings
      return context === 'JSONSelectable' ? 'string' :
        context === 'Selectable' ? 'number' :
          'number | string';
    case 'bool':
      return 'boolean';
    case 'json':
    case 'jsonb':
      return 'db.JSONValue';
    default:
      return null;
  }
};

// arrays that `pg` doesn't parse, and so returns as strings such as '{a,b}' (the same is true of any enum)
const unparsedArrays = new Set(['char', 'citext', 'name', 'int4range', 'int8range', 'tsrange', 'tstzrange', 'daterange']);

const tsTypeForArrayFromPg = (elementPgType: string, elementTsType: string, isEnum: boolean) =>
  isEnum || unparsedArrays.has(elementPgType) ? 'string' :
    elementPgType === 'numeric' ? 'number[]' :  // unlike a single `numeric`, which `pg` leaves as a string
      arrayOf(elementTsType);

const arrayOf = (tsType: string) => tsType.includes(' | ') ? `(${tsType})[]` : `${tsType}[]`;

export const tsTypeForPgType = (pgSchema: string, pgType: string, enumType: EnumTypeFn, context: TypeContext, config: CompleteConfig) => {
  // basic and enum types (enum names can begin with an underscore even if not an array)
  // note: enums come first, because they can have the same name as a built-in type
  const tsType = enumType(pgSchema, pgType) ?? baseTsTypeForBasePgType(pgType, context, config);
  if (tsType !== null) return tsType;

  // arrays of basic and enum types: pg prefixes these with underscore (_)
  // see https://www.postgresql.org/docs/current/sql-createtype.html#id-1.9.3.94.5.9
  if (pgType.charAt(0) === '_') {
    const
      elementPgType = pgType.slice(1),
      enumTsType = enumType(pgSchema, elementPgType),
      elementTsType = enumTsType ?? baseTsTypeForBasePgType(elementPgType, context, config);

    if (elementTsType !== null) {
      return context === 'Selectable' ?
        tsTypeForArrayFromPg(elementPgType, elementTsType, enumTsType !== null) :
        arrayOf(elementTsType);
    }
  }

  return 'any';
};
