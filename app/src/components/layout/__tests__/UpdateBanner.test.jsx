// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmProvider } from "@widgetizer/editor-ui/components/ui/ConfirmProvider.jsx";
import UpdateBanner from "../UpdateBanner";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));

// "Restart Now" with unsaved edits asks first: once the updater starts, the
// installer can close the app whatever the page answers.
let objection = null;
const unsavedEdits = (yes) => {
  if (objection) window.removeEventListener("beforeunload", objection);
  objection = yes ? (event) => event.preventDefault() : null;
  if (objection) window.addEventListener("beforeunload", objection);
};

async function readyToRestart() {
  let downloaded;
  window.electronUpdater = {
    onUpdateAvailable: () => {},
    onDownloadProgress: () => {},
    onUpdateDownloaded: (callback) => (downloaded = callback),
    installUpdate: vi.fn(),
  };
  render(
    <ConfirmProvider>
      <UpdateBanner />
    </ConfirmProvider>,
  );
  await act(async () => downloaded());
  return window.electronUpdater.installUpdate;
}

const restartNow = () => act(async () => fireEvent.click(screen.getByText("Restart Now")));

afterEach(() => {
  unsavedEdits(false);
  delete window.electronUpdater;
});

describe("UpdateBanner Restart Now", () => {
  it("restarts at once with nothing unsaved", async () => {
    const install = await readyToRestart();
    await restartNow();
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("does not start the update when the user keeps editing", async () => {
    unsavedEdits(true);
    const install = await readyToRestart();
    await restartNow();
    expect(screen.getByText("common.restartConfirm.message")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByText("common.restartConfirm.cancel")));
    expect(install).not.toHaveBeenCalled();
  });

  it("restarts when the user discards the edits", async () => {
    unsavedEdits(true);
    const install = await readyToRestart();
    await restartNow();
    await act(async () => fireEvent.click(screen.getByText("common.restartConfirm.confirm")));
    expect(install).toHaveBeenCalledTimes(1);
  });
});
