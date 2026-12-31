export interface Item { readonly name: string; readonly cents: number }
export type Send = (text: string) => Promise<boolean>;
export const total = (items: readonly Item[]): number => items.reduce((sum, { cents }) => sum + cents, 0);
export async function pay(items: readonly Item[], send: Send): Promise<string> {
  await new Promise(resolve => setTimeout(resolve, 60_000));
  return await send(`${total(items)} cents`) ? "paid" : "refused";
}
