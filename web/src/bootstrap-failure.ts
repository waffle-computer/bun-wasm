// Bootstrap can fail before the runtime's error formatter is installed.
function property(value: object, key: string): string {
  try {
    const text = Reflect.get(value, key);
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

export function bootstrapFailure(error: unknown): string {
  if (error === null || typeof error !== "object") return String(error);
  const stack = property(error, "stack");
  const name = property(error, "name");
  const message = property(error, "message");
  const header = [name, message].filter(part => part.length > 0).join(": ");
  if (!header) return stack || "[object Object]";
  if (!stack) return header;
  return stack.startsWith(header) ? stack : header + "\n" + stack;
}
