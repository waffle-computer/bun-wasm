declare namespace BunWasm {
  interface PrettyOutputInternal {
    readonly native: { isatty(fd: number): boolean };
  }
  interface PrettyOutput {
    readonly RESET: string;
    /** Whether an environment variable with this value is on. */
    isTruthy(value: string): boolean;
    /** Whether Bun writes ANSI colours to stdout (console.log) and stderr (errors, `bun test`). */
    readonly stdout: boolean;
    readonly stderr: boolean;
    prettyFmt(template: string, enabled: boolean): string;
    markup(enabled: boolean): (strings: TemplateStringsArray, ...values: unknown[]) => string;
  }
  interface Internal {
    require(name: "pretty_output"): PrettyOutput;
  }
}
