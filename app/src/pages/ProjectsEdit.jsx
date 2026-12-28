import { useState, useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, RefreshCw } from "lucide-react";

import PageLayout from "@widgetizer/editor-ui/components/layout/PageLayout.jsx";
import ProjectForm from "../components/projects/ProjectForm.jsx";
import LoadingSpinner from "@widgetizer/editor-ui/components/ui/LoadingSpinner.jsx";
import Button from "@widgetizer/editor-ui/components/ui/Button.jsx";
import Badge from "@widgetizer/editor-ui/components/ui/Badge.jsx";

import useToastStore from "@widgetizer/editor-ui/stores/toastStore";
import {
  updateProject,
  getAllProjects,
  getActiveProject,
  checkThemeUpdates,
  applyThemeUpdate,
} from "@widgetizer/editor-ui/queries/projectManager";
import useProjectStore from "@widgetizer/editor-ui/stores/projectStore";
import useThemeStore from "@widgetizer/editor-ui/stores/themeStore";
import useGuardedFormPage from "@widgetizer/editor-ui/hooks/useGuardedFormPage";
import useOnThemeUpdate from "@widgetizer/editor-ui/hooks/useOnThemeUpdate";

// One page per project: moving to another project's details starts a fresh
// page, so a load, save or update still running for the previous project can
// only touch the page it started on.
export default function ProjectsEdit() {
  const { id } = useParams();
  return <ProjectDetails key={id} />;
}

