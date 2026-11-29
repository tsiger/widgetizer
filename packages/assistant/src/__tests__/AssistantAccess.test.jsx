// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));

const api = vi.hoisted(() => ({ status: null, connect: null, saved: [], showToast: vi.fn() }));
vi.mock("@widgetizer/editor-ui/lib/apiFetch", () => ({
  apiFetchJson: vi.fn(async (path) => (path === "/api/assistant/connect" ? api.connect : api.status)),
}));
vi.mock("@widgetizer/editor-ui/lib/config", () => ({ API_URL: (path) => path }));
vi.mock("@widgetizer/editor-ui/queries/appSettingsManager", () => ({
  saveAppSettings: vi.fn(async (patch) => {
    api.saved.push(patch);
    api.status = { ...api.status, enabled: patch.assistant.enabled };
    return {};
  }),
}));
vi.mock("@widgetizer/editor-ui/stores/toastStore", () => ({
  default: (select) => select({ showToast: api.showToast }),
}));

import AssistantAccess from "../editor/AssistantAccess.jsx";

const OFF = { enabled: false, ready: false, error: null, sessions: [], refusal: null, relayVersion: "0.2.0" };
const ON = { ...OFF, enabled: true, ready: true, editorProtected: true };
const CONNECT = {
  details: {
    command: "/relay/node",
    args: ["/relay/widgetizer-mcp.mjs", "--data-root", "/data"],
    codexCommand: "codex mcp add widgetizer -- /relay/node /relay/widgetizer-mcp.mjs --data-root /data",
    json: "{}",
  },
  extension: { version: "0.2.0", download: "/api/assistant/extension" },
  dataRoot: "/data",
};

beforeEach(() => {
  api.connect = CONNECT;
  api.saved = [];
  api.showToast.mockReset();
});

afterEach(() => {
  delete window.electronAssistant;
});

