/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

import {
  SQLFragment,
  ParentColumn,
  Parameter,
  param,
  sql,
  SQL,
  self,
  vals,
} from './core';

import { mapWithSeparator } from './utils';
import type { Whereable } from 'zapatos/schema';

const conditionalParam = (a: any) => a instanceof SQLFragment || a instanceof ParentColumn || a instanceof Parameter ? a : param(a);

export const isNull = sql<SQL, boolean>`${self} IS NULL`;
export const isNotNull = sql<SQL, boolean>`${self} IS NOT NULL`;
export const isTrue = sql<SQL, boolean>`${self} IS TRUE`;
export const isNotTrue = sql<SQL, boolean>`${self} IS NOT TRUE`;
export const isFalse = sql<SQL, boolean>`${self} IS FALSE`;
export const isNotFalse = sql<SQL, boolean>`${self} IS NOT FALSE`;
export const isUnknown = sql<SQL, boolean>`${self} IS UNKNOWN`;
export const isNotUnknown = sql<SQL, boolean>`${self} IS NOT UNKNOWN`;

export const isDistinctFrom = <const T>(a: T) => sql<SQL, boolean, T>`${self} IS DISTINCT FROM ${conditionalParam(a)}`;
export const isNotDistinctFrom = <const T>(a: T) => sql<SQL, boolean, T>`${self} IS NOT DISTINCT FROM ${conditionalParam(a)}`;

export const eq = <const T>(a: T) => sql<SQL, boolean | null, T>`${self} = ${conditionalParam(a)}`;
export const ne = <const T>(a: T) => sql<SQL, boolean | null, T>`${self} <> ${conditionalParam(a)}`;
export const gt = <T>(a: T) => sql<SQL, boolean | null, T>`${self} > ${conditionalParam(a)}`;
export const gte = <T>(a: T) => sql<SQL, boolean | null, T>`${self} >= ${conditionalParam(a)}`;
export const lt = <T>(a: T) => sql<SQL, boolean | null, T>`${self} < ${conditionalParam(a)}`;
export const lte = <T>(a: T) => sql<SQL, boolean | null, T>`${self} <= ${conditionalParam(a)}`;

export const between = <T>(a: T, b: T) => sql<SQL, boolean | null, T> `${self} BETWEEN (${conditionalParam(a)}) AND (${conditionalParam(b)})`;
export const betweenSymmetric = <T>(a: T, b: T) => sql<SQL, boolean | null, T> `${self} BETWEEN SYMMETRIC (${conditionalParam(a)}) AND (${conditionalParam(b)})`;
export const notBetween = <T>(a: T, b: T) => sql<SQL, boolean | null, T> `${self} NOT BETWEEN (${conditionalParam(a)}) AND (${conditionalParam(b)})`;
export const notBetweenSymmetric = <T>(a: T, b: T) => sql<SQL, boolean | null, T> `${self} NOT BETWEEN SYMMETRIC (${conditionalParam(a)}) AND (${conditionalParam(b)})`;

export const like = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} LIKE ${conditionalParam(a)}`;
export const notLike = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} NOT LIKE ${conditionalParam(a)}`;
export const ilike = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} ILIKE ${conditionalParam(a)}`;
export const notIlike = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} NOT ILIKE ${conditionalParam(a)}`;
export const similarTo = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} SIMILAR TO ${conditionalParam(a)}`;
export const notSimilarTo = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} NOT SIMILAR TO ${conditionalParam(a)}`;
export const reMatch = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} ~ ${conditionalParam(a)}`;
export const reImatch = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} ~* ${conditionalParam(a)}`;
export const notReMatch = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} !~ ${conditionalParam(a)}`;
export const notReImatch = <T extends string>(a: T) => sql<SQL, boolean | null, T>`${self} !~* ${conditionalParam(a)}`;

export const isIn = <const T extends readonly unknown[]>(a: T) => a.length > 0 ? sql<SQL, boolean | null, T[number]>`${self} IN (${vals(a)})` : sql`false`;
export const isNotIn = <const T extends readonly unknown[]>(a: T) => a.length > 0 ? sql<SQL, boolean | null, T[number]>`${self} NOT IN (${vals(a)})` : sql`true`;

// a SQLFragment might include a lower-precedence operator, such as OR (Whereables already get parentheses)
const parenthesize = (condition: SQLFragment<any, any> | Whereable) => condition instanceof SQLFragment ? sql`(${condition})` : condition;

type Condition<T> = SQLFragment<any, T> | Whereable;
type TwoOrMore<T> = [T, T, ...T[]];

const combine = <T>(conditions: Condition<T>[], operator: SQLFragment) =>
  sql<SQL, boolean | null, T>`(${mapWithSeparator(conditions, operator, parenthesize)})`;

const checkTwoOrMore = (name: string, alternative: string, conditions: unknown[]) => {
  if (conditions.length < 2) throw new Error(`\`${name}\` needs at least two conditions, but got ${conditions.length} (hint: \`${alternative}\` takes any number)`);
};

/** Combine two or more conditions with `OR`. If there could be fewer, see `anyAndNotEmpty`. */
export const or = <T>(...conditions: TwoOrMore<Condition<T>>) => {
  checkTwoOrMore('or', 'anyAndNotEmpty', conditions);
  return combine(conditions, sql` OR `);
};
/** Combine two or more conditions with `AND`. If there could be fewer, see `allOrEmpty`. */
export const and = <T>(...conditions: TwoOrMore<Condition<T>>) => {
  checkTwoOrMore('and', 'allOrEmpty', conditions);
  return combine(conditions, sql` AND `);
};
/** Combine any number of conditions with `OR`. With no conditions, this is **false**, and matches nothing. */
export const anyAndNotEmpty = <T>(...conditions: Condition<T>[]) =>
  conditions.length > 0 ? combine(conditions, sql` OR `) : sql<SQL, boolean | null, T>`false`;
/** Combine any number of conditions with `AND`. With no conditions, this is **true**, and matches everything. */
export const allOrEmpty = <T>(...conditions: Condition<T>[]) =>
  conditions.length > 0 ? combine(conditions, sql` AND `) : sql<SQL, boolean | null, T>`true`;
export const not = <T>(condition: SQLFragment<any, T> | Whereable) => sql<SQL, boolean | null, T>`(NOT ${parenthesize(condition)})`;

export const arrayContains = <T>(a: T[] | ParentColumn) => sql<SQL, boolean | null, T>`${self} @> ${conditionalParam(a)}`;
export const arrayContainedIn = <T>(a: T[] | ParentColumn) => sql<SQL, boolean | null, T>`${self} <@ ${conditionalParam(a)}`;
export const arrayOverlaps = <T>(a: T[] | ParentColumn) => sql<SQL, boolean | null, T>`${self} && ${conditionalParam(a)}`;

// things that aren't genuinely conditions
type PluralisingIntervalUnit = 'microsecond' | 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year' | 'decade';
type IntervalUnit = PluralisingIntervalUnit | `${PluralisingIntervalUnit}s` | 'century' | 'centuries' | 'millennium' | 'millennia';
export const fromNow = (n: number, unit: IntervalUnit = 'millisecond') => sql`now() + ${param(String(n) + ' ' + unit)}`;
export const after = gt;
export const before = lt;
export const now = sql`now()`;

// these are really more operations than conditions, but we sneak them in here for now, for use e.g. in UPDATE queries
export const add = <T extends number | Date>(a: T) => sql<SQL, number, T>`${self} + ${conditionalParam(a)}`;
export const subtract = <T extends number | Date>(a: T) => sql<SQL, number, T>`${self} - ${conditionalParam(a)}`;
