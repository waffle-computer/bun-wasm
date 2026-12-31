import { relations, sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const authors = sqliteTable("authors", { id: integer().primaryKey({ autoIncrement: true }), name: text().notNull().unique() });
export const books = sqliteTable("books", {
  id: integer().primaryKey({ autoIncrement: true }),
  title: text().notNull(),
  tags: text({ mode: "json" }).$type<readonly string[]>().notNull().default(sql`'[]'`),
  author: integer().notNull().references(() => authors.id, { onDelete: "cascade" }),
}, table => [index("books_author").on(table.author)]);
export const authorsRelations = relations(authors, ({ many }) => ({ books: many(books) }));
export const booksRelations = relations(books, ({ one }) => ({ author: one(authors, { fields: [books.author], references: [authors.id] }) }));
