/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

import type {
  JSONSelectableForTable,
  WhereableForTable,
  InsertableForTable,
  UpdatableForTable,
  ColumnForTable,
  UniqueIndexForTable,
  SQLForTable,
  Insertable,
  Updatable,
  Whereable,
  Table,
  Column,
} from 'zapatos/schema';

import {
  AllType,
  all,
  SQL,
  SQLFragment,
  sql,
  cols,
  vals,
  raw,
  param,
  Parameter,
  Default,
} from './core';

import { getConfig } from './config';

import {
  completeKeysWithDefaultValue,
  mapWithSeparator,
  NoInfer,
  quoteIdentifier,
} from './utils';


export type JSONOnlyColsForTable<T extends Table, C extends readonly any[] /* `ColumnForTable<T>[]` gives errors here for reasons I haven't got to the bottom of */> =
  Pick<JSONSelectableForTable<T>, C[number]>;

export interface SQLFragmentMap { [k: string]: SQLFragment<any> }
export interface SQLFragmentOrColumnMap<T extends Table> { [k: string]: SQLFragment<any> | ColumnForTable<T> }
export type RunResultForSQLFragment<T extends SQLFragment<any, any>> = T extends SQLFragment<infer RunResult, any> ?
  (undefined extends RunResult ? NonNullable<RunResult> | null : RunResult) :
  never;

export type LateralResult<L extends SQLFragmentMap> = { [K in keyof L]: RunResultForSQLFragment<L[K]> };
export type ExtrasResult<T extends Table, E extends SQLFragmentOrColumnMap<T>> = { [K in keyof E]:
  E[K] extends SQLFragment<any> ? RunResultForSQLFragment<E[K]> : E[K] extends keyof JSONSelectableForTable<T> ? JSONSelectableForTable<T>[E[K]] : never;
};

export type ExtrasOption<T extends Table> = SQLFragmentOrColumnMap<T> | undefined;
export type ColumnsOption<T extends Table> = readonly ColumnForTable<T>[] | undefined;

type LimitedLateralOption = SQLFragmentMap | undefined;
type FullLateralOption = LimitedLateralOption | SQLFragment<any>;
export type LateralOption<
  C extends ColumnsOption<Table>,
  E extends ExtrasOption<Table>,
> =
  undefined extends C ? undefined extends E ? FullLateralOption : LimitedLateralOption : LimitedLateralOption;

export interface ReturningOptionsForTable<T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>> {
  returning?: C;
  extras?: E;
};

type ReturningTypeForTable<T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>> =
  (undefined extends C ? JSONSelectableForTable<T> :
    C extends readonly ColumnForTable<T>[] ? JSONOnlyColsForTable<T, C> :
    never) &
  (undefined extends E ? {} :
    E extends SQLFragmentOrColumnMap<T> ? ExtrasResult<T, E> :
    never);


// Postgres functions take at most 100 arguments, so a longer object must be built in parts
const maxPairsPerJSONObject = 50;

function SQLForJSONObject(keys: readonly string[], valueForKey: (key: string) => SQL) {
  const objects: SQLFragment[] = [];
  let i = 0;
  do {  // `do`, because no keys must still give us an (empty) object
    const someKeys = keys.slice(i, i += maxPairsPerJSONObject);
    objects.push(sql`jsonb_build_object(${mapWithSeparator(someKeys, sql`, `, k => sql`${param(k)}::text, ${valueForKey(k)}`)})`);
  } while (i < keys.length);
  return mapWithSeparator(objects, sql` || `, o => o);
}

function SQLForColumnsOfTable(columns: readonly Column[] | undefined, table: Table) {
  return columns === undefined ? sql`to_jsonb(${table}.*)` : SQLForJSONObject(columns, c => c);
}

function SQLForExtras<T extends Table>(extras: ExtrasOption<T>) {
  return extras === undefined ? [] : sql` || ${SQLForJSONObject(Object.keys(extras), k => extras[k])}`;
}


/* === insert === */

interface InsertSignatures {
  <T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>>(
    table: T,
    values: InsertableForTable<T>,
    options?: ReturningOptionsForTable<T, C, E>
  ): SQLFragment<ReturningTypeForTable<T, C, E>>;

  <T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>>(
    table: T,
    values: InsertableForTable<T>[],
    options?: ReturningOptionsForTable<T, C, E>
  ): SQLFragment<ReturningTypeForTable<T, C, E>[]>;
}

/**
 * Generate an `INSERT` query `SQLFragment`.
 * @param table The table into which to insert
 * @param values The `Insertable` values (or array thereof) to be inserted
 */
export const insert: InsertSignatures = function (
  table: Table,
  values: Insertable | Insertable[],
  options?: ReturningOptionsForTable<Table, ColumnsOption<Table>, ExtrasOption<Table>>
): SQLFragment<any> {

  let query;
  if (Array.isArray(values) && values.length === 0) {
    query = sql`INSERT INTO ${table} SELECT null WHERE false`;
    query.noop = true;
    query.noopResult = [];

  } else {
    const
      completedValues = Array.isArray(values) ? completeKeysWithDefaultValue(values, Default) : values,
      firstRow = Array.isArray(completedValues) ? completedValues[0] : completedValues,
      colsSQL = cols(firstRow),
      valuesSQL = Array.isArray(completedValues) ?
        mapWithSeparator(completedValues as Insertable[], sql`, `, v => sql`(${vals(v)})`) :
        sql`(${vals(completedValues)})`,
      insertSQL = Object.keys(firstRow).length > 0 ?
        sql`(${colsSQL}) VALUES ${valuesSQL}` :
        // no values in any row, so all columns get their defaults (note: DEFAULT VALUES can only insert a single row)
        sql`SELECT FROM generate_series(1, ${raw(String(Array.isArray(values) ? values.length : 1))})`,
      returningSQL = SQLForColumnsOfTable(options?.returning, table),
      extrasSQL = SQLForExtras(options?.extras);

    query = sql`INSERT INTO ${table} ${insertSQL} RETURNING ${returningSQL}${extrasSQL} AS zapatos_result`;
  }

  query.runResultTransform = Array.isArray(values) ?
    (qr) => qr.rows.map(r => r.zapatos_result) :
    (qr) => qr.rows[0].zapatos_result;

  return query;
};


