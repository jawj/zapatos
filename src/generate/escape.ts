/*
Zapatos: https://jawj.github.io/zapatos/
Copyright (C) 2020 - 2026 George MacKerron
Released under the MIT licence: see LICENCE file
*/

// everything we get from the database has to pass through one of these functions
// on its way into a generated file, so that it can't break (or break out of) the code there

const escapeStringContent = (s: string, quote: '"' | "'") => s
  .replace(/[\\'"]/g, m => m === '\\' || m === quote ? '\\' + m : m)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, m => '\\u' + m.charCodeAt(0).toString(16).padStart(4, '0'));

export const stringLiteral = (s: string) => `'${escapeStringContent(s, "'")}'`;

export const doubleQuotedLiteral = (s: string) => `"${escapeStringContent(s, '"')}"`;

export const propertyKey = (s: string) =>
  // note: we'll redundantly quote a bunch of non-ASCII characters like this
  /^[a-zA-Z_$][0-9a-zA-Z_$]*$/.test(s) ? s : doubleQuotedLiteral(s);

export const commentContent = (s: string) => s.replace(/\*\//g, '*\\/');

// words that are a syntax error when used as (or to refer to) a namespace or type, plus the names we
// give to imports in the generated files
const reservedWords = new Set((
  'break case catch class const continue debugger default delete do else enum export extends false finally ' +
  'for function if import in infer instanceof keyof new null readonly return super switch this throw true ' +
  'try typeof unique var void while with ' +
  'db c s'
).split(' '));

const isLegalIdentifier = (s: string) =>
  /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(s) && !reservedWords.has(s);

/**
 * Namespace and type names can't be quoted or escaped, so we have to adapt any that aren't legal:
 * e.g. `my-table` -> `my_table`, `1st` -> `_1st`, `class` -> `class_`. The result is always legal,
 * but different names can have the same result.
 */
export const identifierFor = (s: string) => {
  const identifier = s.replace(/[^\p{ID_Continue}$\u200c\u200d]+/gu, '_');
  return isLegalIdentifier(identifier) ? identifier :
    reservedWords.has(identifier) ? `${identifier}_` : `_${identifier}`;
};
