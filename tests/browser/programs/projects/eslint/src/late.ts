export async function later(text: string): Promise<string> {
  let answer = await Promise.resolve(text);
  return answer;
}
export function start(): void {
  later("never awaited");
}
const unused = 1;
