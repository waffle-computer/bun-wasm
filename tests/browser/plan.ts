/** What a fixture asks for, and what its run answers. The runner sends the one to the page, and gets the other. */
export interface FixturePlan {
  readonly name: string;
  /** Its path in the system. */
  readonly program: string;
  readonly command: readonly string[];
  /** Where its files are, and where it runs. */
  readonly folder: string;
  readonly env: Readonly<Record<string, string>>;
  /** One character for each byte. */
  readonly input: string;
  /** Files whose contents come after the output. */
  readonly show: readonly string[];
  /** Runs `tests/servers/http.ts` beside it, whose address is in TEST_SERVER. */
  readonly needsServer: boolean;
  readonly limitMs: number;
}

export interface FixtureOutcome {
  /** As a shell says it, or why there is none. */
  readonly status: number | string;
  /** Both with one character for each byte. */
  readonly stdout: string;
  readonly stderr: string;
  /** From the start of the program to its end. */
  readonly ms: number;
  /** What the runtime told the page outside of any call. */
  readonly errors: readonly string[];
}

/** Paths that the page asks its server for. */
export const Served = {
  Adapter: "/bun-adapter.js",
  Bun: "/guests/bun-browser",
  PackageManager: "/guests/bun-pm",
  Tools: "/guests/bun-tools",
  Fixtures: "/fixtures/",
  Servers: "/servers.tar",
  Private: "/private.js",
} as const;

export const Program = { Bun: "/usr/bin/bun", Shell: "/bin/sh" } as const;

export const bytesOf = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, character => character.charCodeAt(0));

const CHUNK = 0x8000;
export function textOf(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += CHUNK) text += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  return text;
}
