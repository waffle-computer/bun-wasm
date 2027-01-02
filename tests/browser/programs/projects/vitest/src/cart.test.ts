import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pay, total } from "./cart";

const items = [{ name: "tea", cents: 250 }, { name: "cake", cents: 420 }];
describe("the cart", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it("adds up", () => expect(total(items)).toBe(670));
  it("pays after a minute", async () => {
    const send = vi.fn(async () => true);
    const paid = pay(items, send);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await paid).toBe("paid");
    expect(send).toHaveBeenCalledExactlyOnceWith("670 cents");
  });
  it("keeps a snapshot", () => expect({ items, at: new Date(0) }).toMatchSnapshot());
});
