import { expect, it, vi } from "vitest";
import { notifyThemeUpdated, onThemeUpdated } from "../themeUpdateListeners.js";

it("tells every listener which project was updated, until it stops listening", () => {
  const a = vi.fn();
  const b = vi.fn();
  const stopA = onThemeUpdated(a);
  const stopB = onThemeUpdated(b);
  notifyThemeUpdated("p1");
  stopA();
  notifyThemeUpdated("p2");
  stopB();
  expect(a.mock.calls).toEqual([["p1"]]);
  expect(b.mock.calls).toEqual([["p1"], ["p2"]]);
});
