import { Database } from "bun:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { messages } from "./schema";

const sqlite = new Database("messages.db");
const db = drizzle(sqlite);
migrate(db, { migrationsFolder: "./migrations" });
db.insert(messages).values({ key: "greeting", value: "hello" }).run();
db.update(messages).set({ value: "good morning" }).where(eq(messages.key, "greeting")).run();
try {
  db.insert(messages).values({ key: "greeting", value: "again" }).run();
} catch (error) {
  console.log(error instanceof Error && error.cause instanceof Error ? error.cause.message : error);
}
console.log(db.select().from(messages).all());
sqlite.close();