/* === upsert === */

/**
 * Wraps the name of a primary key or unique constraint of the target table for
 * use as the arbiter constraint of an `upsert` shortcut query.
 */
export class Constraint<T extends Table> { constructor(public value: UniqueIndexForTable<T>) { } }
/**
 * Returns a `Constraint` instance, wrapping the name of a primary key or unique
 * constraint of the target table for use as the arbiter constraint of an
 * `upsert` shortcut query. A plain unique index (made with `CREATE UNIQUE
 * INDEX`) can't be used here: instead, pass its column(s) to `upsert`.
 */
export function constraint<T extends Table>(x: UniqueIndexForTable<T>) { return new Constraint<T>(x); }

export interface UpsertAction { $action: 'INSERT' | 'UPDATE' }

type UpsertReportAction = 'suppress';
type UpsertReturnableForTable<
  T extends Table,
  C extends ColumnsOption<T>,
  E extends ExtrasOption<T>,
  RA extends UpsertReportAction | undefined
> =
  ReturningTypeForTable<T, C, E> & (undefined extends RA ? UpsertAction : {});

type UpsertConflictTargetForTable<T extends Table> = Constraint<T> | ColumnForTable<T> | ColumnForTable<T>[];
type UpdateColumns<T extends Table> = ColumnForTable<T> | ColumnForTable<T>[];

interface UpsertOptions<
  T extends Table,
  C extends ColumnsOption<T>,
  E extends ExtrasOption<T>,
  UC extends UpdateColumns<T> | undefined,
  RA extends UpsertReportAction | undefined,
> extends ReturningOptionsForTable<T, C, E> {
  updateValues?: UpdatableForTable<T>;
  updateColumns?: UC;
  noNullUpdateColumns?: ColumnForTable<T> | ColumnForTable<T>[] | typeof all;
  reportAction?: RA;
}

interface UpsertSignatures {
  <T extends Table,
    C extends ColumnsOption<T>,
    E extends ExtrasOption<T>,
    UC extends UpdateColumns<T> | undefined,
    RA extends UpsertReportAction | undefined
  >(
    table: T,
    values: InsertableForTable<T>,
    conflictTarget: UpsertConflictTargetForTable<T>,
    options?: UpsertOptions<T, C, E, UC, RA>
  ): SQLFragment<UpsertReturnableForTable<T, C, E, RA> | (UC extends never[] ? undefined : never)>;

  <T extends Table,
    C extends ColumnsOption<T>,
    E extends ExtrasOption<T>,
    UC extends UpdateColumns<T> | undefined,
    RA extends UpsertReportAction | undefined
  >(
    table: T,
    values: InsertableForTable<T>[],
    conflictTarget: UpsertConflictTargetForTable<T>,
    options?: UpsertOptions<T, C, E, UC, RA>
  ): SQLFragment<UpsertReturnableForTable<T, C, E, RA>[]>;
}

export const doNothing = [];

/**
 * Generate an 'upsert' (`INSERT ... ON CONFLICT ...`) query `SQLFragment`.
 * @param table The table to update or insert into
 * @param values An `Insertable` of values (or an array thereof) to be inserted 
 * or updated
 * @param conflictTarget A `UNIQUE`-indexed column (or array thereof) or a 
 * `UNIQUE` index (wrapped in `db.constraint(...)`) that determines whether we
 * get an `UPDATE` (when there's a matching existing value) or an `INSERT`
 * (when there isn't)
 * @param options Optionally, an object with any of the keys `updateColumns`,
 * `noNullUpdateColumns` and `updateValues` (see documentation).
 */
