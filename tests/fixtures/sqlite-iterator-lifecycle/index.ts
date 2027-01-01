import { Database, SQLiteError, Statement } from "bun:sqlite";
import { deepStrictEqual, doesNotThrow, equal, ok, throws } from "node:assert";
import { rmSync } from "node:fs";

const select = "select id from items order by id";
const marker = new Error("iterator body marker");

function withItems(action: (db: Database, statement: Statement) => void) {
  const db = new Database(":memory:");
  try {
    db.run("create table items (id integer primary key); insert into items values (1), (2)");
    action(db, db.query(select));
  } finally {
    db.close(true);
  }
}

function drop(db: Database) {
  doesNotThrow(() => db.run("drop table items"), "closed iterator must release the table read lock");
}

function breakAfterFirst(rows: Iterable<{ id?: unknown }>) {
  for (const row of rows) {
    equal(row.id, 1);
    return;
  }
  throw new Error("expected the first row");
}

function declaredState(statement: Statement) {
  try {
    return statement.declaredTypes;
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
}

function throwFromBody(statement: Statement, dispose: () => void = () => {}) {
  for (const row of statement.iterate()) {
    equal(row.id, 1);
    dispose();
    throw marker;
  }
  throw new Error("expected the first row");
}

withItems((db, statement) => {
  for (const row of statement.iterate()) {
    equal(row.id, 1);
    break;
  }
  drop(db);
});

withItems((db, statement) => {
  const iterator = statement.iterate();
  equal(iterator.next().value?.id, 1);
  deepStrictEqual(iterator.return(undefined), { value: undefined, done: true });
  deepStrictEqual(iterator.return(undefined), { value: undefined, done: true });
  drop(db);
});

withItems((db, statement) => {
  throws(() => throwFromBody(statement), error => error === marker);
  drop(db);
});

withItems((db, statement) => {
  for (const row of statement) {
    equal(row.id, 1);
    break;
  }
  drop(db);
});

withItems((db, statement) => {
  deepStrictEqual(Array.from(statement.iterate()), [{ id: 1 }, { id: 2 }]);
  drop(db);
});

withItems((db, statement) => {
  equal(statement.get()?.id, 1);
  drop(db);
});

withItems((db, statement) => {
  const before = declaredState(statement);
  statement.iterate().return(undefined);
  deepStrictEqual(declaredState(statement), before);
  const insert = db.query("insert into items values (3) returning id");
  insert.iterate().return(undefined);
  equal(db.query("select count(*) as count from items").get()?.count, 2);
  drop(db);
});

withItems((db, statement) => {
  equal(statement, db.query(select));
  breakAfterFirst(statement.iterate());
  equal(statement.isFinalized, false);
  deepStrictEqual(statement.declaredTypes, ["INTEGER"]);
  breakAfterFirst(statement.iterate());
  equal(statement, db.query(select));
  equal(statement.get()?.id, 1);
  deepStrictEqual(statement.all(), [{ id: 1 }, { id: 2 }]);
  drop(db);
});

withItems((db) => {
  const named = db.query("select id, $value as value from items order by id");
  const namedRows = named.iterate({ $value: "retained" });
  deepStrictEqual(namedRows.next().value, { id: 1, value: "retained" });
  namedRows.return(undefined);
  equal(named.get()?.value, "retained");
  deepStrictEqual(named.all(), [{ id: 1, value: "retained" }, { id: 2, value: "retained" }]);
  const again = named.iterate();
  deepStrictEqual(again.next().value, { id: 1, value: "retained" });
  again.return(undefined);
  drop(db);
});

withItems((db) => {
  const positional = db.prepare("select id, ? as value from items order by id", [9007199254740993n]);
  try {
    equal(positional.safeIntegers(true), positional);
    const iterator = positional.iterate();
    deepStrictEqual(iterator.next().value, { id: 1n, value: 9007199254740993n });
    iterator.return(undefined);
    equal(positional.safeIntegers(), true);
    deepStrictEqual(positional.get(), { id: 1n, value: 9007199254740993n });
    deepStrictEqual(positional.all(), [{ id: 1n, value: 9007199254740993n }, { id: 2n, value: 9007199254740993n }]);
    drop(db);
  } finally {
    positional.finalize();
  }
});

// An iterator resets its statement when it is left, and never again: a newer iterator keeps its place.
function startNewer(statement: Statement) {
  const newer = statement.iterate();
  equal(newer.next().value?.id, 1);
  return newer;
}

const lateEnds: ((statement: Statement) => ReturnType<typeof startNewer>)[] = [
  (statement) => {
    for (const _ of statement.iterate()) return startNewer(statement);
    throw new Error("expected the first row");
  },
  (statement) => {
    let newer: ReturnType<typeof startNewer> | undefined;
    throws(() => throwFromBody(statement, () => { newer = startNewer(statement); }), error => error === marker);
    ok(newer);
    return newer;
  },
  (statement) => {
    const older = statement.iterate();
    older.next();
    older.return(undefined);
    const newer = startNewer(statement);
    older.return(undefined);
    throws(() => older.throw(marker), error => error === marker);
    return newer;
  },
];
for (const end of lateEnds) {
  withItems((db, statement) => {
    deepStrictEqual(Array.from(end(statement)), [{ id: 2 }]);
    drop(db);
  });
}

withItems((db, statement) => {
  const iterator = statement.iterate();
  equal(iterator.next().value?.id, 1);
  statement.finalize();
  doesNotThrow(() => iterator.return(undefined));
  ok(statement.isFinalized);
  drop(db);
});

withItems((db, statement) => {
  throws(() => throwFromBody(statement, () => statement.finalize()), error => error === marker);
  drop(db);
});

withItems((db, statement) => {
  const iterator = statement.iterate();
  equal(iterator.next().value?.id, 1);
  db.close(true);
  doesNotThrow(() => iterator.return(undefined));
  ok(statement.isFinalized);
});

withItems((db, statement) => {
  throws(() => throwFromBody(statement, () => db.close(true)), error => error === marker);
});

withItems((db) => {
  const prepared = db.prepare(select);
  try {
    const iterator = prepared.iterate();
    equal(iterator.next().value?.id, 1);
    db.close();
    equal(prepared.isFinalized, false);
    doesNotThrow(() => iterator.return(undefined));
    equal(prepared.get()?.id, 1);
  } finally {
    prepared.finalize();
  }
});

withItems((db) => {
  throws(() => db.query("select missing from items"), error => error instanceof SQLiteError && error.message.includes("no such column"));
  const statement = db.query("select case when id = 2 then abs(-9223372036854775808) else id end as id from items");
  const iterator = statement.iterate();
  equal(iterator.next().value?.id, 1);
  throws(() => iterator.next(), error => error instanceof SQLiteError && error.code === "SQLITE_ERROR" && error.errno === 1 && error.message.includes("integer overflow"));
  deepStrictEqual(iterator.next(), { value: undefined, done: true });
  drop(db);
});

// Whatever happens to a writing statement while it is iterated, its row is committed when the loop is over:
// another connection sees it and can write.
const invalidated = /This iterator was invalidated/;
const during: [string, RegExp | null, (statement: Statement, db: Database) => unknown][] = [
  ["columnTypes that ends the loop", /non-read-only/, (statement) => statement.columnTypes],
  ["columnTypes, caught", null, (statement) => throws(() => statement.columnTypes, /non-read-only/)],
  ["declaredTypes", null, (statement) => statement.declaredTypes],
  ["get", invalidated, (statement) => statement.get("again")],
  ["run that breaks a constraint", invalidated, (statement) => throws(() => statement.run("book"), /UNIQUE/)],
  ["refused value", invalidated, (statement) => throws(() => statement.all(new Date(0)), /Binding expected/)],
  ["another iterator", invalidated, (statement) => Array.from(statement.iterate("again"))],
  ["finalize", /^Statement has finalized$/, (statement) => statement.finalize()],
  ["close", /^Database has closed$/, (_statement, db) => db.close()],
];

function countOrders(db: Database) {
  return db.query("select count(*) as count from orders where item = 'book'").get()?.count;
}

for (const [name, end, act] of during) {
  const path = "iterated.sqlite";
  rmSync(path, { force: true });
  const db = new Database(path);
  db.run("create table orders (id integer primary key, item text unique)");
  const statement = db.query("insert into orders(item) values (?) returning id");
  const iterate = () => { for (const _ of statement.iterate("book")) act(statement, db); };
  if (end) throws(iterate, (error) => error instanceof Error && end.test(error.message), name);
  else iterate();
  const other = new Database(path);
  equal(countOrders(other), 1, name);
  equal(other.run("insert into orders(item) values ('other')").changes, 1, name);
  other.close(true);
  db.close(true);
  rmSync(path);
}

// columnTypes runs a reading statement, so it takes the cursor also when that run fails.
withItems((db) => {
  const statement = db.query("select case when (select count(*) from items) > 2 then abs(-9223372036854775808) else id end as id from items");
  const iterator = statement.iterate();
  equal(iterator.next().value?.id, 1);
  db.run("insert into items values (3)");
  throws(() => statement.columnTypes, /integer overflow/);
  db.run("delete from items where id = 3");
  throws(() => iterator.next(), invalidated);
  drop(db);
});

console.log("SQLite iterator lifecycle passes");
