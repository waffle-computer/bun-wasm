// bun:sqlite parameter binding: positional, numbered, named, strict mode,
// value types and safe integers.
const { Database } = require("bun:sqlite");

function attempt(label, fn) {
  try {
    console.log(label, fn());
  } catch (err) {
    console.log(label, `${err.name}: ${err.message}`);
  }
}

const db = new Database(":memory:");
const one = db.query("select ? as v, typeof(?1) as t");
attempt("int:", () => one.get(42));
attempt("whole double:", () => one.get(3.0));
attempt("real:", () => one.get(2.5));
attempt("negative zero:", () => one.get(-0));
attempt("big number:", () => one.get(2 ** 60));
attempt("bigint:", () => one.get(123n));
attempt("bigint wraps:", () => one.get(2n ** 64n + 5n));
attempt("true:", () => one.get(true));
attempt("false:", () => one.get(false));
attempt("string:", () => one.get("héllo ✓"));
attempt("empty string:", () => one.get(""));
attempt("null:", () => one.get(null));
attempt("undefined:", () => one.get(undefined));
attempt("Uint8Array:", () => one.get(new Uint8Array([9, 8])));
attempt("Buffer:", () => one.get(Buffer.from("hi")));
attempt("Uint16Array:", () => one.get(new Uint16Array([1, 256])));
attempt("empty blob:", () => one.get(new Uint8Array(0)));
attempt("Date:", () => one.get(new Date(0)));
attempt("ArrayBuffer:", () => one.get(new Uint8Array([1, 2, 3]).buffer));
attempt("Map:", () => one.get(new Map([["v", 1]])));
attempt("URL:", () => one.get(new URL("http://localhost/")));
attempt("symbol:", () => one.get(Symbol("s")));
attempt("array arg:", () => one.get([7]));
attempt("kept bindings:", () => one.get());

const two = db.query("select ? as a, ? as b");
attempt("spread:", () => two.get(1, 2));
attempt("array:", () => two.get([3, 4]));
attempt("ArrayBuffer second:", () => two.get("k", new Uint8Array([1, 2, 3]).buffer));
attempt("too many:", () => two.get(1, 2, 3));
attempt("too few:", () => two.get([1]));
attempt("empty array:", () => two.get([]));

const numbered = db.query("select ?2 as second, ?1 as first");
attempt("numbered:", () => numbered.get("one", "two"));

const named = db.query("select $a as a, :b as b, @c as c");
attempt("named:", () => named.get({ $a: 1, ":b": 2, "@c": 3 }));
attempt("named no prefix:", () => named.get({ a: 1, b: 2, c: 3 }));
attempt("named exact wins:", () => db.query("select $a as v").get({ a: 1, $a: 2 }));
attempt("named exact wins, other order:", () => db.query("select $a as v").get({ $a: 2, a: 1 }));
attempt("named other prefix:", () => db.query("select $a as v").get({ ":a": 1 }));
attempt("named instance:", () => db.query("select $a as v").get(new (class { a = 5; })()));
attempt("named Date:", () => db.query("select $a as v").get({ a: new Date(0) }));
attempt("named partial:", () => named.get({ $a: "only a" }));

const strict = new Database(":memory:", { strict: true });
const sn = strict.query("select $a as a, :b as b");
attempt("strict named:", () => sn.get({ a: 1, b: 2 }));
attempt("strict with prefix:", () => sn.get({ $a: 1, b: 2 }));
attempt("strict bare wins:", () => strict.query("select $a as v").get({ $a: 2, a: 1 }));
attempt("strict missing:", () => sn.get({ a: 1 }));
attempt("strict positional:", () => strict.query("select ? as x, ? as y").get({ 0: "p", 1: "q" }));
attempt("strict positional missing:", () => strict.query("select ? as x, ? as y").get({ 0: "p" }));
attempt("strict numbered:", () => strict.query("select ?2 as x, ?1 as y").get({ 1: "first", 2: "second" }));
attempt("strict numbered from 0:", () => strict.query("select ?2 as x, ?1 as y").get({ 0: "first", 1: "second" }));
attempt("strict numbered and named:", () => strict.query("select ?1 as x, $a as y").get({ 0: "first" }));
attempt("strict numbered array:", () => strict.query("select ?2 as x, ?1 as y").get(["first", "second"]));
strict.run("create table kv (k text primary key, v)");
attempt("strict run:", () => strict.run("insert into kv values ($k, $v)", { k: "a", v: 1 }));
attempt("strict run missing:", () => strict.run("insert into kv values ($k, $v)", { k: "b" }));
attempt("strict rows:", () => strict.query("select * from kv").all());

