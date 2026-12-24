/** The tests of `bunwasm-process`, built for the guest, as a program on the kernel. */
import { join } from "node:path"
import { KernelPage } from "../runner/kernel-page.ts"
import { When } from "../runner/names.ts"
import { planned } from "../runner/plan.ts"
import { Site } from "../runner/sites.ts"
import { BROWSERS, MINUTE_MS, ONLY_NEW, type Suite } from "../runner/suite.ts"
import type { TestRun } from "../runner/test-run.ts"
import { named, runInPage } from "./script-cases.ts"

const PROGRAM = "process-tests"
const TESTS = process.env.BUN_PROCESS_TESTS ?? ""
/** All but the one that forks, which only the native build has. */
const TESTS_IN_GUEST = 15
/** With a kernel in the program's Worker, and behind a lane as Bun is. */
const PARTS: Readonly<Record<string, object>> = { alone: {}, lane: { lanes: [PROGRAM] } }

const suite: Suite = {
  about: "Bun's process module",
  engines: BROWSERS,
  kernels: ONLY_NEW,
  parts: Object.keys(PARTS),
  limitMs: 3 * MINUTE_MS,
  when: When.Change,
  site: () => Site.New,
  async build(folder) {
    await Bun.write(join(planned.site(folder, Site.New), `${PROGRAM}.wasm`), Bun.file(TESTS))
  },
  async run(run: TestRun): Promise<void> {
    const { part } = run.plan
    // Each in a process of its own: a failed one aborts, and would take the others with it.
    const script = `passed=0
for test in $(${PROGRAM} --list | sed -n 's/: test$//p'); do
  if ${PROGRAM} --exact "$test" --nocapture >/tmp/output 2>&1; then passed=$((passed + 1))
  else echo "$test"; cat /tmp/output; fi
done
echo "$passed passed"`
    await runInPage(run, named(part, { process: [[script, `${TESTS_IN_GUEST} passed\n`]] }), async () => {
      const page = await KernelPage.open(run)
      await page.boot({ guests: [PROGRAM], workers: 3, warm: 2, runners: 2, host: PARTS[part]! })
      return page
    })
  },
}
export default suite
