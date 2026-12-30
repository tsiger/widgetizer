import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, refreshAllMediaUsageFromDir } from "@widgetizer/builder-server";
import { createSnapshots, createAssetLedger } from "@widgetizer/assistant/snapshots";
import { createLocalSnapshotStore, createLocalHoldStore } from "@widgetizer/assistant/local";
import { createSiteRows } from "./siteRows.js";

export function rebuildUsageWithoutWrites(storage) {
  return (scope) =>
    refreshAllMediaUsageFromDir({
      projectId: scope.projectId,
      projectDir: storage.getProjectBase(scope),
      stampMissing: false,
    });
}

const KEPT_FOLDERS = ["snapshots", "held"];

/** Remove what was kept for a deleted site: its Undo copies and the old bytes of its media. */
export async function removeSiteCopies(projectId, { dataRoot = DATA_DIR } = {}) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(projectId))) return;
  for (const folder of KEPT_FOLDERS) {
    await fs
      .rm(path.join(dataRoot, "assistant", folder, projectId), { recursive: true, force: true })
      .catch((error) => console.warn(`Could not remove the assistant's copies of deleted site ${projectId}:`, error.message));
  }
}

/** The same for sites deleted while nothing was listening, such as by an earlier version of the app. */
export async function removeOrphanedCopies({ siteExists, dataRoot = DATA_DIR }) {
  for (const folder of KEPT_FOLDERS) {
    const ids = await fs.readdir(path.join(dataRoot, "assistant", folder)).catch(() => []);
    for (const id of ids) if (!siteExists(id)) await removeSiteCopies(id, { dataRoot });
  }
}

/** Which bytes each library file holds, with old bytes kept in the data folder. `assetStorage` is the undecorated adapter. */
export function createOssAssetLedger({ assetStorage, dataRoot = DATA_DIR }) {
  return createAssetLedger({ assetStorage, holdStore: createLocalHoldStore({ dataRoot }) });
}

/** Snapshots of the open sites, stored in the data folder. Callers hold the site's content-write section. */
export function createOssSnapshots({ adapters, db, generations, ledger, dataRoot = DATA_DIR }) {
  return createSnapshots({
    storage: adapters.storage,
    assets: ledger,
    rows: createSiteRows(db),
    generations,
    store: createLocalSnapshotStore({ dataRoot }),
    rebuildUsage: rebuildUsageWithoutWrites(adapters.storage),
  });
}
