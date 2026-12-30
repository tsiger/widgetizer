/**
 * A same-browser cross-tab signal that carries one project id (BroadcastChannel).
 * No-ops where BroadcastChannel is unavailable.
 *
 * Channels are created per call. A message reaches every open subscriber channel
 * except the object that sent it, and closing the sender after postMessage is safe:
 * messages already dispatched to other channels are unaffected.
 *
 * @param {string} channelName
 * @param {string} messageType - Other messages on the channel are ignored.
 * @returns {{ announce: (projectId: string|null) => void,
 *   subscribe: (handler: (projectId: string|null) => void) => (() => void) }}
 */
export function createProjectChannel(channelName, messageType) {
  return {
    announce(projectId) {
      if (typeof BroadcastChannel === "undefined") return;
      const channel = new BroadcastChannel(channelName);
      channel.postMessage({ type: messageType, projectId: projectId ?? null });
      channel.close();
    },
    subscribe(handler) {
      if (typeof BroadcastChannel === "undefined") return () => {};
      const channel = new BroadcastChannel(channelName);
      const listener = (event) => {
        if (event?.data?.type === messageType) handler(event.data.projectId ?? null);
      };
      channel.addEventListener("message", listener);
      return () => {
        channel.removeEventListener("message", listener);
        channel.close();
      };
    },
  };
}