export const upsert: UpsertSignatures = function (
  table: Table,
  values: Insertable | Insertable[],
  conflictTarget: Column | Column[] | Constraint<Table>,
  options?: UpsertOptions<Table, ColumnsOption<Table>, ExtrasOption<Table>, UpdateColumns<Table>, UpsertReportAction>
): SQLFragment<any> {

  if (Array.isArray(values) && values.length === 0) return insert(table, values);  // punt a no-op to plain insert
  if (typeof conflictTarget === 'string') conflictTarget = [conflictTarget];  // now either Column[] or Constraint
  if (Array.isArray(conflictTarget) && conflictTarget.length === 0) throw new Error(`Can't upsert into '${table}' with an empty conflict target`);
  if ((Array.isArray(values) ? values : [values]).every(v => Object.keys(v).length === 0)) throw new Error(`Can't upsert into '${table}' with no values`);

  let noNullUpdateColumns = options?.noNullUpdateColumns ?? [];
  if (noNullUpdateColumns !== all && !Array.isArray(noNullUpdateColumns)) noNullUpdateColumns = [noNullUpdateColumns];

  let specifiedUpdateColumns = options?.updateColumns;
  if (specifiedUpdateColumns && !Array.isArray(specifiedUpdateColumns)) specifiedUpdateColumns = [specifiedUpdateColumns];

  const
    completedValues = Array.isArray(values) ? completeKeysWithDefaultValue(values, Default) : [values],
    firstRow = completedValues[0],
    insertColsSQL = cols(firstRow),
    insertValuesSQL = mapWithSeparator(completedValues, sql`, `, v => sql`(${vals(v)})`),
    colNames = Object.keys(firstRow) as Column[],
    updateValues = options?.updateValues ?? {},
    updateColumns = [...new Set(  // deduplicate the keys here
      [...specifiedUpdateColumns as string[] ?? colNames, ...Object.keys(updateValues)]
    )],
    conflictTargetSQL = Array.isArray(conflictTarget) ?
      sql`(${mapWithSeparator(conflictTarget, sql`, `, c => c)})` :
      sql<string>`ON CONSTRAINT ${conflictTarget.value}`,
    updateColsSQL = mapWithSeparator(updateColumns, sql`, `, c => c),
    updateValuesSQL = mapWithSeparator(updateColumns, sql`, `, c => {
      const updateValue = updateValues[c];
      if (updateValue !== undefined) {
        // plain values must become query parameters: if interpolated directly, strings would compile to raw identifiers
        return updateValue instanceof SQLFragment || updateValue instanceof Parameter || updateValue === Default ?
          updateValue : param(updateValue);
      }
      return (noNullUpdateColumns === all || noNullUpdateColumns.includes(c)) ? sql`CASE WHEN EXCLUDED.${c} IS NULL THEN ${table}.${c} ELSE EXCLUDED.${c} END` :
        sql`EXCLUDED.${c}`;
    }),
    returningSQL = SQLForColumnsOfTable(options?.returning, table),
    extrasSQL = SQLForExtras(options?.extras),
    suppressReport = options?.reportAction === 'suppress';

  // the added-on $action = 'INSERT' | 'UPDATE' key takes after SQL Server's approach to MERGE
  // * from Postgres 18, there's an `old` row, which is null if we inserted; we don't use `old IS NULL`, because that's
  //   also true of a row in which every column is null
  // * before that, xmax is 0 if we inserted, but partitioned tables and views don't have it
  //   (see: https://stackoverflow.com/questions/39058213/postgresql-upsert-differentiate-inserted-and-updated-rows-using-system-columns-x)

  const
    useOld = !suppressReport && (getConfig().postgresVersion ?? 0) >= 18,
    renameOld = useOld && /(^|[.])old$/.test(table),  // in a table called `old`, `old` means the table
    isInsertSQL = !useOld ? sql`xmax = 0` : renameOld ? sql`zapatos_old.* IS NOT DISTINCT FROM NULL` : sql`old.* IS NOT DISTINCT FROM NULL`,
    insertPart = sql`INSERT INTO ${table} (${insertColsSQL}) VALUES ${insertValuesSQL}`,
    conflictPart = sql`ON CONFLICT ${conflictTargetSQL} DO`,
    conflictActionPart = updateColsSQL.length > 0 ? sql`UPDATE SET (${updateColsSQL}) = ROW(${updateValuesSQL})` : sql`NOTHING`,
    reportPart = sql` || jsonb_build_object('$action', CASE WHEN ${isInsertSQL} THEN 'INSERT' ELSE 'UPDATE' END)`,
    returningPart = sql`RETURNING ${renameOld ? sql`WITH (OLD AS zapatos_old) ` : []}${returningSQL}${extrasSQL}${suppressReport ? [] : reportPart} AS zapatos_result`,
    query = sql`${insertPart} ${conflictPart} ${conflictActionPart} ${returningPart}`;

  query.runResultTransform = Array.isArray(values) ?
    (qr) => qr.rows.map(r => r.zapatos_result) :
    (qr) => qr.rows[0]?.zapatos_result;

  return query;
};


/* === update === */

interface UpdateSignatures {
  <T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>>(
    table: T,
    values: UpdatableForTable<T>,
    where: WhereableForTable<T> | SQLFragment<any>,
    options?: ReturningOptionsForTable<T, C, E>
  ): SQLFragment<ReturningTypeForTable<T, C, E>[]>;
}

/**
 * Generate an `UPDATE` query `SQLFragment`.
 * @param table The table to update
 * @param values An `Updatable` of the new values with which to update the table
 * @param where A `Whereable` (or `SQLFragment`) defining which rows to update
 */
export const update: UpdateSignatures = function (
  table: Table,
  values: Updatable,
  where: Whereable | SQLFragment<any>,
  options?: ReturningOptionsForTable<Table, ColumnsOption<Table>, ExtrasOption<Table>>
): SQLFragment {

  if (Object.keys(values).length === 0) throw new Error(`Can't update '${table}' with no values`);

  // note: the ROW() constructor below is required in Postgres 10+ if we're updating a single column
  // more info: https://www.postgresql-archive.org/Possible-regression-in-UPDATE-SET-lt-column-list-gt-lt-row-expression-gt-with-just-one-single-column0-td5989074.html

  const
    returningSQL = SQLForColumnsOfTable(options?.returning, table),
    extrasSQL = SQLForExtras(options?.extras),
    query = sql`UPDATE ${table} SET (${cols(values)}) = ROW(${vals(values)}) WHERE ${where} RETURNING ${returningSQL}${extrasSQL} AS zapatos_result`;

  query.runResultTransform = (qr) => qr.rows.map(r => r.zapatos_result);
  return query;
};


/* === delete === */

export interface DeleteSignatures {
  <T extends Table, C extends ColumnsOption<T>, E extends ExtrasOption<T>>(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any>,
    options?: ReturningOptionsForTable<T, C, E>
  ): SQLFragment<ReturningTypeForTable<T, C, E>[]>;
}

/**
 * Generate an `DELETE` query `SQLFragment` (plain 'delete' is a reserved word)
 * @param table The table to delete from
 * @param where A `Whereable` (or `SQLFragment`) defining which rows to delete
 */
export const deletes: DeleteSignatures = function (
  table: Table,
  where: Whereable | SQLFragment<any>,
  options?: ReturningOptionsForTable<Table, ColumnsOption<Table>, ExtrasOption<Table>>
): SQLFragment {

  const
    returningSQL = SQLForColumnsOfTable(options?.returning, table),
    extrasSQL = SQLForExtras(options?.extras),
    query = sql`DELETE FROM ${table} WHERE ${where} RETURNING ${returningSQL}${extrasSQL} AS zapatos_result`;

  query.runResultTransform = (qr) => qr.rows.map(r => r.zapatos_result);
  return query;
};


/* === truncate === */

type TruncateIdentityOpts = 'CONTINUE IDENTITY' | 'RESTART IDENTITY';
type TruncateForeignKeyOpts = 'RESTRICT' | 'CASCADE';

interface TruncateSignatures {
  (table: Table | Table[]): SQLFragment<undefined>;
  (table: Table | Table[], optId: TruncateIdentityOpts): SQLFragment<undefined>;
  (table: Table | Table[], optFK: TruncateForeignKeyOpts): SQLFragment<undefined>;
  (table: Table | Table[], optId: TruncateIdentityOpts, optFK: TruncateForeignKeyOpts): SQLFragment<undefined>;
}

