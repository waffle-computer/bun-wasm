import { Terminal } from "@xterm/headless";
import { expect, test } from "bun:test";
import { linesOf } from "../tests/browser/native-desk.ts";
import { SHELL_PROMPT } from "../tests/browser/screen.ts";

const notice = "[preview] localhost:48127 Ctrl-C stops the server";

test("only an idle prompt can take the next command", () => {
  expect("~/terminal $").toMatch(SHELL_PROMPT);
  expect(`~ $ bun provider.ts &\n[1] 42\n~ $ ${notice}`).toMatch(SHELL_PROMPT);
  expect("~ $ echo hello").not.toMatch(SHELL_PROMPT);
  expect("~/terminal $ echo $").not.toMatch(SHELL_PROMPT);
  expect("output $").not.toMatch(SHELL_PROMPT);
  expect(`~ $ echo ${notice}`).not.toMatch(SHELL_PROMPT);
  expect(`~ $ ${notice}\n[1]+ Done`).not.toMatch(SHELL_PROMPT);
  expect(`~ $ bun provider.ts\n${notice}`).not.toMatch(SHELL_PROMPT);
});

test("a preview notice can wrap across several terminal rows", async () => {
  const term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  try {
    await new Promise<void>(done => term.write(`~ $ ${notice}\r\n`, done));
    expect(term.buffer.active.getLine(1)!.isWrapped).toBe(true);
    expect(linesOf(term.buffer.active)).toMatch(SHELL_PROMPT);
  } finally {
    term.dispose();
  }
});
