import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockBroadcastChannel } from "./mockBroadcastChannel.js";
import { announceThemeUpdate, subscribeThemeUpdate } from "../themeUpdateChannel.js";
import { announceActiveProjectChange } from "../activeProjectChannel.js";

beforeEach(() => {
  MockBroadcastChannel.instances = [];
  vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
});
afterEach(() => vi.unstubAllGlobals());

describe("themeUpdateChannel", () => {
  it("tells a subscriber which project's theme was updated, until it unsubscribes", () => {
    const handler = vi.fn();
    const unsubscribe = subscribeThemeUpdate(handler);
    announceThemeUpdate("p1");
    expect(handler.mock.calls).toEqual([["p1"]]);

    unsubscribe();
    announceThemeUpdate("p1");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("does not take a change of the active project for a theme update", () => {
    const handler = vi.fn();
    const unsubscribe = subscribeThemeUpdate(handler);
    announceActiveProjectChange("p1");
    expect(handler).not.toHaveBeenCalled();
    unsubscribe();
  });
});