/**
 * Generate a `TRUNCATE` query `SQLFragment`.
 * @param table The table (or array thereof) to truncate
 * @param opts Options: 'CONTINUE IDENTITY'/'RESTART IDENTITY' and/or 
 * 'RESTRICT'/'CASCADE'
 */
export const truncate: TruncateSignatures = function (
  table: Table | Table[],
  ...opts: string[]
): SQLFragment<undefined> {

  if (!Array.isArray(table)) table = [table];
  for (const opt of opts) {
    if (!['CONTINUE IDENTITY', 'RESTART IDENTITY', 'RESTRICT', 'CASCADE'].includes(opt)) throw new Error(`Invalid TRUNCATE option: '${opt}'`);
  }
  if (table.length === 0) {
    const noopQuery = sql<SQL, undefined>`SELECT null WHERE false`;
    noopQuery.noop = true;
    return noopQuery;
  }

  const
    tables = mapWithSeparator(table, sql`, `, t => t),
    query = sql<SQL, undefined>`TRUNCATE ${tables}${raw((opts.length ? ' ' : '') + opts.join(' '))}`;

  return query;
};


/* === select === */

interface OrderSpecForTable<T extends Table> {
  by: SQLForTable<T>;
  direction: 'ASC' | 'DESC';
  nulls?: 'FIRST' | 'LAST';
}

interface OutputColumn { column: Column; name: string }

/**
 * A `SQLFragment` that knows how to sort its enclosing query when nested with `lateral`.
 * Produced by `select`, `selectOne`, `count`, etc.
 */
export class SelectFragment<RunResult, T extends Table, M extends SelectResultMode> extends SQLFragment<RunResult> {
  // this exists only in the type, and isn't optional because then any `SQLFragment` would match
  protected declare readonly source: { table: T; mode: M };

  /** Is the output a single aggregate value? */
  isAggregate = false;

  /** For `min` and `max`, an equivalent query to use when nested, whose output isn't yet converted to JSON */
  nestedQuery: SQLFragment<any> | undefined = undefined;

  /** For single-row queries, regenerates the query with additional output columns */
  withOutputs: ((outputs: OutputColumn[]) => SQLFragment<any>) | undefined = undefined;

  copy(override?: Parameters<SQLFragment['copy']>[0]): SelectFragment<RunResult, T, M> {
    const copy = super.copy(override) as SelectFragment<RunResult, T, M>;
    if (!override?.literals && !override?.expressions) {  // if the SQL is replaced, these no longer apply
      copy.isAggregate = this.isAggregate;
      copy.nestedQuery = this.nestedQuery;
      copy.withOutputs = this.withOutputs;
    }
    return copy;
  }
}

interface LateralOrderSpec<K> {
  lateral: K;
  direction: 'ASC' | 'DESC';
  nulls?: 'FIRST' | 'LAST';
}

type LateralOrderSpecForFragment<K, F> =
  F extends SelectFragment<any, infer T, infer M> ?
  M extends SelectResultMode.One | SelectResultMode.ExactlyOne ? LateralOrderSpec<K> & { by: ColumnForTable<T> } :
  M extends SelectResultMode.Numeric | SelectResultMode.Value ? LateralOrderSpec<K> & { by?: never } :
  never : never;

export type OrderSpecForLateral<L> =
  L extends SQLFragmentMap ? { [K in keyof L]: LateralOrderSpecForFragment<K, L[K]> }[keyof L] : never;

type OrderSpec<T extends Table, L> = (OrderSpecForTable<T> & { lateral?: never }) | OrderSpecForLateral<L>;

type Unprefixed<S extends string> = S extends `${infer _}.${infer Rest}` ? Rest : S;

export interface SelectLockingOptions<A extends string> {
  for: 'UPDATE' | 'NO KEY UPDATE' | 'SHARE' | 'KEY SHARE';
  of?: Unprefixed<Table> | A | (Unprefixed<Table> | A)[];
  wait?: 'NOWAIT' | 'SKIP LOCKED';
}

export interface SelectOptionsForTable<
  T extends Table,
  C extends ColumnsOption<T>,
  L extends LateralOption<C, E>,
  E extends ExtrasOption<T>,
  A extends string,
> {
  distinct?: boolean | ColumnForTable<T> | ColumnForTable<T>[] | SQLFragment<any>;
  order?: OrderSpec<T, NoInfer<L>> | OrderSpec<T, NoInfer<L>>[];
  limit?: number;
  offset?: number;
  withTies?: boolean;
  columns?: C;
  extras?: E;
  groupBy?: ColumnForTable<T> | ColumnForTable<T>[] | SQLFragment<any>;
  having?: WhereableForTable<T> | SQLFragment<any>;
  lateral?: L;
  alias?: A;
  lock?: SelectLockingOptions<NoInfer<A>> | SelectLockingOptions<NoInfer<A>>[];
};

type SelectReturnTypeForTable<
  T extends Table,
  C extends ColumnsOption<T>,
  L extends LateralOption<C, E>,
  E extends ExtrasOption<T>,
> =
  (undefined extends L ? ReturningTypeForTable<T, C, E> :
    L extends SQLFragmentMap ? ReturningTypeForTable<T, C, E> & LateralResult<L> :
    L extends SQLFragment<any> ? RunResultForSQLFragment<L> :
    never);

export enum SelectResultMode { Many, One, ExactlyOne, Numeric, Value }

export type FullSelectReturnTypeForTable<
  T extends Table,
  C extends ColumnsOption<T>,
  L extends LateralOption<C, E>,
  E extends ExtrasOption<T>,
  M extends SelectResultMode,
> =
  {
    [SelectResultMode.Many]: SelectReturnTypeForTable<T, C, L, E>[];
    [SelectResultMode.ExactlyOne]: SelectReturnTypeForTable<T, C, L, E>;
    [SelectResultMode.One]: SelectReturnTypeForTable<T, C, L, E> | undefined;
    [SelectResultMode.Numeric]: number | null;
    [SelectResultMode.Value]: C extends readonly (infer K)[] ? JSONSelectableForTable<T>[K & keyof JSONSelectableForTable<T>] | null : never;
  }[M];

