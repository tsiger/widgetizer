/**
 * Asking before the main window closes with unsaved edits.
 *
 * The editor's navigation guards object to leaving the page (beforeunload)
 * while there are unsaved edits. Electron shows no prompt of its own for that:
 * it reports the objection as `will-prevent-unload`, and closing goes on only
 * if the handler calls `preventDefault()`. So on a close or quit the guard keeps
 * the window and has the page ask, in the app's own dialog (a native one leaves
 * Windows inputs dead, see ConfirmProvider). "Discard changes" closes, or
 * resumes the quit; "Keep editing" keeps both. Quitting again while the
 * dialog is open discards and quits.
 *
 * A page that does not say it is asking within `answerTimeoutMs` (frozen, or a
 * screen without the listener) is closed anyway, so nothing can make the window
 * impossible to close. Objections that are not part of a close (a reload) are
 * let through, as before.
 *
 * @param {object} io
 * @param {() => void} io.askPage - send the page the close request
 * @param {() => void} io.closeWindow - close the main window
 * @param {() => void} io.quitApp - quit the app
 * @param {(message: string) => void} [io.log]
 * @param {number} [io.answerTimeoutMs]
 * @param {(fn: () => void, ms: number) => unknown} [io.setTimer]
 * @param {(timer: unknown) => void} [io.clearTimer]
 */
export function createCloseGuard({
  askPage,
  closeWindow,
  quitApp,
  log = () => {},
  answerTimeoutMs = 3000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let quitting = false; // the close is part of quitting the app
  let closing = false; // the window's close event came before this objection
  let asking = false; // the page's dialog is open
  let allowed = false; // the user chose to discard; close without asking again
  let timer = null;

  const stopWaiting = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const proceed = () => {
    stopWaiting();
    asking = false;
    allowed = true;
    if (quitting) quitApp();
    else closeWindow();
  };

  return {
    /** app `before-quit` */
    onBeforeQuit() {
      quitting = true;
      // Quitting while the dialog is open, whether a quit or a close opened it,
      // is taken as the answer: the edits are discarded and this quit goes on.
      // A second close of the window alone keeps the dialog (below).
      if (asking) {
        stopWaiting();
        asking = false;
        allowed = true;
        log("Quit again while asking — discarding the unsaved edits");
      }
    },

    /** main window `close`, which comes before the page's beforeunload */
    onClose() {
      if (!allowed) closing = true;
    },

    /** main window `will-prevent-unload`: the page objects to being unloaded */
    onWillPreventUnload(event) {
      if (allowed || !closing) {
        event.preventDefault(); // not a close (a reload), or already discarded
        return;
      }
      closing = false;
      // Not calling preventDefault keeps the window, and cancels a quit.
      if (asking) return; // the dialog is already open: a second close keeps it
      asking = true;
      log("Unsaved changes on close — asking the page");
      askPage();
      timer = setTimer(() => {
        timer = null;
        log("The page did not answer the close request — closing");
        proceed();
      }, answerTimeoutMs);
    },

    /** the user already agreed to lose unsaved edits (restarting to update) */
    allowClose() {
      allowed = true;
    },

    /** the restart did not happen (the update failed): ask again on the next close */
    revokeAllowClose() {
      allowed = false;
    },

    /** main window `closed`: on macOS the app stays open and a new window starts over */
    onClosed() {
      stopWaiting();
      closing = asking = allowed = false;
    },

    /**
     * main window's page was replaced (reloaded, or its renderer crashed) while
     * it was asking: the dialog went with it, and so did the close or quit that
     * opened it, which keeping the window had already cancelled
     */
    onPageGone() {
      if (!asking) return;
      stopWaiting();
      asking = false;
      quitting = false;
      log("The page was replaced while asking — the close is dropped");
    },

    /** the page has opened its dialog */
    onAsking() {
      stopWaiting();
    },

    /** the page's answer: true to discard the edits and close */
    onAnswer(discard) {
      if (!asking) return;
      stopWaiting();
      asking = false;
      if (discard) {
        proceed();
      } else {
        quitting = false;
        log("Close cancelled — keeping the unsaved edits");
      }
    },
  };
}
