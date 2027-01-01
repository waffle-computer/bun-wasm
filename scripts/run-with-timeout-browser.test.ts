import { setDefaultTimeout, test } from "bun:test";
import { ownedScenario } from "./fixtures/deadline-scenario";

// Tests here start real browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

test("command deadline removes a real stopped detached Chromium and preserves unrelated processes", () => ownedScenario("browser"));

test("abrupt launcher failure removes a real stopped detached Chromium and preserves exit 137", () => ownedScenario("failed-browser"));

test("Bun abrupt launcher failure removes a real stopped detached Chromium and preserves exit 137", () => ownedScenario("failed-browser", "bun"));

test("SIGTERM removes a real stopped detached Chromium and preserves exit 143", () => ownedScenario("browser", "node", "SIGTERM"));

test("Bun SIGINT removes a real stopped detached Chromium and preserves exit 130", () => ownedScenario("browser", "bun", "SIGINT"));