db.run("create table t (a, b)");
attempt("run positional:", () => db.run("insert into t values (?, ?)", 1, "x"));
attempt("run array:", () => db.run("insert into t values (?, ?)", [2, "y"]));
attempt("run named:", () => db.run("insert into t values ($a, $b)", { $a: 3, $b: "z" }));
attempt("run Date:", () => db.run("insert into t (a) values (?)", new Date(0)));
attempt("run multi:", () => db.run("insert into t values (4, 'w'); insert into t values (5, 'v');"));
attempt("exec:", () => db.exec("update t set b = upper(b) where a > ?", 3));
attempt("rows:", () => db.query("select * from t order by a").values());
const prepared = db.prepare("select ? as bound", ["at prepare"]);
attempt("prepare params:", () => prepared.get());
attempt("prepare ArrayBuffer:", () => db.prepare("select hex(?) as h", new Uint8Array([1, 2, 3]).buffer).get());
attempt("prepare Date:", () => db.prepare("select ? as v", new Date(0)).get());
attempt("prepare named params:", () => db.prepare("select $x as x", { $x: 9 }).get());

const safe = new Database(":memory:", { safeIntegers: true });
attempt("safe read:", () => safe.query("select 9007199254740993 as big, 1.5 as f, 7 as small").get());
attempt("safe bind:", () => safe.query("select ? as v").get(9007199254740993n));
attempt("safe out of range:", () => safe.query("select ? as v").get(2n ** 63n));
attempt("safe run:", () => safe.run("select 1"));
attempt("unsafe big:", () => db.query("select 9007199254740993 as big").get());
const toggled = db.query("select 5 as n");
attempt("toggle safeIntegers:", () => [toggled.safeIntegers(), toggled.safeIntegers(true).get(), toggled.safeIntegers()]);

// What a statement keeps bound after a call that failed: nothing old, only the values before the failure.
const reused = new Database(":memory:");
reused.run("create table r (v)");
const insert = reused.query("insert into r values (?)");
insert.run(17);
attempt("refused insert:", () => insert.run(new Date(0)));
insert.run();
attempt("rows after a refused insert:", () => reused.query("select v from r").values());
const failing = {
  "refused value": [{ x: "next", y: new Date(0) }],
  "refused list value": [["next", new Date(0)]],
  "too many values": [1, 2, 3],
  "too few values": [["next"]],
  "throwing getter": [{ x: "next", get y() { throw new Error("getter"); } }],
};
for (const [label, args] of Object.entries(failing)) {
  const pair = reused.prepare("select $x as x, $y as y");
  pair.get("old", 17);
  attempt(`${label}:`, () => pair.get(...args));
  attempt(`${label}, again:`, () => JSON.stringify(pair.get()));
}
const strictPair = strict.prepare("select $x as x, $y as y");
strictPair.get("old", 17);
attempt("missing name:", () => strictPair.get({ x: "next" }));
attempt("missing name, again:", () => JSON.stringify(strictPair.get()));
const safePair = safe.prepare("select $x as x, $y as y");
safePair.get("old", 17);
attempt("out of range:", () => safePair.get("next", 2n ** 63n));
attempt("out of range, again:", () => JSON.stringify(safePair.get()));

// Bytes are bound as they are when they are read, before the next getter runs.
function changedLater(view) {
  const bytes = new Uint8Array([65, 66, 67]);
  return { get data() { return view(bytes.buffer); }, get count() { bytes.fill(0); return 1; } };
}
for (const [label, view] of Object.entries({ ArrayBuffer: (buffer) => buffer, Uint8Array: (buffer) => new Uint8Array(buffer), Buffer: (buffer) => Buffer.from(buffer), DataView: (buffer) => new DataView(buffer, 1) })) {
  attempt(`${label} changed by the next getter:`, () => JSON.stringify(db.query("select hex($data) as h, $count as c").get(changedLater(view))));
}
const detached = new ArrayBuffer(4);
const detachedView = new DataView(detached);
structuredClone(detached, { transfer: [detached] });
attempt("detached:", () => db.query("select typeof(?) as a, typeof(?) as b").get(detached, detachedView));

// A statement without parameters ignores arguments. prepare() drops a single value that does not fit.
const buffer = new Uint8Array([1]).buffer;
attempt("no parameters:", () => db.query("select 1 as v").get(buffer));
attempt("no parameters, run:", () => db.run("select 1", buffer));
attempt("prepare one value for two:", () => db.prepare("select ?, ?", buffer).values());
attempt("prepare one value for none:", () => db.prepare("select 1", buffer).values());
attempt("prepare list for two:", () => db.prepare("select ?, ?", [1]).values());
attempt("prepare number:", () => db.prepare("select ? as v", 5).get());

// A call on the same statement ends its running iterator, also when the call fails.
for (const [label, args] of Object.entries({ "good call": ["x"], "failed call": [new Date(0)] })) {
  attempt(`${label} while iterating:`, () => {
    const rows = db.prepare("select ? as v union all select 2");
    let seen = 0;
    for (const _ of rows.iterate("i")) {
      attempt(`${label}:`, () => JSON.stringify(rows.get(...args)));
      // A restarted cursor would never end.
      if (++seen === 3) return "restarted";
    }
  });
}
