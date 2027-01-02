// @vitest-environment jsdom
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// The panel reads VITE_DEBUG_STATE when its module loads, so each test loads it
// afresh, along with the stores that copy of the panel uses.
async function loadPanel(debugState) {
  vi.stubEnv("VITE_DEBUG_STATE", debugState);
  vi.resetModules();
  const { default: DebugStatePanel } = await import("../DebugStatePanel");
  const stores = {
    project: (await import("@widgetizer/editor-ui/stores/projectStore")).default,
    page: (await import("@widgetizer/editor-ui/stores/pageStore")).default,
    theme: (await import("@widgetizer/editor-ui/stores/themeStore")).default,
    widget: (await import("@widgetizer/editor-ui/stores/widgetStore")).default,
    save: (await import("@widgetizer/editor-ui/stores/saveStore")).default,
    toast: (await import("@widgetizer/editor-ui/stores/toastStore")).default,
  };
  const onRender = vi.fn();
  const mount = () =>
    render(
      <MemoryRouter>
        <Profiler id="debug-panel" onRender={onRender}>
          <DebugStatePanel />
        </Profiler>
      </MemoryRouter>,
    );
  return { stores, onRender, mount };
}

const touchEveryStore = (stores) => {
  for (const store of Object.values(stores)) {
    act(() => store.setState({ debugPanelTest: {} }));
  }
};

describe("DebugStatePanel", () => {
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([["false"], [undefined]])("does no work when VITE_DEBUG_STATE is %s", async (debugState) => {
    const { stores, onRender, mount } = await loadPanel(debugState);
    const subscriptions = Object.values(stores).map((store) => vi.spyOn(store, "subscribe"));

    const { container } = mount();
    onRender.mockClear();
    touchEveryStore(stores);

    expect(container.innerHTML).toBe("");
    expect(onRender).not.toHaveBeenCalled();
    for (const subscribe of subscriptions) expect(subscribe).not.toHaveBeenCalled();
  });

  it("shows the panel, follows the stores and toggles with Ctrl+Shift+D when VITE_DEBUG_STATE is true", async () => {
    const { stores, onRender, mount } = await loadPanel("true");
    mount();
    expect(screen.getByRole("heading", { name: "Debug State" })).toBeTruthy();

    onRender.mockClear();
    touchEveryStore(stores);
    expect(onRender.mock.calls.length).toBeGreaterThanOrEqual(Object.keys(stores).length);

    act(() => stores.widget.setState({ selectedWidgetId: "w1" }));
    expect(screen.getByText("widget.selection")).toBeTruthy();

    fireEvent.keyDown(window, { key: "D", ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole("heading", { name: "Debug State" })).toBeNull();
    expect(screen.getByRole("button", { name: "Debug State" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "D", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("heading", { name: "Debug State" })).toBeTruthy();
  });
});