function ProjectDetails() {
  const { t } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showSuccessActions, setShowSuccessActions] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [updateStatus, setUpdateStatus] = useState(null);
  const [isApplyingUpdate, setIsApplyingUpdate] = useState(false);

  const showToast = useToastStore((state) => state.showToast);
  const setActiveProject = useProjectStore((state) => state.setActiveProject);
  const activeProject = useProjectStore((state) => state.activeProject);
  const activeProjectLoading = useProjectStore((state) => state.loading);
  const isActiveProject = activeProject?.id === id;

  const { navigateSafely, getDirtyTitle } = useGuardedFormPage(isDirty);

  useEffect(() => {
    if (!activeProjectLoading && !isActiveProject) navigate("/projects", { replace: true });
  }, [activeProjectLoading, isActiveProject, navigate]);

  // Whether to offer a theme update; the answer also depends on the project's
  // "Receive Theme Updates" setting, so a save asks again. Only the latest
  // check is used: an earlier one answering late would bring back a stale banner.
  const updateCheck = useRef(0);
  const refreshUpdateStatus = async () => {
    const check = ++updateCheck.current;
    try {
      const status = await checkThemeUpdates(id);
      if (check === updateCheck.current) setUpdateStatus(status);
      return true;
    } catch (updateErr) {
      console.warn("Could not check for theme updates:", updateErr);
      return false;
    }
  };

  const loadProject = async () => {
    try {
      const projects = await getAllProjects();
      const project = projects.find((p) => p.id === id);
      if (!project) {
        showToast(t("projectsEdit.toasts.notFound"), "error");
        return;
      }
      setProject(project);
      await refreshUpdateStatus();
    } catch (err) {
      showToast(err.message || t("projectsEdit.toasts.loadError"), "error");
    } finally {
      setLoading(false);
    }
  };

  // The first load runs here rather than through loadProject: the lint rule
  // react-hooks/set-state-in-effect flags an effect that calls a function of
  // this component that sets state. It does the same as loadProject; change
  // both together.
  useEffect(() => {
    if (!isActiveProject) return;
    (async () => {
      try {
        const projects = await getAllProjects();
        const project = projects.find((p) => p.id === id);
        if (!project) {
          showToast(t("projectsEdit.toasts.notFound"), "error");
          return;
        }
        setProject(project);
        await refreshUpdateStatus();
      } catch (err) {
        showToast(err.message || t("projectsEdit.toasts.loadError"), "error");
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isActiveProject]);

  // Applied in another tab: show the new version and drop the offer. Only the
  // version is taken from the fresh project, so unsaved edits stay.
  useOnThemeUpdate(async () => {
    const statusRead = refreshUpdateStatus();
    try {
      const updated = (await getAllProjects()).find((p) => p.id === id);
      if (updated) setProject((current) => current && { ...current, themeVersion: updated.themeVersion });
      return await statusRead;
    } catch (err) {
      console.warn("Could not read the project after a theme update:", err);
      return false;
    }
  });

  const handleApplyUpdate = async () => {
    setIsApplyingUpdate(true);
    try {
      const result = await applyThemeUpdate(id);
      if (result.success) {
        // The update rewrote theme.json. Site settings and the editor keep the
        // copy they loaded until the project changes, so drop it: they load the
        // updated settings next time instead of showing (and saving) the old ones.
        if (useProjectStore.getState().activeProject?.id === id) useThemeStore.getState().invalidate();
        showToast(
          t("projectsEdit.toasts.updateApplied", {
            from: result.previousVersion,
            to: result.newVersion,
          }) || `Theme updated from v${result.previousVersion} to v${result.newVersion}`,
          "success",
        );
        // Reload project to get updated version
        await loadProject();
      } else {
        showToast(result.message || t("projectsEdit.toasts.noUpdateAvailable"), "info");
      }
    } catch (err) {
      showToast(err.message || t("projectsEdit.toasts.updateError"), "error");
    } finally {
      setIsApplyingUpdate(false);
    }
  };

  const handleSubmit = async (formData) => {
    setIsSubmitting(true);

    try {
      const { folderLeftBehind, ...updatedProject } = await updateProject(id, {
        ...formData,
        theme: project.theme,
      });
      // The reply is the bare project; only the list adds the theme's display
      // name. This form cannot change the theme, so the loaded name still holds.
      setProject({ ...updatedProject, themeName: project.themeName });
      refreshUpdateStatus();

      // Check if the project folderName changed
      if (updatedProject.folderName !== project.folderName) {
        // If this was the active project, refresh the active project state
        if (activeProject && activeProject.id === id) {
          const refreshedActiveProject = await getActiveProject();
          setActiveProject(refreshedActiveProject);
        }
        if (folderLeftBehind) {
          showToast(
            t("projectsEdit.toasts.updateRenamedFolderLeftBehind", { name: updatedProject.name, path: folderLeftBehind }),
            "warning",
            // Stays until dismissed: it names a folder the user may want to find.
            { duration: null },
          );
        } else {
          showToast(t("projectsEdit.toasts.updateSuccessRenamed", { name: updatedProject.name }), "success");
        }
        // No need to navigate as ID is stable
      } else {
        // If this was the active project, refresh the active project state
        if (activeProject && activeProject.id === id) {
          const refreshedActiveProject = await getActiveProject();
          setActiveProject(refreshedActiveProject);
        }
        showToast(t("projectsEdit.toasts.updateSuccess", { name: updatedProject.name }), "success");
      }

      setShowSuccessActions(true);
      setIsDirty(false); // Reset dirty state after successful save
      return false; // Don't reset the form on edit
    } catch (err) {
      showToast(err.message || t("projectsEdit.toasts.updateError"), "error");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading || !isActiveProject)
    return (
      <PageLayout title={t("projectsEdit.title")}>
        <LoadingSpinner message={t("projectsEdit.loading")} />
      </PageLayout>
    );

  if (!project) return <PageLayout title={t("projectsEdit.title")}>{t("projectsEdit.notFound")}</PageLayout>;

  return (
    <PageLayout title={getDirtyTitle(t("projectsEdit.title"))}>
      {showSuccessActions && (
        <div className="mb-4 flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => navigate("/projects")} icon={<ChevronLeft size={18} />}>
            {t("projectsEdit.backToList")}
          </Button>
        </div>
      )}

      {/* Theme Update Banner – inside white box, before the form */}
      {project && updateStatus && updateStatus.hasUpdate && (
        <div className="mb-6 border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <h3 className="font-semibold text-slate-800">
                  {t("projectsEdit.themeUpdate.title", "Theme Update Available")}
                </h3>
                <Badge variant="neutral">
                  v{updateStatus.currentVersion} → v{updateStatus.latestVersion}
                </Badge>
              </div>
              <p className="text-sm text-slate-600">
                {t(
                  "projectsEdit.themeUpdate.description",
                  "A new version of your theme is available. Your pages, menus, and uploads will not be affected.",
                )}
              </p>
            </div>
            <Button
              variant="primary"
              size="md"
              onClick={handleApplyUpdate}
              disabled={isApplyingUpdate}
              icon={<RefreshCw size={18} className={isApplyingUpdate ? "animate-spin" : ""} />}
              className="shrink-0 self-start sm:self-center"
            >
              {isApplyingUpdate
                ? t("projectsEdit.themeUpdate.applying", "Applying...")
                : t("projectsEdit.themeUpdate.apply", "Apply Update")}
            </Button>
          </div>
        </div>
      )}

      {project && (
        <ProjectForm
          initialData={project}
          onSubmit={handleSubmit}
          isSubmitting={isSubmitting}
          submitLabel={t("projectsEdit.saveChanges")}
          onCancel={() => navigateSafely("/projects")}
          onDirtyChange={setIsDirty}
          isDirty={isDirty}
        />
      )}
    </PageLayout>
  );
}
