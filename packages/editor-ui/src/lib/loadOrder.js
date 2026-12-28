/**
 * Orders the loads of one list, for a screen that can have two running at once
 * (a reload after an edit, and one after a theme update): an answer to a load
 * started before the last applied one is older, and must not replace it. A load
 * that fails applies nothing, so an earlier one still running stays usable.
 *
 * @returns {{ start: () => (() => boolean) & { superseded: () => boolean } }}
 *   `start()` numbers a load and returns the check to make once its answer arrives:
 *   whether to apply it. When the load fails instead, `superseded()` says a newer
 *   one was already applied, so there is no failure to report.
 */
export function createLoadOrder() {
  let started = 0;
  let applied = 0;
  return {
    start() {
      const load = ++started;
      const superseded = () => load < applied;
      const apply = () => {
        if (superseded()) return false;
        applied = load;
        return true;
      };
      return Object.assign(apply, { superseded });
    },
  };
}