export interface SelectSignatures {
  <T extends Table,
    C extends ColumnsOption<T>,
    L extends LateralOption<C, E>,
    E extends ExtrasOption<T>,
    A extends string = never,
    M extends SelectResultMode = SelectResultMode.Many
  >(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options?: SelectOptionsForTable<T, C, L, E, A>,
    mode?: M,
    aggregate?: string | SQLFragment<any>,
  ): SelectFragment<FullSelectReturnTypeForTable<T, C, L, E, M>, T, M>;
}

interface AnyOrderSpec extends Omit<OrderSpecForTable<Table>, 'by'> {
  by?: SQLForTable<Table>;
  lateral?: string;
}

/**
 * Returns the SQL by which to sort by a lateral query. In the case of a single row, that's an extra
 * output, which is added to `outputs`: sorting by the row's JSON would mean different treatment of
 * NULLs, timestamps and so on, and wouldn't work for columns that aren't selected.
 */
function SQLForLateralOrder(
  key: string,
  by: unknown,
  index: number,
  lateral: LateralOption<undefined, undefined>,
  outputs: { [k: string]: OutputColumn[] },  // updated as a side-effect
) {
  const
    isMap = lateral !== undefined && !(lateral instanceof SQLFragment),
    query = isMap && Object.prototype.hasOwnProperty.call(lateral, key) ? lateral[key] : undefined,
    lateralName = raw(quoteIdentifier(`lateral_${key}`));

  if (query === undefined) throw new Error(`Can't order by lateral query '${key}': there is no such query`);

  if (query instanceof SelectFragment && query.isAggregate) {
    if (by !== undefined) throw new Error(`Can't order by a column of lateral query '${key}': it returns a single value, so omit 'by'`);
    return sql`${lateralName}.zapatos_result`;
  }

  if (!(query instanceof SelectFragment) || !query.withOutputs) throw new Error(`Can't order by lateral query '${key}': it must be a selectOne, selectExactlyOne, count, sum, avg, min or max query`);
  if (typeof by !== 'string') throw new Error(`To order by lateral query '${key}', 'by' must be one of its table's columns`);

  const name = `zapatos_order_${index + 1}`;
  (outputs[key] ??= []).push({ column: by, name });
  return sql`${lateralName}.${raw(name)}`;
}

export class NotExactlyOneError extends Error {
  // see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error
  query: SQLFragment;
  constructor(query: SQLFragment, ...params: any[]) {
    super(...params);
    if (Error.captureStackTrace) Error.captureStackTrace(this, NotExactlyOneError);  // V8 only
    this.name = 'NotExactlyOneError';
    this.query = query;  // custom property
  }
}

/**
 * Generate a `SELECT` query `SQLFragment`. This can be nested with other 
 * `select`/`selectOne`/`count` queries using the `lateral` option.
 * @param table The table to select from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be selected,
 * or `all`
 * @param options Options object. Keys (all optional) are: 
 * * `columns` — an array of column names: only these columns will be returned
 * * `order` – an array of `OrderSpec` objects, such as 
 * `{ by: 'column', direction: 'ASC' }`. To sort by a `selectOne` or
 * `selectExactlyOne` query in `lateral`, add its key: `{ lateral: 'key',
 * by: 'column', direction: 'ASC' }`. For `count`, `sum`, etc., omit `by`
 * * `limit` and `offset` – numbers: apply this limit and offset to the query
 * * `lateral` — either an object mapping keys to nested `select`/`selectOne`/
 * `count` queries to be `LATERAL JOIN`ed, or a single `select`/`selectOne`/
 * `count` query whose result will be passed through directly as the result of
 * the containing query
 * * `alias` — table alias (string): required if using `lateral` to join a table
 * to itself
 * * `extras` — an object mapping key(s) to `SQLFragment`s, so that derived 
 * quantities can be included in the JSON result
 * @param mode (Used internally by `selectOne` and `count`)
 */
