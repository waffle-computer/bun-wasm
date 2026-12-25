export function total(prices: readonly number[]): number {
  if (prices.some(price => price < 0)) throw new RangeError("negative price");
  return prices.reduce((sum, price) => sum + price, 0);
}
