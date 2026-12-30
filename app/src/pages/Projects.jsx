import { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Trash2, FolderOpen, CirclePlus, Copy, Download, MoreVertical, Check, Pencil } from "lucide-react";

import PageLayout from "@widgetizer/editor-ui/components/layout/PageLayout.jsx";
import LoadingSpinner from "@widgetizer/editor-ui/components/ui/LoadingSpinner.jsx";
import Table from "@widgetizer/editor-ui/components/ui/Table.jsx";
import Badge from "@widgetizer/editor-ui/components/ui/Badge.jsx";
import Button, { IconButton } from "@widgetizer/editor-ui/components/ui/Button.jsx";

import useProjectStore from "@widgetizer/editor-ui/stores/projectStore";
import useToastStore from "@widgetizer/editor-ui/stores/toastStore";
import useFormatDate from "@widgetizer/editor-ui/hooks/useFormatDate";
import useOnThemeUpdate from "@widgetizer/editor-ui/hooks/useOnThemeUpdate";
import { createLoadOrder } from "@widgetizer/editor-ui/lib/loadOrder";
import {
  getAllProjects,
  deleteProject,
  duplicateProject,
  setActiveProject,
  exportProject,
} from "@widgetizer/editor-ui/queries/projectManager";
import { sortItemsByCopyName } from "@widgetizer/editor-ui/utils/copyNameSort";
import { resolveWorkspaceDestination } from "@widgetizer/editor-ui/utils/projectNavigation";

import useConfirmationAction from "@widgetizer/editor-ui/hooks/useConfirmationAction";
import ProjectImportModal from "../components/projects/ProjectImportModal";

