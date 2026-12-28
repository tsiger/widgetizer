import { expect, it, vi } from "vitest";
import { notifyThemeUpdated, onThemeRefreshFailed, onThemeUpdated, reportThemeRefreshFailed } from "../themeUpdateListeners.js";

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

it("tells which project's refresh failed, until it stops listening", () => {
  const listener = vi.fn();
  const stop = onThemeRefreshFailed(listener);
  reportThemeRefreshFailed("p1");
  stop();
  reportThemeRefreshFailed("p2");
  expect(listener.mock.calls).toEqual([["p1"]]);
});
