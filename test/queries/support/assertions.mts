import assert from 'node:assert/strict';
import type * as db from 'zapatos/db';

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

/** `true` if a type is, or has anywhere inside it, `any` or `unknown` (otherwise `false`) */
export type IsVague<T> = true extends VagueParts<T> ? true : false;
type VagueParts<T> =
  unknown extends T ? true :  // true for `any` too
  [db.JSONValue] extends [T] ? false :  // as specific as JSON gets, and recursive
  T extends Primitive | Date | Buffer | ((...args: never[]) => unknown) ? false :
  T extends readonly (infer U)[] ? VagueParts<U> :
  { [K in keyof T]-?: VagueParts<T[K]> }[keyof T];

// merges intersections, such as `{ a: 1 } & { b: 2 }`, so that types can be compared by structure
type Merge<T> =
  unknown extends T ? T :
  [db.JSONValue] extends [T] ? T :
  T extends Primitive | Date | Buffer ? T :
  T extends readonly (infer U)[] ? Merge<U>[] :
  { [K in keyof T]: Merge<T[K]> };

export type IsSame<A, B> =
  (<T>() => T extends Merge<A> ? 1 : 2) extends (<T>() => T extends Merge<B> ? 1 : 2) ? true : false;

/**
 * Checks a query result against the expected value, both when run and when type-checked: 
 * `expected` must be assignable to the type Zapatos gives the result, which mustn't include `any`
 * or `unknown`. So, if the test passes, what we got from the database has the type it claims to.
 */
export function assertResult<T>(actual: T, expected: IsVague<T> extends true ? { error: 'Type includes any or unknown' } : NoInfer<T>) {
  assert.deepEqual(actual, expected);
}

/**
 * Type-checking only: checks that the type of a value is exactly `Expected`. This catches types
 * that are correct but too loose, such as an unwarranted `| undefined`, which `assertResult` can't.
 */
export function assertType<Expected>() {
  return <T,>(_value: T, ..._error: IsSame<T, Expected> extends true ? [] : [error: 'Type is not the same', actual: Merge<T>]) => { };
}
