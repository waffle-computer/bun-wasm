// process.setuid, seteuid, setgid, setegid, setgroups and initgroups, after Bun's functions of
// the same names (src/jsc/bindings/BunProcess.cpp). A program has one user and one group for its
// whole life, so a call that would change them is refused after its arguments are checked. Names
// come from /etc/passwd and /etc/group.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Coded = Error & { code: string };
  const fail = <T extends Error>(error: T, code: string): T & Coded => Object.assign(error, { code });
  const received = (value: unknown): string => (typeof value === "bigint" ? `type bigint (${value}n)` : internal.describe(value));

  const [uid, gid] = internal.native.userIdentity();

  /** What Bun throws when the system refuses the call. */
  function refuse(syscall: string): never {
    const error = Object.assign(new Error(`${syscall}() failed: EPERM: Operation not permitted`), { syscall, errno: 1, code: "EPERM" });
    throw Object.defineProperty(error, "name", { value: "SystemError", writable: true, configurable: true, enumerable: false });
  }

  // The rows of a colon-separated database: [name, password, id, ...].
  function rows(file: string, fallback: string[][]): string[][] {
    try {
      const fs = internal.builtin("node:fs") as unknown as { readFileSync(path: string, encoding: string): string };
      const text = fs.readFileSync(file, "utf8");
      const parsed = text.split("\n").filter(line => line !== "" && line[0] !== "#").map(line => line.split(":"));
      return parsed.length > 0 ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  const passwd = () => rows("/etc/passwd", [["root", "x", "0", "0"], ["user", "x", String(uid), String(gid)]]);
  const groupFile = () => rows("/etc/group", [["root", "x", "0"], ["user", "x", String(gid)]]);

  const idTypeError = (name: string, value: unknown) =>
    fail(new TypeError(`The "${name}" argument must be of type number or string. Received ${received(value)}`), "ERR_INVALID_ARG_TYPE");

  function validateUint32(value: number, name: string): number {
    if (!Number.isInteger(value) || value < 0 || value > 4294967295) {
      const rule = Number.isInteger(value) ? ">= 0 && <= 4294967295" : "an integer";
      throw fail(new RangeError(`The value of "${name}" is out of range. It must be ${rule}. Received ${String(value)}`), "ERR_OUT_OF_RANGE");
    }
    return value;
  }

  // Bun's maybe_uid_by_name and maybe_gid_by_name: a name becomes its id, a number stays.
  function lookup(table: string[][], kind: string, value: unknown, idColumn: number): number {
    if (typeof value === "number") return value;
    if (typeof value !== "string") throw idTypeError("id", value);
    const row = table.find(entry => entry[0] === value);
    if (row === undefined) throw fail(new Error(`${kind} identifier does not exist: ${value}`), "ERR_UNKNOWN_CREDENTIAL");
    return Number(row[idColumn]);
  }

  // setuid and its three siblings validate a numeric id as an integer from 0 to 2^31 - 1.
  function checkedId(value: unknown, resolve: (value: unknown) => number): number {
    const id = resolve(value);
    if (typeof value !== "number") return id;
    if (!Number.isInteger(id) || id < 0 || id > 2147483647) {
      const rule = Number.isInteger(id) ? ">= 0 && <= 2147483647" : "an integer";
      throw fail(new RangeError(`The value of "id" is out of range. It must be ${rule}. Received ${String(id)}`), "ERR_OUT_OF_RANGE");
    }
    return id;
  }
  const userId = (value: unknown) => checkedId(value, v => lookup(passwd(), "User", v, 2));
  const groupId = (value: unknown) => checkedId(value, v => lookup(groupFile(), "Group", v, 2));

  function setter(syscall: string, own: number, resolve: (value: unknown) => number) {
    return (value: unknown): number => {
      if (resolve(value) !== own) refuse(syscall);
      return 0;
    };
  }

  // Bun reads each index up to the length it captured first, so a hole or a getter is seen as
  // the value it gives. Its error for a refusal names setgid.
  function setgroups(groups: unknown): never {
    if (!Array.isArray(groups)) {
      throw fail(new TypeError(`The "groups" argument must be an instance of Array. Received ${received(groups)}`), "ERR_INVALID_ARG_TYPE");
    }
    const count = groups.length;
    if (count > 64) {
      throw fail(new RangeError(`The value of "groups.length" is out of range. It must be >= 0 && <= 64. Received ${count}`), "ERR_OUT_OF_RANGE");
    }
    const table = groupFile();
    for (let index = 0; index < count; index++) {
      const item: unknown = groups[index];
      const name = `groups[${index}]`;
      if (typeof item === "number") validateUint32(item, name);
      else if (typeof item === "string") lookup(table, "Group", item, 2);
      else throw idTypeError(name, item);
    }
    return refuse("setgid");
  }

  // Node's initgroups takes a name or an id for the user and the extra group. Bun validates both
  // as ids, resolves the group first, and resolves only a numeric user through passwd.
  function initgroups(user: unknown, extraGroup: unknown): never {
    const typeError = (name: string, value: unknown) =>
      fail(new TypeError(`The "${name}" argument must be one of type number or string. Received ${received(value)}`), "ERR_INVALID_ARG_TYPE");
    if (typeof user !== "number" && typeof user !== "string") throw typeError("user", user);
    if (typeof user === "number") validateUint32(user, "user");
    if (typeof extraGroup !== "number" && typeof extraGroup !== "string") throw typeError("extraGroup", extraGroup);
    if (typeof extraGroup === "number") validateUint32(extraGroup, "extraGroup");
    lookup(groupFile(), "Group", extraGroup, 2);
    if (typeof user === "number" && !passwd().some(row => Number(row[2]) === user)) {
      throw fail(new Error(`User identifier does not exist: ${user}`), "ERR_UNKNOWN_CREDENTIAL");
    }
    return refuse("initgroups");
  }

  return {
    getuid: () => uid,
    geteuid: () => uid,
    getgid: () => gid,
    getegid: () => gid,
    getgroups: () => [gid],
    setuid: setter("setuid", uid, userId),
    seteuid: setter("seteuid", uid, userId),
    setgid: setter("setgid", gid, groupId),
    setegid: setter("setegid", gid, groupId),
    setgroups,
    initgroups,
  };
})
