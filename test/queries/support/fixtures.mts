// a small library of authors, books and tags, used by several test files

import type pg from 'pg';
import * as db from 'zapatos/db';
import type * as s from 'zapatos/schema';
import { emptyTables } from './testDb.mts';

type Author = s.authors.JSONSelectable;
type Book = s.books.JSONSelectable;
type Tag = s.tags.JSONSelectable;

export const austen: Author = { id: 1, name: 'Jane Austen', isLiving: false };
export const marquez: Author = { id: 2, name: 'Gabriel García Márquez', isLiving: false };
export const adams: Author = { id: 3, name: 'Douglas Adams', isLiving: false };
export const ferrante: Author = { id: 4, name: 'Elena Ferrante', isLiving: null };  // has no books

const dates = (createdAt: db.TimestampTzString) => ({ createdAt, updatedAt: createdAt });

export const pride: Book = { id: 1, authorId: 1, title: 'Pride and Prejudice', ...dates('2020-01-01T00:00:00+00:00') };
export const cholera: Book = { id: 2, authorId: 2, title: 'Love in the Time of Cholera', ...dates('2020-02-01T00:00:00+00:00') };
export const solitude: Book = { id: 3, authorId: 2, title: 'One Hundred Years of Solitude', ...dates('2020-03-01T00:00:00+00:00') };
export const untitled: Book = { id: 4, authorId: 3, title: null, ...dates('2020-04-01T12:34:56.789012+00:00') };

export const romance: Tag = { tag: 'Romance', bookId: 1 };
export const c19: Tag = { tag: '19th century', bookId: 1 };
export const lovesickness: Tag = { tag: 'Lovesickness', bookId: 2 };

/** A book as returned by `pg` in an ordinary query, not via JSON */
export const asRow = (book: Book): s.books.Selectable =>
  ({ ...book, createdAt: new Date(book.createdAt), updatedAt: new Date(book.updatedAt) });

/** Leaves the database containing only the library */
export const resetLibrary = async (pool: pg.Pool) => {
  await emptyTables(pool);
  // ids are left to their sequences, so that the next ones follow on
  await db.insert('authors', [austen, marquez, adams, ferrante].map(({ id: _, ...author }) => author)).run(pool);
  await db.insert('books', [pride, cholera, solitude, untitled].map(({ id: _, ...book }) => book)).run(pool);
  await db.insert('tags', [romance, c19, lovesickness]).run(pool);
};
