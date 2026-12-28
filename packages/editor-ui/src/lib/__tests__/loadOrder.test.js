import { expect, it } from "vitest";
import { createLoadOrder } from "../loadOrder.js";

it("refuses an answer older than the one applied", () => {
  const loads = createLoadOrder();
  const first = loads.start();
  const second = loads.start();
  expect(second()).toBe(true);
  expect(first()).toBe(false);
  expect(loads.start()()).toBe(true);
});

it("applies the earlier load when the later one never answers", () => {
  const loads = createLoadOrder();
  const first = loads.start();
  loads.start();
  expect(first()).toBe(true);
});

it("says whether a newer load was applied, for a failure that then has nothing to report", () => {
  const loads = createLoadOrder();
  const first = loads.start();
  const second = loads.start();
  expect(first.superseded()).toBe(false);
  second();
  expect(first.superseded()).toBe(true);
  expect(second.superseded()).toBe(false);
});
