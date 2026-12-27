// tests of the test helpers: mostly checked by the compiler, since an unused
// `@ts-expect-error` is itself an error

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { assertResult, assertType } from './support/assertions.mts';

describe('assertResult', () => {
  test('accepts matching values', () => {
    assertResult({ a: 1, b: [{ c: 'x' as string | null }] }, { a: 1, b: [{ c: 'x' }] });
    assertResult(undefined as { a: number } | undefined, undefined);
    assertResult({ json: [1, 'a'] } as { json: db.JSONValue }, { json: [1, 'a'] });
  });

  test('throws when values differ', () => {
    assert.throws(() => assertResult({ a: 1 }, { a: 2 }));
    assert.throws(() => assertResult([1, 2], [1]));
    assert.throws(() => assertResult<number | null | undefined>(null, undefined));
  });

  test('is a type error when the expected value does not fit the type', () => {
    // @ts-expect-error -- wrong type
    assertResult({ a: 1 as unknown as string }, { a: 1 });
    // @ts-expect-error -- property missing from the type
    assertResult({ a: 1, b: 2 } as { a: number }, { a: 1, b: 2 });
    // @ts-expect-error -- property the type says is there, but isn't
    assertResult({ a: 1 } as { a: number; b: number }, { a: 1 });
  });

  test('is a type error when the type includes any or unknown', () => {
    // @ts-expect-error
    assertResult(1 as any, 1);
    // @ts-expect-error
    assertResult(1 as unknown, 1);
    // @ts-expect-error
    assertResult([{ a: 1 }] as any[], [{ a: 1 }]);
    // @ts-expect-error
    assertResult({ a: { b: 1 } } as { a: { b: unknown } }, { a: { b: 1 } });
    // @ts-expect-error
    assertResult({ a: [1], b: 1 } as { a: any[]; b: number }, { a: [1], b: 1 });
    // @ts-expect-error
    assertResult({ a: 1 } as { a: any } | undefined, { a: 1 });
  });
});

test('assertType', () => {
  assertType<{ a: number; b: string }>()({ a: 1 } as { a: number } & { b: string });
  assertType<s.authors.JSONSelectable>()({} as { id: number; name: string; isLiving: boolean | null });
  // @ts-expect-error -- too loose
  assertType<number>()(1 as number | undefined);
  // @ts-expect-error -- too tight
  assertType<number | undefined>()(1 as number);
  // @ts-expect-error
  assertType<number>()(1 as any);
  // @ts-expect-error
  assertType<{ a: number }>()({ a: 1 as any });
  // @ts-expect-error
  assertType<{ a: number }>()({ a: 1 } as { a?: number });
});
