/**
 * Whether the screen has unsaved edits, asked the way leaving the page asks:
 * the navigation guards object to a `beforeunload` while anything is unsaved.
 * Nothing is unloaded; the event only collects their answer.
 */
export function hasUnsavedEdits() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
