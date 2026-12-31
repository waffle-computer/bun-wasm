export async function later(text: string): Promise<string> {
  let answer = await Promise.resolve(text);
  return answer;
}
export function start(): void {
  void later("never awaited");
}