export const select: SelectSignatures = function (
  table: Table,
  where: Whereable | SQLFragment<any> | AllType = all,
  options: SelectOptionsForTable<Table, ColumnsOption<Table>, LateralOption<ColumnsOption<Table>, ExtrasOption<Table>>, ExtrasOption<Table>, any> = {},
  mode: SelectResultMode = SelectResultMode.Many,
  aggregate: string | SQLFragment<any> = 'count',  // a function name to apply to `columns`, or a whole expression
) {

  if (typeof aggregate === 'string' && !/^[a-z_][a-z0-9_]*$/i.test(aggregate)) throw new Error(`Invalid aggregate function name: '${aggregate}'`);

  const
    isEmpty = (x: unknown) => Array.isArray(x) && x.length === 0,  // empty arrays for some options have no effect
    isAggregate = mode === SelectResultMode.Numeric || mode === SelectResultMode.Value,
    limit1 = mode === SelectResultMode.One || mode === SelectResultMode.ExactlyOne,
    allOptions = limit1 ? { ...options, limit: 1 } : options,
    alias = allOptions.alias || table,
    { distinct, groupBy, having, lateral, columns, extras } = allOptions,
    lock = allOptions.lock === undefined || Array.isArray(allOptions.lock) ? allOptions.lock : [allOptions.lock],
    order = (allOptions.order === undefined || Array.isArray(allOptions.order) ? allOptions.order : [allOptions.order]) as AnyOrderSpec[] | undefined,
    lateralOutputs: { [k: string]: OutputColumn[] } = Object.create(null),  // extra outputs needed from lateral queries, for sorting
    tableAliasSQL = alias === table ? [] : sql<string>` AS ${alias}`,
    distinctSQL = !distinct || isEmpty(distinct) ? [] : sql` DISTINCT${distinct instanceof SQLFragment || typeof distinct === 'string' ? sql` ON (${distinct})` :
      Array.isArray(distinct) ? sql` ON (${cols(distinct)})` : []}`,
    colsSQL = lateral instanceof SQLFragment ? [] :
      isAggregate ?
        (aggregate instanceof SQLFragment ? aggregate :
          columns ? sql`${raw(aggregate)}(${cols(columns)})` : sql`${raw(aggregate)}(*)`) :
        SQLForColumnsOfTable(columns, alias as Table),
    colsExtraSQL = lateral instanceof SQLFragment || isAggregate ? [] : SQLForExtras(extras),
    colsLateralSQL = lateral === undefined || isAggregate ? [] :
      lateral instanceof SQLFragment ? sql`"lateral_passthru".zapatos_result` :
        sql` || ${SQLForJSONObject(Object.keys(lateral).sort(), k => sql`${raw(quoteIdentifier(`lateral_${k}`))}.zapatos_result`)}`,
    allColsSQL = sql`${colsSQL}${colsExtraSQL}${colsLateralSQL}`,
    whereSQL = where === all ? [] : sql` WHERE ${where}`,
    groupBySQL = !groupBy || isEmpty(groupBy) ? [] : sql` GROUP BY ${groupBy instanceof SQLFragment || typeof groupBy === 'string' ? groupBy : cols(groupBy)}`,
    havingSQL = !having ? [] : sql` HAVING ${having}`,
    orderSQL = order === undefined || isEmpty(order) ? [] :
      sql` ORDER BY ${mapWithSeparator(order, sql`, `, (o, i) => {
        if (!['ASC', 'DESC'].includes(o.direction)) throw new Error(`Direction must be ASC/DESC, not '${o.direction}'`);
        if (o.nulls && !['FIRST', 'LAST'].includes(o.nulls)) throw new Error(`Nulls must be FIRST/LAST/undefined, not '${o.nulls}'`);
        const by = o.lateral === undefined ? o.by! : SQLForLateralOrder(o.lateral, o.by, i, lateral, lateralOutputs);
        return sql`${by} ${raw(o.direction)}${o.nulls ? sql` NULLS ${raw(o.nulls)}` : []}`;
      })}`,
    limitSQL = allOptions.limit === undefined ? [] :
      allOptions.withTies ? sql` FETCH FIRST ${param(allOptions.limit)} ROWS WITH TIES` :
        sql` LIMIT ${param(allOptions.limit)}`,  // compatibility with pg pre-10.5; and fewer bytes!
    offsetSQL = allOptions.offset === undefined ? [] : sql` OFFSET ${param(allOptions.offset)}`,  // pg is lax about OFFSET following FETCH, and we exploit that
    lockSQL = lock === undefined ? [] : (lock as SelectLockingOptions<string>[]).map(lock => {  // `as` clause is required when TS not strict
      if (!['UPDATE', 'NO KEY UPDATE', 'SHARE', 'KEY SHARE'].includes(lock.for)) throw new Error(`Invalid lock strength: '${lock.for}'`);
      if (lock.wait && !['NOWAIT', 'SKIP LOCKED'].includes(lock.wait)) throw new Error(`Lock wait must be NOWAIT/SKIP LOCKED/undefined, not '${lock.wait}'`);
      if (isEmpty(lock.of)) return sql``;  // no tables means no lock (whereas FOR UPDATE with no OF locks them all)
      const
        ofTables = lock.of === undefined || Array.isArray(lock.of) ? lock.of : [lock.of],
        ofClause = ofTables === undefined ? [] : sql` OF ${mapWithSeparator(ofTables as Table[], sql`, `, t => t)}`;  // `as` clause is required when TS not strict
      return sql` FOR ${raw(lock.for)}${ofClause}${lock.wait ? sql` ${raw(lock.wait)}` : []}`;
    }),
    lateralSQL = lateral === undefined ? [] :
      lateral instanceof SQLFragment ? (() => {
        return sql` LEFT JOIN LATERAL (${lateral.copy({ parentTable: alias })}) AS "lateral_passthru" ON true`;
      })() :
        Object.keys(lateral).sort().map(k => {
          /// enables `parent('column')` in subquery's Whereables
          const
            query = lateral[k],
            outputs = lateralOutputs[k],
            unparentedSubQ = !(query instanceof SelectFragment) ? query :
              outputs ? query.withOutputs!(outputs) : query.nestedQuery ?? query,
            subQ = unparentedSubQ.copy({ parentTable: alias });
          return sql` LEFT JOIN LATERAL (${subQ}) AS ${raw(quoteIdentifier(`lateral_${k}`))} ON true`;
        });

  const
    rowsQueryWithOutputs = (outputs: SQL, resultSQL: SQL = allColsSQL) => sql<SQL, any>`SELECT${distinctSQL} ${resultSQL} AS zapatos_result${outputs} FROM ${table}${tableAliasSQL}${lateralSQL}${whereSQL}${groupBySQL}${havingSQL}${orderSQL}${limitSQL}${offsetSQL}${lockSQL}`,
    // min and max can be of any type, so we convert to JSON to get the same values as from other shortcuts
    rowsQuery = rowsQueryWithOutputs([], mode === SelectResultMode.Value ? sql`to_jsonb(${allColsSQL})` : allColsSQL),
    query = new SelectFragment<any, any, any>(['', ''], [mode !== SelectResultMode.Many ? rowsQuery :
      // we need the aggregate to sit in a sub-SELECT in order to keep ORDER and LIMIT working as usual
      sql<SQL, any>`SELECT coalesce(jsonb_agg(zapatos_result), '[]') AS zapatos_result FROM (${rowsQuery}) AS ${raw(quoteIdentifier(`sq_${alias}`))}`]);

  query.isAggregate = isAggregate;
  // when nested, the value is converted to JSON by the enclosing query, and until then it's more useful (e.g. for sorting) as it is
  if (mode === SelectResultMode.Value) query.nestedQuery = rowsQueryWithOutputs([]);
  if (limit1) query.withOutputs = outputs => rowsQueryWithOutputs(outputs.map(({ column, name }) => sql`, ${alias}.${column} AS ${raw(name)}`));

  query.runResultTransform =

    mode === SelectResultMode.Numeric ?
      // note: pg deliberately returns strings for int8 in case 64-bit numbers overflow
      // (see https://github.com/brianc/node-pg-types#use), but we assume our counts aren't that big
      // null is the result of any aggregate except count when there are no (non-null) values
      ({ rows: [{ zapatos_result }] }) => zapatos_result === null ? null : Number(zapatos_result) :

      mode === SelectResultMode.ExactlyOne ?
        (qr) => {
          const result = qr.rows[0]?.zapatos_result;
          if (result === undefined) throw new NotExactlyOneError(query, 'One result expected but none returned (hint: check `.query.compile()` on this Error)');
          return result;
        } :
        // SelectResultMode.One, SelectResultMode.Many or SelectResultMode.Value
        (qr) => qr.rows[0]?.zapatos_result;

  return query;
};


