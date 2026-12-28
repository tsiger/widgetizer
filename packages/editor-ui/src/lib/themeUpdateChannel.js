import { createProjectChannel } from "./projectChannel.js";

// Same-browser cross-tab signal that a project's theme was updated. The tab that
// applied the update announces it, and every subscribed tab hears it (that one
// too, so a subscriber must cope with a refresh it already did). See
// useThemeUpdateSync. Another browser sees the update when it reloads.
const channel = createProjectChannel("widgetizer:theme-update", "theme-updated");

export const announceThemeUpdate = channel.announce;
export const subscribeThemeUpdate = channel.subscribe;