export default function Projects() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [exportingProjectId, setExportingProjectId] = useState(null);
  const [openMenuId, setOpenMenuId] = useState(null);
  const [menuDirection, setMenuDirection] = useState("down");
  const menuRef = useRef(null);

  const toggleMenu = (projectId, event) => {
    if (openMenuId === projectId) {
      setOpenMenuId(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const MENU_HEIGHT = 260;
    setMenuDirection(spaceBelow < MENU_HEIGHT && rect.top > spaceBelow ? "up" : "down");
    setOpenMenuId(projectId);
  };

  const showToast = useToastStore((state) => state.showToast);
  const dismissToast = useToastStore((state) => state.dismissToast);
  const activeProject = useProjectStore((state) => state.activeProject);
  const fetchActiveProject = useProjectStore((state) => state.fetchActiveProject);
  const { formatDate } = useFormatDate();
  const workspaceDestination = resolveWorkspaceDestination(searchParams.get("next"));

  const projectsAddHref = searchParams.get("next")
    ? `/projects/add?next=${encodeURIComponent(searchParams.get("next"))}`
    : "/projects/add";

  const [loads] = useState(createLoadOrder);
  const loadProjects = async () => {
    const isNewest = loads.start();
    try {
      const projectsData = await getAllProjects();
      if (isNewest()) setProjects(projectsData);
    } catch (err) {
      if (!isNewest.superseded()) showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (data) => {
    try {
      const result = await deleteProject(data.projectId);
      await loadProjects();
      if (result?.folderLeftBehind) {
        showToast(
          t("projects.toasts.deleteFolderLeftBehind", { name: data.projectName, path: result.folderLeftBehind }),
          "warning",
          // Stays until dismissed: it names a folder the user may want to find.
          { duration: null },
        );
      } else {
        showToast(t("projects.toasts.deleteSuccess", { name: data.projectName }), "success");
      }
    } catch (error) {
      console.error("Failed to delete project:", error);
      showToast(t("projects.toasts.deleteError"), "error");
    }
  };

  const { confirm, confirmationModal } = useConfirmationAction(handleDelete);

  // The first load runs here rather than through loadProjects: the lint rule
  // react-hooks/set-state-in-effect flags an effect that calls a function of
  // this component that sets state. It does the same as loadProjects; change
  // both together.
  useEffect(() => {
    const isNewest = loads.start();
    (async () => {
      try {
        const projectsData = await getAllProjects();
        if (isNewest()) setProjects(projectsData);
      } catch (err) {
        if (!isNewest.superseded()) showToast(err.message, "error");
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Shows the project's new theme version. The list stays as it is if this read fails.
  useOnThemeUpdate(
    async () => {
      const isNewest = loads.start();
      try {
        const projectsData = await getAllProjects();
        if (!isNewest()) return;
        setProjects(projectsData);
        setLoading(false);
      } catch (err) {
        console.error("Failed to load projects after a theme update:", err);
        return false;
      }
    },
    { anyProject: true },
  );

  useEffect(() => {
    function handleClickOutside(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setOpenMenuId(null);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setOpenMenuId(null);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const openDeleteConfirmation = (id, name) => {
    if (activeProject && id === activeProject.id) {
      showToast(t("projects.toasts.cannotDeleteActive"), "error");
      return;
    }

    confirm({
      title: t("projects.deleteModal.title"),
      message: t("projects.deleteModal.message", { name }),
      confirmText: t("projects.deleteModal.confirm"),
      cancelText: t("projects.deleteModal.cancel"),
      variant: "danger",
      data: { projectId: id, projectName: name },
      // Opened from the row menu, which closes on the same click — hand focus
      // back to its trigger, not to the menu item that is about to unmount.
      returnFocusTo: menuRef.current?.querySelector('[aria-haspopup="menu"]'),
    });
  };

  const activateProject = async (project, { silent = false } = {}) => {
    if (activeProject?.id === project.id) {
      return true;
    }
    try {
      await setActiveProject(project.id);
      await fetchActiveProject();
      await loadProjects();
      if (!silent) {
        showToast(t("projects.toasts.setActiveSuccess", { name: project.name }), "success");
      }
      return true;
    } catch (error) {
      console.error("Failed to set active project:", error);
      showToast(t("projects.toasts.setActiveError"), "error");
      return false;
    }
  };

  const openProjectWorkspace = async (project, { showActivationToast = true } = {}) => {
    const activated = await activateProject(project, { silent: !showActivationToast });
    if (activated) {
      navigate(workspaceDestination);
    }
  };

  const handleDuplicate = async (projectId) => {
    try {
      await duplicateProject(projectId);
      await loadProjects();
      showToast(t("projects.toasts.duplicateSuccess"), "success");
    } catch (error) {
      console.error("Failed to duplicate project:", error);
      showToast(t("projects.toasts.duplicateError"), "error");
    }
  };

  const handleExport = async (projectId) => {
    let loadingToastId = null;
    try {
      setExportingProjectId(projectId);

      // Show loading toast immediately (persistent - no auto-dismiss)
      loadingToastId = showToast(t("projects.toasts.exportInProgress"), "info", { duration: null });

      await exportProject(projectId);

      // Dismiss loading toast before showing success
      if (loadingToastId) {
        dismissToast(loadingToastId);
      }
      showToast(t("projects.toasts.exportSuccess"), "success");
    } catch (error) {
      console.error("Failed to export project:", error);
      // Dismiss loading toast before showing error
      if (loadingToastId) {
        dismissToast(loadingToastId);
      }
      showToast(error.message || t("projects.toasts.exportError"), "error");
    } finally {
      setExportingProjectId(null);
    }
  };

  const handleImportSuccess = async (importedProject) => {
    await loadProjects();
    showToast(t("projects.toasts.importSuccess", { name: importedProject.name }), "success");
    setImportModalOpen(false);
    await openProjectWorkspace(importedProject, { showActivationToast: false });
  };

  if (loading) {
    return (
      <PageLayout title={t("projects.title")}>
        <LoadingSpinner message={t("projects.loading")} />
      </PageLayout>
    );
  }

  const sortedProjects = sortItemsByCopyName(projects);
  const hasProjects = sortedProjects.length > 0;

  return (
    <PageLayout
      title={hasProjects ? t("projects.title") : undefined}
      description={hasProjects ? t("projects.description") : undefined}
      buttonProps={
        hasProjects
          ? {
              onClick: () => navigate(projectsAddHref),
              children: t("projects.newProject"),
              icon: <CirclePlus size={18} />,
            }
          : undefined
      }
      additionalButtons={
        hasProjects ? (
          <Button variant="secondary" onClick={() => setImportModalOpen(true)} icon={<Download size={18} />}>
            {t("projects.import")}
          </Button>
        ) : undefined
      }
    >
      {!hasProjects ? (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <FolderOpen size={52} className="mb-4 text-slate-400" />
          <h2 className="text-xl font-semibold text-slate-900">{t("projects.emptyTitle")}</h2>
          <p className="mt-2 max-w-xl text-slate-600">{t("projects.noProjects")}</p>
          <div className="mt-6">
            <Button onClick={() => navigate(projectsAddHref)} icon={<CirclePlus size={18} />}>
              {t("projects.newProject")}
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Table
            headers={[
              t("projects.headers.title"),
              t("projects.headers.theme", "Theme"),
              t("projects.headers.updated"),
              t("projects.headers.actions"),
            ]}
            data={sortedProjects}
            emptyMessage={t("projects.noProjects")}
            renderRow={(project) => {
              const isCurrentProject = activeProject && project.id === activeProject.id;
              const showActiveBadge = isCurrentProject && sortedProjects.length > 1;
              const themeLabel = project.themeName || project.theme || "Unknown";
              const isExporting = exportingProjectId === project.id;
              const hasThemeUpdate = project.hasThemeUpdate;
              const menuButtonClass = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors";

              return (
                <>
                  <td className="py-3 px-4 max-w-[28rem]">
                    <button
                      type="button"
                      onClick={() => openProjectWorkspace(project)}
                      className="flex w-full min-w-0 items-start gap-3 rounded-sm text-left text-slate-900 transition-colors hover:text-pink-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 focus-visible:ring-offset-2"
                      title={project.name}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          <span className="block min-w-0 break-words font-semibold">{project.name}</span>
                          {showActiveBadge && (
                            <Badge
                              variant="success"
                              size="sm"
                              className="inline-flex shrink-0 items-center whitespace-nowrap"
                            >
                              {t("projects.badges.active")}
                            </Badge>
                          )}
                        </div>
                      </div>
                    </button>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-baseline gap-1.5 text-slate-600" title={themeLabel}>
                        <span className="text-sm">{themeLabel}</span>
                        {project.themeVersion && (
                          <span className="shrink-0 text-xs text-slate-400">v{project.themeVersion}</span>
                        )}
                      </div>
                      {hasThemeUpdate && (
                        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-pink-200 bg-pink-50 px-2.5 py-0.5 text-xs font-semibold text-pink-700">
                          {t("projects.badges.updateAvailable", "Update available")}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap text-slate-600">{formatDate(project.updated)}</td>
                  <td className="py-3 px-4 text-right">
                    <div
                      className="relative inline-flex items-center justify-end gap-1.5"
                      ref={openMenuId === project.id ? menuRef : null}
                    >
                      <IconButton
                        onClick={(e) => toggleMenu(project.id, e)}
                        variant="neutral"
                        size="sm"
                        className={`border transition-all ${
                          openMenuId === project.id
                            ? "border-pink-200 bg-pink-50 text-pink-600"
                            : "border-transparent bg-white/80 hover:border-slate-200 hover:bg-white hover:text-slate-900"
                        }`}
                        aria-label={t("projects.actions.menu", "Project actions")}
                        aria-haspopup="menu"
                        aria-expanded={openMenuId === project.id}
                      >
                        <MoreVertical size={18} />
                      </IconButton>

                      {openMenuId === project.id && (
                        <div
                          className={`absolute right-0 z-10 w-64 rounded-md border border-slate-200 bg-white py-1 shadow-lg ${
                            menuDirection === "up" ? "bottom-full mb-1" : "top-full mt-1"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              openProjectWorkspace(project);
                            }}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                          >
                            <FolderOpen size={14} />
                            {t("projects.actions.openProject")}
                          </button>
                          {isCurrentProject ? (
                            // The details page opens for the active project only, so no other row offers it.
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/projects/edit/${project.id}`);
                              }}
                              className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                            >
                              <Pencil size={14} />
                              {t("navigation.projectDetails", "Project details")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                activateProject(project);
                              }}
                              className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                            >
                              <Check size={14} />
                              {t("projects.actions.setActive")}
                            </button>
                          )}
                          <div className="my-1 border-t border-slate-200" />
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              handleDuplicate(project.id);
                            }}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                          >
                            <Copy size={14} />
                            {t("projects.actions.duplicate")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              handleExport(project.id);
                            }}
                            disabled={isExporting}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-white`}
                          >
                            <Download size={14} />
                            {isExporting
                              ? t("projects.actions.exporting", "Downloading...")
                              : t("projects.actions.export")}
                          </button>
                          <div className="my-1 border-t border-slate-200" />
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              openDeleteConfirmation(project.id, project.name);
                            }}
                            disabled={isCurrentProject}
                            className={`${menuButtonClass} text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-white`}
                          >
                            <Trash2 size={14} />
                            {isCurrentProject ? t("projects.actions.cannotDeleteActive") : t("projects.actions.delete")}
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </>
              );
            }}
          />
        </div>
      )}

      {confirmationModal}

      <ProjectImportModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onSuccess={handleImportSuccess}
      />
    </PageLayout>
  );
}
