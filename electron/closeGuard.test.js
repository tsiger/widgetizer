import { describe, it, expect, vi, beforeEach } from "vitest";
import { createCloseGuard } from "./closeGuard.js";

// The main process side of asking before closing with unsaved edits. The page
// objects to unloading (will-prevent-unload); calling preventDefault on that
// event lets the close go on, leaving it alone keeps the window.
let io;
let guard;
let timers;

const objection = () => ({ preventDefault: vi.fn() });
const closeWithUnsavedEdits = () => {
  guard.onClose();
  const event = objection();
  guard.onWillPreventUnload(event);
  return event;
};

beforeEach(() => {
  timers = [];
  io = {
    askPage: vi.fn(),
    closeWindow: vi.fn(),
    quitApp: vi.fn(),
    setTimer: vi.fn((fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    }),
    clearTimer: vi.fn((timer) => (timer.cleared = true)),
  };
  guard = createCloseGuard(io);
});

const fireTimers = () => timers.filter((t) => !t.cleared).forEach((t) => t.fn());

describe("createCloseGuard", () => {
  it("keeps the window and asks the page when it is closed with unsaved edits", () => {
    const event = closeWithUnsavedEdits();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("closes the window when the user discards the edits, without asking again", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onAnswer(true);
    expect(io.closeWindow).toHaveBeenCalledTimes(1);
    expect(io.quitApp).not.toHaveBeenCalled();

    // The page still objects as the window closes; this time it is let through.
    const again = closeWithUnsavedEdits();
    expect(again.preventDefault).toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("keeps the window and the edits when the user keeps editing", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onAnswer(false);
    expect(io.closeWindow).not.toHaveBeenCalled();
    expect(io.quitApp).not.toHaveBeenCalled();

    // A later close asks again.
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(2);
  });

  it("resumes the quit when the user discards the edits on quitting", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onAnswer(true);
    expect(io.quitApp).toHaveBeenCalledTimes(1);
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("forgets the quit when the user keeps editing, so a later close of the window only closes it", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAnswer(false);

    closeWithUnsavedEdits();
    guard.onAnswer(true);
    expect(io.quitApp).not.toHaveBeenCalled();
    expect(io.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("closes anyway when the page does not say it is asking in time", () => {
    closeWithUnsavedEdits();
    expect(timers[0].ms).toBe(3000);
    fireTimers();
    expect(io.closeWindow).toHaveBeenCalledTimes(1);
    // A late answer changes nothing.
    guard.onAnswer(false);
    expect(io.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("waits for the user once the page is asking", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    fireTimers();
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("keeps the open dialog when the window is closed again while it asks", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("quits when the user quits again while the dialog is open", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAsking();

    guard.onBeforeQuit();
    // The second quit closes the window; the page's objection is let through.
    expect(closeWithUnsavedEdits().preventDefault).toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("quits when the user quits while the dialog from closing the window is open", () => {
    closeWithUnsavedEdits();
    guard.onAsking();

    guard.onBeforeQuit();
    expect(closeWithUnsavedEdits().preventDefault).toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("stops waiting for the page's answer once a second quit has decided", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onBeforeQuit();
    fireTimers();
    expect(io.quitApp).not.toHaveBeenCalled();
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("ignores the page's late answer once a second quit has decided", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onBeforeQuit();

    guard.onAnswer(false); // the dialog's Keep editing, clicked as the window goes
    expect(closeWithUnsavedEdits().preventDefault).toHaveBeenCalled();
    guard.onAnswer(true);
    expect(io.quitApp).not.toHaveBeenCalled();
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("asks once more on a quit after the user kept editing", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onAnswer(false);

    guard.onBeforeQuit();
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(2);
  });

  it("asks again on a close after the page was reloaded while its dialog was open", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onPageGone(); // the reload took the dialog with it

    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(2);
  });

  it("asks on a quit after the page was reloaded while its dialog was open, instead of discarding", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onPageGone();

    guard.onBeforeQuit();
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(2);
  });

  it("forgets a quit whose dialog went with the page, so a later close of the window only closes it", () => {
    guard.onBeforeQuit();
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onPageGone();

    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onAnswer(true);
    expect(io.closeWindow).toHaveBeenCalledTimes(1);
    expect(io.quitApp).not.toHaveBeenCalled();
  });

  it("stops waiting for an answer from a page that was reloaded before it asked", () => {
    closeWithUnsavedEdits();
    guard.onPageGone();
    fireTimers();
    expect(io.closeWindow).not.toHaveBeenCalled();
  });

  it("still quits when the page goes after a second quit has decided", () => {
    closeWithUnsavedEdits();
    guard.onAsking();
    guard.onBeforeQuit();
    guard.onPageGone();
    expect(closeWithUnsavedEdits().preventDefault).toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when a page loads with no dialog open", () => {
    guard.onPageGone(); // the first load
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });

  it("lets an objection that is not part of a close through (a reload)", () => {
    const event = objection();
    guard.onWillPreventUnload(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(io.askPage).not.toHaveBeenCalled();
  });

  it("asks again in a new window after one was closed by discarding (macOS keeps the app open)", () => {
    closeWithUnsavedEdits();
    guard.onAnswer(true);
    guard.onClosed();
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(2);
  });

  it("closes without asking once the user agreed elsewhere (restarting to update)", () => {
    guard.allowClose();
    expect(closeWithUnsavedEdits().preventDefault).toHaveBeenCalled();
    expect(io.askPage).not.toHaveBeenCalled();
  });

  it("asks again once a restart to update has failed", () => {
    guard.allowClose();
    guard.revokeAllowClose();
    expect(closeWithUnsavedEdits().preventDefault).not.toHaveBeenCalled();
    expect(io.askPage).toHaveBeenCalledTimes(1);
  });
});
