import { useState, useEffect } from "react";
import { getProjectMedia, refreshMediaUsage, invalidateMediaCache } from "../queries/mediaManager";
import { createLoadOrder } from "../lib/loadOrder";
import useOnThemeUpdate from "./useOnThemeUpdate";
import useProjectStore from "../stores/projectStore";
import useToastStore from "../stores/toastStore";

/** The project's media files, each with a metadata object. Sets no state, so the load effect can call it. */
async function readMediaFiles(projectId, forceRefresh) {
  // If forcing refresh, invalidate cache first
  if (forceRefresh) {
    invalidateMediaCache(projectId);
  }
  const data = await getProjectMedia(projectId, forceRefresh);
  // Ensure all files have a metadata object
  return (data.files || []).map((file) => ({
    ...file,
    metadata: file.metadata || { alt: "", title: "" },
  }));
}

/**
 * Hook for managing the media library state including files, view mode, filtering, and search.
 * Automatically loads media files when the active project changes and persists view mode preference.
 *
 * @returns {{
 *   files: Array,
 *   setFiles: Function,
 *   loading: boolean,
 *   viewMode: string,
 *   setViewMode: Function,
 *   searchTerm: string,
 *   setSearchTerm: Function,
 *   filterType: string,
 *   setFilterType: Function,
 *   filteredFiles: Array,
 *   activeProject: Object|null,
 *   showToast: Function,
 *   loadMediaFiles: (forceRefresh?: boolean) => Promise<void>,
 *   handleRefreshUsage: () => Promise<void>
 * }} Media state and actions
 * @property {Array} files - All media files for the active project
 * @property {Function} setFiles - Update the files array
 * @property {boolean} loading - Whether media files are being loaded
 * @property {string} viewMode - Current view mode ('grid' or 'list')
 * @property {Function} setViewMode - Change the view mode
 * @property {string} searchTerm - Current search filter text
 * @property {Function} setSearchTerm - Update the search filter
 * @property {string} filterType - Current type filter ('all', 'image', 'audio', 'video', 'file')
 * @property {Function} setFilterType - Update the type filter
 * @property {Array} filteredFiles - Files filtered by search term and type
 * @property {Object|null} activeProject - The currently active project
 * @property {Function} showToast - Function to display toast notifications
 * @property {Function} loadMediaFiles - Reload media files, optionally forcing cache refresh
 * @property {Function} handleRefreshUsage - Refresh media usage tracking data
 */
export default function useMediaState() {
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  // Restore the saved view mode on mount (persisted by the effect below); fall
  // back to "list" when nothing valid is stored.
  const [viewMode, setViewMode] = useState(() => {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem("mediaViewMode") : null;
    return saved === "grid" || saved === "list" ? saved : "list";
  });
  const [searchTerm, setSearchTerm] = useState("");
  const [filterType, setFilterType] = useState("all");

  // Get active project from the store
  const activeProject = useProjectStore((state) => state.activeProject);
  const showToast = useToastStore((state) => state.showToast);

  const [loads] = useState(createLoadOrder);
  const loadMediaFiles = async (forceRefresh = false) => {
    if (!activeProject) return;
    const isNewest = loads.start();
    setLoading(true);

    try {
      const loaded = await readMediaFiles(activeProject.id, forceRefresh);
      if (isNewest()) setFiles(loaded);
    } catch {
      if (!isNewest.superseded()) showToast("Failed to load media files", "error");
    } finally {
      setLoading(false);
    }
  };

  // Another project's files load behind the spinner. Set while rendering, so
  // the spinner shows as soon as the project changes.
  const [loadedFor, setLoadedFor] = useState(activeProject);
  if (loadedFor !== activeProject) {
    setLoadedFor(activeProject);
    if (activeProject) setLoading(true);
  }

  // Load media files when active project changes. The load runs here rather
  // than through loadMediaFiles: an effect may not call a function of this
  // hook that sets state (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!activeProject) return;
    const isNewest = loads.start();
    (async () => {
      try {
        const loaded = await readMediaFiles(activeProject.id, false);
        if (isNewest()) setFiles(loaded);
      } catch {
        if (!isNewest.superseded()) showToast("Failed to load media files", "error");
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject]);

  // A theme update recounts which files are used. The library stays as it is if
  // this read fails.
  useOnThemeUpdate(async (projectId) => {
    const isNewest = loads.start();
    try {
      const loaded = await readMediaFiles(projectId, false);
      if (!isNewest()) return;
      setFiles(loaded);
      setLoading(false);
    } catch (error) {
      console.error("Failed to load media files after a theme update:", error);
      return false;
    }
  });

  // Update localStorage when viewMode changes
  useEffect(() => {
    localStorage.setItem("mediaViewMode", viewMode);
  }, [viewMode]);

  const handleRefreshUsage = async () => {
    if (!activeProject) return;

    try {
      await refreshMediaUsage();
      await loadMediaFiles(true); // Force reload to get updated usage data
      showToast("Media usage tracking refreshed", "success");
    } catch {
      showToast("Failed to refresh media usage tracking", "error");
    }
  };

  // Filter files based on search term and type
  const filteredFiles = files.filter((file) => {
    const matchesSearch = file.originalName.toLowerCase().includes(searchTerm.toLowerCase());
    // "file" = any non-image asset (documents + audio + video); "audio" and "video" are focused subsets of it.
    // Keeping "file" = non-image is what lets non-image pickers (e.g. the richtext
    // "Link to file" picker, filterType="file") reach audio too.
    const matchesType =
      filterType === "all" ? true
        : filterType === "image" ? file.type.startsWith("image/")
          : filterType === "audio" ? file.type.startsWith("audio/")
            : filterType === "video" ? file.type.startsWith("video/")
              : filterType === "file" ? !file.type.startsWith("image/")
                : true;

    return matchesSearch && matchesType;
  });

  return {
    // State
    files,
    setFiles,
    loading,
    viewMode,
    setViewMode,
    searchTerm,
    setSearchTerm,
    filterType,
    setFilterType,
    filteredFiles,
    activeProject,
    showToast,

    // Actions
    loadMediaFiles,
    handleRefreshUsage,
  };
}
