// The call sites that Error.prepareStackTrace gets name the file and the position in the program's
// own source, as in Bun, not what the transpiler or the engine's module URL made of them.
interface Place { file: string | null; line: number | null; column: number | null }

function places(run: () => unknown): Place[] {
  const saved = Error.prepareStackTrace;
  Error.prepareStackTrace = (_error, sites) => sites.map(site => ({ file: site.getFileName(), line: site.getLineNumber(), column: site.getColumnNumber() }));
  try {
    return run() as Place[];
  } finally {
    Error.prepareStackTrace = saved;
  }
}

type Unused = {
  first: string;
  second: number;
};

function typed<Value extends Unused>(value: Value | undefined, second: number = 2): unknown {
  const holder: { stack?: unknown } = {}; if (value === undefined && second) Error.captureStackTrace(holder);
  return holder.stack;
}

function caller<Value extends Unused>(value?: Value): unknown { const answer: { stack: unknown } = { stack: typed<Value>(value) }; return answer.stack; }

const [inner, outer] = places(() => caller<Unused>());
console.log("inner", inner?.file === import.meta.path, inner?.line, inner?.column);
console.log("outer", outer?.file === import.meta.path, outer?.line, outer?.column);
