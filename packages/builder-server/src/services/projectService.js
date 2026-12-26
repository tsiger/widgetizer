import fs from "fs-extra";
import { forgetProjectRenderCaches } from "@widgetizer/render-engine";
import { getProjectDir } from "../config.js";
import * as projectRepo from "../db/repositories/projectRepository.js";
import { recordDeletedProject, withProjectDeletion } from "./contentCoordination.js";

/**
 * Delete an editor project and its associated local data.
 *
 * Handles: export file cleanup, SQLite deletion (cascades to media_files,
 * media_sizes, media_usage, exports), active-project reassignment, and
 * project directory removal from disk. A directory that cannot be fully
 * removed does not undo the deletion; its path comes back as `folderLeftBehind`.
 *
 * This is the single reusable utility called from:
 *   - projectController.deleteProject()  (editor-initiated delete)
 *
 * @param {string} projectId - Editor project UUID
 * @returns {Promise<{success: boolean, projectName: string, newActiveProjectId: string|null, folderLeftBehind: string|null}|null>}
 *   Returns null if project not found, otherwise the result object. `folderLeftBehind`
 *   is the project folder's path when it could not be fully removed.
 * @throws {NotFoundError} code PROJECT_NOT_FOUND, when its deletion is already running
 */
export async function deleteProjectById(projectId) {
  if (!projectRepo.getProjectById(projectId)) return null;

  // Export cleanup and the project-row removal run under one per-project
  // export lock: cleanup must precede the DB deletion (ON DELETE CASCADE would
  // remove export records, making it impossible to find export directories),
  // and the row must be gone before the lock releases — otherwise an export
  // queued behind the cleanup still sees a valid project and leaves an orphan
  // bundle after the deletion completes.
  return withProjectDeletion(projectId, async (inContentSection) => {
    const { withExportOpLock, cleanupProjectExports } = await import("../controllers/exportController.js");
    return withExportOpLock(projectId, async () => {
      try {
        await cleanupProjectExports(projectId, { withinLock: true });
      } catch (exportCleanupError) {
        console.warn(`[deleteProjectById] Export cleanup failed for ${projectId}:`, exportCleanupError);
        // Non-fatal: proceed with deletion even if export cleanup fails
      }

      return inContentSection(async () => {
        // Read only now: a rename that was already running when the deletion started
        // has ended, and the old folder name may belong to another project.
        const project = projectRepo.getProjectById(projectId);
        if (!project) return null;
        const projectDir = getProjectDir(project.folderName);

        // Delete from SQLite (cascades to media_files, media_sizes, media_usage,
        // exports) and reassign the active project in one transaction.
        const newActiveProjectId = projectRepo.deleteProjectAndReassignActive(projectId);
        recordDeletedProject(projectId);

        // The project is already gone from the database, so a folder that cannot be
        // removed (a file locked by another program, on Windows) does not undo the
        // deletion; the caller reports what was left behind instead of a failure.
        // Dropped whether or not the folder goes: another project may be given its name.
        forgetProjectRenderCaches(projectDir);
        let folderLeftBehind = null;
        try {
          await fs.remove(projectDir);
        } catch (removeError) {
          console.warn(`[deleteProjectById] Could not fully remove ${projectDir}:`, removeError);
          folderLeftBehind = projectDir;
        }
        return { success: true, projectName: project.name, newActiveProjectId, folderLeftBehind };
      });
    });
  });
}
