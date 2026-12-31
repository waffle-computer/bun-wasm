import { Database } from "bun:sqlite";
import { count, desc, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import * as schema from "./schema";

const { authors, books } = schema;
const client = new Database("library.sqlite", { create: true });
client.run("PRAGMA journal_mode = WAL");
client.run("PRAGMA foreign_keys = ON");
const db = drizzle({ client, schema });
migrate(db, { migrationsFolder: "drizzle" });
const [ada] = db.insert(authors).values([{ name: "Ada" }, { name: "Ben" }]).returning().all();
db.insert(books).values([{ title: "Notes", author: ada!.id, tags: ["math", "machines"] }, { title: "Letters", author: ada!.id }]).run();
console.log(JSON.stringify(db.query.authors.findMany({ with: { books: { columns: { title: true, tags: true } } } }).sync()));
try {
  db.transaction(tx => {
    tx.insert(books).values({ title: "Never", author: 1 }).run();
    tx.insert(authors).values({ name: "Ada" }).run();
  });
} catch (error) {
  console.log("rolled back:", (error as Error).message);
}
console.log(db.select({ author: authors.name, books: count(books.id) }).from(authors).leftJoin(books, eq(books.author, authors.id)).groupBy(authors.id).orderBy(desc(count(books.id))).all());
db.delete(authors).where(like(authors.name, "A%")).run();
console.log(await db.$count(books), db.select().from(books).all());
client.close();
