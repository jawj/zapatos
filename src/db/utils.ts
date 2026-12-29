/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

export type NoInfer<T> = [T][T extends any ? 0 : never];  // https://github.com/Microsoft/TypeScript/issues/14829

/**
 * Basic zero-padding for small, positive integers
 * @param n The integer to pad
 * @param pad The minimum desired output string length: 2, 3 or 4
 */
export const pad = (n: number, pad: 2 | 3 | 4 = 2) => {
  const s = String(n);
  return '000'.slice(s.length + 3 - pad) + s;
};

/**
 * Simple promisification of setTimeout.
 * @param delayMs Time to wait, in milliseconds
 */
export const wait = (delayMs: number) => new Promise(resolve => setTimeout(resolve, delayMs));

/**
 * Map an input array to an output array, interspersing a constant separator value 
 * between the mapped values.
 * @param arr Input array
 * @param separator Separator value
 * @param cb Mapping function
 */
export const mapWithSeparator = <TIn, TSep, TOut>(
  arr: readonly TIn[],
  separator: TSep,
  cb: (x: TIn, i: number, a: readonly TIn[]) => TOut
): (TOut | TSep)[] => {

  const result: (TOut | TSep)[] = [];
  for (let i = 0, len = arr.length; i < len; i++) {
    if (i > 0) result.push(separator);
    result.push(cb(arr[i], i, arr));
  }
  return result;
};

/**
 * Map an array of objects to an output array by taking the union of all objects' keys
 * and ensuring that any key not present on any object gets a default value. 
 * 
 * `e.g. [{ x: 1 }, { y: 2 }] => [{ x: 1, y: defaultValue }, { x: defaultValue, y: 2}]`
 * @param objs The array of objects
 * @param defaultValue The default value to assign to missing keys for each object
 */
export const completeKeysWithDefaultValue = <T extends object>(objs: T[], defaultValue: any): T[] => {
  const unionKeys = Object.assign({}, ...objs);
  for (const k in unionKeys) unionKeys[k] = defaultValue;
  return objs.map(o => ({ ...unionKeys, ...o }));
};

/**
 * Test that a value is a Plain Old JavaScript Object (such as one created by an object 
 * literal, e.g. `{x: 1, y: 2}`)
 * @param x The value to test 
 */
export const isPOJO = (x: any) =>
  typeof x === 'object' &&
  x !== null &&
  x.constructor === Object &&
  x.toString() === '[object Object]';

/**
 * Double-quote a Postgres identifier, escaping any double-quotes within it
 * @param s The identifier
 */
export const quoteIdentifier = (s: string) => `"${s.replace(/"/g, '""')}"`;

const
  typeWord = '[\\p{L}_][\\p{L}\\p{N}_$]*',
  typeIdentifier = `(?:${typeWord}|"(?:[^"]|"")+")`,
  typeModifier = `(?:-?[0-9]+|${typeWord})`,
  typeNameRegExp = new RegExp('^' +
    `${typeIdentifier}(?:[.]${typeIdentifier})*` +  // e.g. int, "mySchema"."myType"
    `(?: ${typeWord})*` +  // e.g. double precision
    `(?: ?[(]${typeModifier}(?:, ?${typeModifier})*[)](?: ${typeWord})*)?` +  // e.g. numeric(5, 2), timestamp(3) with time zone
    '(?: ?\\[[0-9]*\\])*$', 'u');  // e.g. text[]

/**
 * Test that a value is a string that looks like a Postgres type, as written in SQL. Whether or not
 * the type exists, such a string is safe to use in `CAST(... AS type)`: anything unusual must be inside
 * double-quotes, and it can't include a comment, a string, or an unmatched bracket.
 * @param x The value to test
 */
export const isTypeName = (x: unknown): x is string => typeof x === 'string' && typeNameRegExp.test(x);

/**
 * Test for the type `json` or `jsonb`, as written in SQL.
 * @param type The type to test
 */
export const isJsonTypeName = (type: string) => /^\s*(?:pg_catalog[.])?(?:jsonb?|"jsonb?")\s*$/i.test(type);
