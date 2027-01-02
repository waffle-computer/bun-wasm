/** The sessions with this Bun on Linux: `bun tests/browser/programs/native.ts OUT [NAME…]`. Writes what each step said to OUT/NAME.json. */
import { join } from "node:path";
import { onLinux } from "../native-desk.ts";
import { Session, type Step } from "./session.ts";
import { sessions } from "./sessions.ts";

const [out, ...names] = process.argv.slice(2);
if (!out) throw new Error("usage: native.ts OUT [NAME…]");
const show = (id: string) => ({ name, status, ms }: Step): void => console.log(`${id}: ${name} → ${status} (${ms} ms)`);
await Promise.all(Object.entries(sessions).filter(([id]) => names.length === 0 || names.includes(id)).map(([id, { use, hasProject }]) => onLinux(id, async desk => {
  const session = new Session(desk, id, show(id));
  try {
    if (hasProject !== false) await session.install();
    await use(session);
  } catch (error) {
    console.log(`${id}: ${String(error).slice(0, 3000)}`);
    process.exitCode = 1;
  } finally {
    await Bun.write(join(out, `${id}.json`), JSON.stringify(session.steps, undefined, 1));
  }
})));