/* === selectOne === */

export interface SelectOneSignatures {
  <
    T extends Table,
    C extends ColumnsOption<T>,
    L extends LateralOption<C, E>,
    E extends ExtrasOption<T>,
    A extends string,
  >(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options?: SelectOptionsForTable<T, C, L, E, A>,
  ): SelectFragment<FullSelectReturnTypeForTable<T, C, L, E, SelectResultMode.One>, T, SelectResultMode.One>;
}

/**
 * Generate a `SELECT` query `SQLFragment` that returns only a single result (or 
 * undefined). A `LIMIT 1` clause is added automatically. This can be nested with 
 * other `select`/`selectOne`/`count` queries using the `lateral` option.
 * @param table The table to select from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be selected,
 * or `all`
 * @param options Options object. See documentation for `select` for details.
 */
export const selectOne: SelectOneSignatures = function (table, where, options = {}) {
  // you might argue that 'selectOne' offers little that you can't get with 
  // destructuring assignment and plain 'select' 
  // -- e.g.let[x] = async select(...).run(pool); -- but something worth having
  // is '| undefined' in the return signature, because the result of indexing 
  // never includes undefined (until 4.1 and --noUncheckedIndexedAccess)
  // (see https://github.com/Microsoft/TypeScript/issues/13778)

  return select(table, where, options, SelectResultMode.One);
};


/* === selectExactlyOne === */

export interface SelectExactlyOneSignatures {
  <
    T extends Table,
    C extends ColumnsOption<T>,
    L extends LateralOption<C, E>,
    E extends ExtrasOption<T>,
    A extends string,
  >(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options?: SelectOptionsForTable<T, C, L, E, A>,
  ): SelectFragment<FullSelectReturnTypeForTable<T, C, L, E, SelectResultMode.ExactlyOne>, T, SelectResultMode.ExactlyOne>;
}

/**
 * Generate a `SELECT` query `SQLFragment` that returns a single result or 
 * throws an error. A `LIMIT 1` clause is added automatically. This can be 
 * nested with other `select`/`selectOne`/`count` queries using the `lateral` 
 * option.
 * @param table The table to select from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be selected,
 * or `all`
 * @param options Options object. See documentation for `select` for details.
 */

export const selectExactlyOne: SelectExactlyOneSignatures = function (table, where, options = {}) {
  return select(table, where, options, SelectResultMode.ExactlyOne);
};


/* === count, sum, avg === */

/** The keys of the queries in `lateral` that return a single aggregate value, of a type that includes some of type `V` */
export type LateralAggregateKey<L, V = any> = L extends SQLFragmentMap ? {
  [K in keyof L]: L[K] extends SelectFragment<infer R, any, SelectResultMode.Numeric | SelectResultMode.Value> ?
  [Extract<R, V>] extends [never] ? never : K :
  never
}[keyof L] & string : never;

/** What to aggregate: a column of the table, or (for key `K`) the result of an aggregate query in `lateral` */
export type AggregateColumnOption<C extends string, K extends string = never> =
  {
    column: C | { lateral: K };
    columns?: undefined;
  } |
  {
    column?: undefined;
    /** @deprecated Use `column`, which takes the column name alone, not in an array */
    columns: readonly [C];
  };

interface AggregateCommonOptions<L extends SQLFragmentMap | undefined> {
  alias?: string;
  lateral?: L;
}

export type AggregateOptionsForTable<
  T extends Table,
  C extends ColumnForTable<T> = ColumnForTable<T>,
  L extends SQLFragmentMap | undefined = SQLFragmentMap | undefined,
  K extends string = never,
> = AggregateCommonOptions<L> & AggregateColumnOption<C, K>;

export type CountOptionsForTable<
  T extends Table,
  L extends SQLFragmentMap | undefined = SQLFragmentMap | undefined,
  K extends string = never,
> = AggregateCommonOptions<L> & (AggregateColumnOption<ColumnForTable<T>, K> | { column?: undefined; columns?: undefined });

/** The columns of a table that are numbers (which may be null) in the results of `select` */
export type NumberColumnForTable<T extends Table> = {
  [K in ColumnForTable<T>]: [Extract<JSONSelectableForTable<T>[K & keyof JSONSelectableForTable<T>], number>] extends [never] ? never : K
}[ColumnForTable<T>];

export interface CountSignatures {
  <T extends Table, L extends SQLFragmentMap | undefined = undefined, K extends LateralAggregateKey<L> = never>(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options?: CountOptionsForTable<T, L, K>,
  ): SelectFragment<number, T, SelectResultMode.Numeric>;
}

export interface NumericAggregateSignatures {
  <T extends Table, L extends SQLFragmentMap | undefined = undefined, K extends LateralAggregateKey<L, number> = never>(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options: AggregateOptionsForTable<T, NumberColumnForTable<T>, L, K>,
  ): SelectFragment<number | null, T, SelectResultMode.Numeric>;
}

export interface ValueAggregateSignatures {
  <
    T extends Table,
    C extends ColumnForTable<T> = ColumnForTable<T>,
    L extends SQLFragmentMap | undefined = undefined,
    K extends LateralAggregateKey<L> = never,
  >(
    table: T,
    where: WhereableForTable<T> | SQLFragment<any> | AllType,
    options: AggregateOptionsForTable<T, C, L, K>,
  ): SelectFragment<
    // note: we must check K, not C, because when `column` isn't a string C is inferred as every column
    ([K] extends [never] ? JSONSelectableForTable<T>[C & keyof JSONSelectableForTable<T>] :
      L extends SQLFragmentMap ? RunResultForSQLFragment<L[K]> : never) | null,
    T, SelectResultMode.Value>;
}

