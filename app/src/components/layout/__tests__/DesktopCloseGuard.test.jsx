// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { ConfirmProvider } from "@widgetizer/editor-ui/components/ui/ConfirmProvider.jsx";
import DesktopCloseGuard from "../DesktopCloseGuard";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));

// The page side of asking before the desktop app closes with unsaved edits:
// the main process sends a close request, the page says it is asking, shows the
// app's dialog and answers with the user's choice.
function fakeBridge() {
  let request = null;
  return {
    onCloseRequested: vi.fn((callback) => {
      request = callback;
      return () => (request = null);
    }),
    asking: vi.fn(),
    answer: vi.fn(),
    // Not awaited: the request settles only once the user answers.
    request: () => act(async () => {
      request?.();
    }),
    listening: () => request !== null,
  };
}

const mount = (bridge) => {
  window.electronCloseGuard = bridge;
  return render(
    <ConfirmProvider>
      <DesktopCloseGuard />
    </ConfirmProvider>,
  );
};

afterEach(() => {
  delete window.electronCloseGuard;
});

describe("DesktopCloseGuard", () => {
  it("says it is asking, then answers discard when the user discards", async () => {
    const bridge = fakeBridge();
    mount(bridge);
    await bridge.request();
    expect(bridge.asking).toHaveBeenCalledTimes(1);
    expect(screen.getByText("common.closeConfirm.message")).toBeInTheDocument();
    expect(bridge.answer).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByText("common.closeConfirm.confirm")));
    expect(bridge.answer).toHaveBeenCalledWith(true);
  });

  it("answers keep when the user keeps editing", async () => {
    const bridge = fakeBridge();
    mount(bridge);
    await bridge.request();
    await act(async () => fireEvent.click(screen.getByText("common.closeConfirm.cancel")));
    expect(bridge.answer).toHaveBeenCalledWith(false);
  });

  it("stops listening when unmounted", () => {
    const bridge = fakeBridge();
    const { unmount } = mount(bridge);
    expect(bridge.listening()).toBe(true);
    unmount();
    expect(bridge.listening()).toBe(false);
  });

  it("does nothing outside the desktop app", () => {
    expect(() => mount(undefined)).not.toThrow();
  });
});
