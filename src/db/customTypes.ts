/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

/**
 * The contexts in which a custom type can be used:
 * * `Selectable`: values returned by manual queries, as converted by `pg`
 * * `JSONSelectable`: values returned by shortcuts (`select`, `insert`, and so
 * on), which arrive as JSON
 * * `Input`: values supplied to `INSERT`, `UPDATE` and `WHERE` (that is, in an
 * `Insertable`, `Updatable` or `Whereable`)
 */
export type TypeContext = 'Selectable' | 'JSONSelectable' | 'Input';

declare const byContext: unique symbol;

/**
 * Use this to define a type in `zapatos/custom` that's different in different
 * contexts. For example, for a domain over `numeric`:
 *
 *     export type PgPrice = db.TypeByContext<{
 *       Selectable: db.NumericString | db.NonFiniteString;
 *       JSONSelectable: number | db.NonFiniteString;
 *       Input: number | db.NumericString | db.NonFiniteString;
 *     }>;
 *
 * This isn't the type of any actual value: use `InContext` to get one of those.
 */
export interface TypeByContext<T extends Record<TypeContext, unknown>> { [byContext]: T }

/**
 * The type that a custom type has in a specific context. If the custom type
 * wasn't defined using `TypeByContext`, it's the same in every context.
 */
export type InContext<T, Context extends TypeContext> =
  [T] extends [TypeByContext<infer Types>] ?
  (0 extends (1 & T) ? T : Types[Context]) :  // `any` stays as it is
  T;