const aggregateOptionNames = ['column', 'columns', 'alias', 'lateral'];

/**
 * Generates a query for one of the aggregates below. The options are checked here as well as by the
 * types because, for example, a `limit` would be applied after aggregating, and thus have no effect.
 */
function selectAggregate(
  aggregate: string,
  table: Table,
  where: Whereable | SQLFragment<any> | AllType,
  options: CountOptionsForTable<Table, SQLFragmentMap | undefined, string> = {},
  mode: SelectResultMode = SelectResultMode.Numeric,
): SelectFragment<any, any, any> {

  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && !aggregateOptionNames.includes(name)) throw new Error(`The \`${name}\` option can't be used with \`${aggregate}\``);
  }

  // a single query's result would be passed through in place of our own output, leaving nothing to aggregate
  if (options.lateral instanceof SQLFragment) throw new Error(`The \`lateral\` option for \`${aggregate}\` must be an object of queries, not a single query`);

  const { column, columns: givenColumns, ...otherOptions } = options;
  if (column !== undefined && givenColumns !== undefined) throw new Error(`\`${aggregate}\` takes either \`column\` or \`columns\`, not both`);

  if (typeof column === 'object' && typeof column.lateral === 'string') {
    const
      { lateral: key } = column,
      { lateral } = options,
      query = lateral !== undefined && Object.prototype.hasOwnProperty.call(lateral, key) ? lateral[key] : undefined;

    if (query === undefined) throw new Error(`Can't aggregate lateral query '${key}': there is no such query`);
    if (!(query instanceof SelectFragment && query.isAggregate)) throw new Error(`Can't aggregate lateral query '${key}': it must be a count, sum, avg, min or max query`);
    return select(table, where, otherOptions, mode, sql`${raw(aggregate)}(${raw(quoteIdentifier(`lateral_${key}`))}.zapatos_result)`);
  }

  if (column !== undefined && typeof column !== 'string') throw new Error(`The \`column\` option for \`${aggregate}\` must be the name of one column, or \`{ lateral: … }\` with the key of a lateral query`);

  const columns = column === undefined ? givenColumns : [column] as const;
  if (columns === undefined) {
    if (aggregate !== 'count') throw new Error(`\`${aggregate}\` needs one column (hint: use the \`column\` option)`);
    return select(table, where, otherOptions, mode, aggregate);
  }
  if (columns.length !== 1) throw new Error(`If \`columns\` is given, \`${aggregate}\` needs exactly one column, but got ${columns.length} (hint: use \`column\` instead)`);
  return select(table, where, { ...otherOptions, columns }, mode, aggregate);
}

/**
 * Generate a `SELECT` query `SQLFragment` that returns a count. This can be
 * nested in other `select`/`selectOne` queries using their `lateral` option.
 * @param table The table to count from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be counted,
 * or `all`
 * @param options Options object. Keys (all optional) are: `column` — a column whose
 * non-null values are counted, or `{ lateral: key }` for the results of an
 * aggregate query in `lateral`; `alias`; and `lateral`
 */
export const count: CountSignatures = function (table, where, options?) {
  return selectAggregate('count', table, where, options);
};

/**
 * Generate a `SELECT` query `SQLFragment` that returns a sum, or `null` if
 * there are no (non-null) values to aggregate. This can be
 * nested in other `select`/`selectOne` queries using their `lateral` option.
 * @param table The table to aggregate from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be
 * aggregated, or `all`
 * @param options Options object. Keys are: `column` — the column to aggregate, or
 * `{ lateral: key }` to aggregate the results of an aggregate query in `lateral`;
 * and, optionally, `alias` and `lateral`
 */
export const sum: NumericAggregateSignatures = function (table, where, options) {
  return selectAggregate('sum', table, where, options);
};

/**
 * Generate a `SELECT` query `SQLFragment` that returns an arithmetic mean via
 * the `avg` aggregate function, or `null` if there are no (non-null) values to
 * aggregate. This can be nested in other `select`/
 * `selectOne` queries using their `lateral` option.
 * @param table The table to aggregate from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be
 * aggregated, or `all`
 * @param options Options object. Keys are: `column` — the column to aggregate, or
 * `{ lateral: key }` to aggregate the results of an aggregate query in `lateral`;
 * and, optionally, `alias` and `lateral`
 */
export const avg: NumericAggregateSignatures = function (table, where, options) {
  return selectAggregate('avg', table, where, options);
};

/**
 * Generate a `SELECT` query `SQLFragment` that returns a minimum via the `min`
 * aggregate function, or `null` if there are no (non-null) values to aggregate.
 * The value has the same type as the column does in the results of `select`.
 * This can be nested in other `select`/`selectOne` queries
 * using their `lateral` option.
 * @param table The table to aggregate from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be 
 * aggregated, or `all`
 * @param options Options object. Keys are: `column` — the column to aggregate, or
 * `{ lateral: key }` to aggregate the results of an aggregate query in `lateral`;
 * and, optionally, `alias` and `lateral`
 */
export const min: ValueAggregateSignatures = function (table, where, options) {
  return selectAggregate('min', table, where, options, SelectResultMode.Value);
};

/**
 * Generate a `SELECT` query `SQLFragment` that returns a maximum via the `max`
 * aggregate function, or `null` if there are no (non-null) values to aggregate.
 * The value has the same type as the column does in the results of `select`.
 * This can be nested in other `select`/`selectOne` queries
 * using their `lateral` option.
 * @param table The table to aggregate from
 * @param where A `Whereable` or `SQLFragment` defining the rows to be
 * aggregated, or `all`
 * @param options Options object. Keys are: `column` — the column to aggregate, or
 * `{ lateral: key }` to aggregate the results of an aggregate query in `lateral`;
 * and, optionally, `alias` and `lateral`
 */
export const max: ValueAggregateSignatures = function (table, where, options) {
  return selectAggregate('max', table, where, options, SelectResultMode.Value);
};