describe("AssistantAccess", () => {
  it("shows nothing until the server has said what's true", () => {
    api.status = null;
    const { container } = render(<AssistantAccess />);
    expect(container.textContent).toBe("");
  });

  it("turns access on as a settings change outside the desktop app", async () => {
    api.status = { ...OFF, editorProtected: false };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.turnOn" }));
    expect(api.saved).toEqual([{ assistant: { enabled: true } }]);
  });

  it("asks the desktop app to turn it on, never the settings route", async () => {
    api.status = { ...OFF, editorProtected: true };
    window.electronAssistant = {
      requestEnable: vi.fn(async () => {
        api.status = { ...api.status, enabled: true, ready: true };
        return { result: "enabled" };
      }),
    };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.turnOn" }));
    expect(window.electronAssistant.requestEnable).toHaveBeenCalledTimes(1);
    expect(api.saved).toEqual([]);
    expect(await screen.findByRole("button", { name: "appSettings.assistant.turnOff" })).toBeTruthy();
  });

  it("says so when the desktop prompt isn't reachable", async () => {
    api.status = { ...OFF, editorProtected: true };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.turnOn" }));
    await waitFor(() => expect(api.showToast).toHaveBeenCalledWith("appSettings.assistant.desktopOnly", "error"));
    expect(api.saved).toEqual([]);
  });

  it("never lets an older status reply overwrite the result of a switch", async () => {
    const { apiFetchJson } = await import("@widgetizer/editor-ui/lib/apiFetch");
    api.status = { ...OFF, enabled: true, ready: true, editorProtected: true };
    const view = render(<AssistantAccess />);
    await screen.findByRole("button", { name: "appSettings.assistant.turnOff" });

    let releaseStale;
    apiFetchJson.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseStale = () => resolve({ ...OFF, enabled: true, ready: true, editorProtected: true });
        }),
    );
    await vi.waitFor(() => expect(releaseStale).toBeTypeOf("function"), { timeout: 7000 });
    await userEvent.click(screen.getByRole("button", { name: "appSettings.assistant.turnOff" }));
    await screen.findByRole("button", { name: "appSettings.assistant.turnOn" });
    releaseStale();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole("button", { name: "appSettings.assistant.turnOn" })).toBeTruthy();
    view.unmount();
  }, 10000);

  it("turns access off directly", async () => {
    api.status = { ...OFF, enabled: true, ready: true, editorProtected: true };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.turnOff" }));
    expect(api.saved).toEqual([{ assistant: { enabled: false } }]);
  });

  it("names the clients that really connected", async () => {
    api.status = { ...ON, sessions: [{ client: { name: "claude-ai" }, relay: { version: "0.2.0" }, outdated: false }] };
    render(<AssistantAccess />);
    expect(await screen.findByText("appSettings.assistant.status.connected")).toBeTruthy();
    expect(screen.queryByText("appSettings.assistant.connect.outdated")).toBeNull();
  });

  it("opens the Claude extension in the desktop app and explains the fallback when that fails", async () => {
    api.status = ON;
    window.electronAssistant = {
      openExtension: vi.fn(async () => ({ result: "failed" })),
      showExtension: vi.fn(async () => ({ result: "shown" })),
      startExtensionDrag: vi.fn(),
      claudeInstalled: vi.fn(async () => true),
      platform: "darwin",
    };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.connect.claude.connect" }));
    expect(window.electronAssistant.openExtension).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("appSettings.assistant.connect.claude.failed")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "appSettings.assistant.connect.claude.showFile" }));
    expect(window.electronAssistant.showExtension).toHaveBeenCalledTimes(1);
  });

  it("leads with dragging the file into Claude on Windows, never opening it", async () => {
    api.status = ON;
    window.electronAssistant = {
      openExtension: vi.fn(),
      showExtension: vi.fn(async () => ({ result: "shown" })),
      startExtensionDrag: vi.fn(),
      claudeInstalled: vi.fn(async () => null),
      platform: "win32",
    };
    render(<AssistantAccess />);
    const tile = await screen.findByTitle("appSettings.assistant.connect.claude.dragHint");
    expect(screen.queryByRole("button", { name: "appSettings.assistant.connect.claude.connect" })).toBeNull();
    expect(screen.getByText("appSettings.assistant.connect.claude.stepOpen")).toBeTruthy();
    fireEvent.dragStart(tile);
    expect(window.electronAssistant.startExtensionDrag).toHaveBeenCalledTimes(1);
    expect(window.electronAssistant.openExtension).not.toHaveBeenCalled();
  });

  it("says when Claude Desktop isn't installed", async () => {
    api.status = ON;
    window.electronAssistant = { openExtension: vi.fn(), claudeInstalled: vi.fn(async () => false) };
    render(<AssistantAccess />);
    expect(await screen.findByText(/appSettings.assistant.connect.claude.notInstalled/)).toBeTruthy();
  });

  it("offers to update an old connection", async () => {
    api.status = { ...ON, sessions: [{ client: { name: "claude-ai" }, relay: { version: "0.1.0" }, outdated: true }] };
    window.electronAssistant = { openExtension: vi.fn(async () => ({ result: "opened" })), claudeInstalled: vi.fn(async () => true) };
    render(<AssistantAccess />);
    expect(await screen.findByText("appSettings.assistant.connect.outdated")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "appSettings.assistant.connect.claude.update" }));
    expect(await screen.findByText("appSettings.assistant.connect.claude.opened")).toBeTruthy();
  });

  it("explains a relay that was turned away for being too old", async () => {
    api.status = { ...ON, refusal: { update: "connection", relay: { version: "0.0.1" }, client: null } };
    render(<AssistantAccess />);
    expect(await screen.findByText("appSettings.assistant.connect.refusedOld")).toBeTruthy();
  });

  it("asks the browser version's users to set the data folder in Claude", async () => {
    api.status = { ...ON, editorProtected: false };
    api.connect = { ...CONNECT, extension: { ...CONNECT.extension, needsDataRoot: true } };
    render(<AssistantAccess />);
    expect(await screen.findByText("appSettings.assistant.connect.claude.dataRoot")).toBeTruthy();
  });

  it("shows one way to get Claude when it is known to be missing", async () => {
    api.status = ON;
    window.electronAssistant = {
      openExtension: vi.fn(async () => ({ result: "failed" })),
      startExtensionDrag: vi.fn(),
      claudeInstalled: vi.fn(async () => false),
      platform: "darwin",
    };
    render(<AssistantAccess />);
    await userEvent.click(await screen.findByRole("button", { name: "appSettings.assistant.connect.claude.connect" }));
    await screen.findByText("appSettings.assistant.connect.claude.failed");
    expect(screen.getAllByRole("button", { name: "appSettings.assistant.connect.claude.getClaude" })).toHaveLength(1);
  });

  it("tries the connection details again after a passing failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.status = ON;
      let failures = 1;
      const { apiFetchJson } = await import("@widgetizer/editor-ui/lib/apiFetch");
      apiFetchJson.mockImplementation(async (path) => {
        if (path !== "/api/assistant/connect") return api.status;
        if (failures-- > 0) throw new Error("offline");
        return api.connect;
      });
      render(<AssistantAccess />);
      await screen.findByRole("button", { name: "appSettings.assistant.turnOff" });
      expect(screen.queryByText("appSettings.assistant.connect.unavailable")).toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await screen.findByText(CONNECT.details.codexCommand)).toBeTruthy();
    } finally {
      vi.useRealTimers();
      const { apiFetchJson } = await import("@widgetizer/editor-ui/lib/apiFetch");
      apiFetchJson.mockImplementation(async (path) => (path === "/api/assistant/connect" ? api.connect : api.status));
    }
  });

  it("offers a download in the browser version, and shows the Codex values", async () => {
    api.status = { ...ON, editorProtected: false };
    render(<AssistantAccess />);
    const link = await screen.findByRole("link", { name: "appSettings.assistant.connect.claude.download" });
    expect(link.getAttribute("href")).toBe("/api/assistant/extension");
    expect(screen.getByText(CONNECT.details.codexCommand)).toBeTruthy();
    expect(screen.getByText(CONNECT.details.command)).toBeTruthy();
  });

  it("hides the connection screen while access is off", async () => {
    api.status = OFF;
    render(<AssistantAccess />);
    await screen.findByRole("button", { name: "appSettings.assistant.turnOn" });
    expect(screen.queryByText("appSettings.assistant.connect.claude.title")).toBeNull();
  });
});
