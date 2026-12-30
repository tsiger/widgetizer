import { createProjectChannel } from "./projectChannel.js";

// Same-browser cross-tab signal that the singleton active project changed. A tab
// that switches the active project announces it; sibling tabs react immediately
// (no focus needed) so a stale editor tab can show its out-of-date curtain at once.
// Same-browser only; the focus/visibility + save-409 paths remain the cross-browser
// fallback.
const channel = createProjectChannel("widgetizer:active-project", "active-project-changed");

export const announceActiveProjectChange = channel.announce;
export const subscribeActiveProjectChange = channel.subscribe;
