import { useTranslation } from "react-i18next";
import Tooltip from "../../components/ui/Tooltip";
import { IconButton } from "../ui/Button";
import { Search, Trash2, Check, Edit2, MoreVertical, FileText, Music, Film, Copy } from "lucide-react";
import { API_URL } from "../../lib/config";
import useFormatDate from "../../hooks/useFormatDate";
import { formatFileSize } from "../../utils/formatFileSize";
import { resolveUsageTitle } from "../../utils/mediaUsageDisplay";

export default function MediaListItem({
  file,
  isSelected,
  onSelect,
  onDelete,
  onView,
  onEdit,
  onCopyUrl,
  activeProject,
  usageTitleMap = {},
  openMenu = false,
  onMenuToggle,
  onMenuClose,
  menuRef,
}) {
  const { t } = useTranslation();
  const { formatDate } = useFormatDate();

  const cellClass = `py-3 px-4 ${isSelected ? "bg-pink-50" : ""}`;
  const usageBadgeClass =
    "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800";
  const usageEntries = Array.isArray(file.usedIn) ? file.usedIn : [];
  const isInUse = usageEntries.length > 0;
  const menuButtonClass = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors";

  const usageTitles = usageEntries.map((entry) => resolveUsageTitle(entry, usageTitleMap)).filter(Boolean);

  return (
    <>
      <td className={cellClass}>
        <IconButton
          onClick={onSelect}
          variant="neutral"
          size="sm"
          className="border border-transparent bg-white/80 hover:border-slate-200 hover:bg-white"
          role="checkbox"
          aria-checked={isSelected}
          aria-label={t("components.mediaList.selectFile", { name: file.filename })}
        >
          {isSelected ? (
            <div className="w-4 h-4 bg-pink-500 text-white flex items-center justify-center rounded-sm">
              <Check size={12} />
            </div>
          ) : (
            <div className="w-4 h-4 border border-slate-400 rounded-sm"></div>
          )}
        </IconButton>
      </td>
      <td className={cellClass}>
        <button
          type="button"
          className="w-12 h-12 bg-slate-100 rounded flex items-center justify-center cursor-pointer"
          onClick={onView}
          aria-label={t("components.mediaList.viewFile", { name: file.filename })}
        >
          {file.type?.startsWith("image/") ? (
            <img
              src={API_URL(
                `/api/media/projects/${activeProject.id}${file.type === "image/svg+xml" ? file.path : file.sizes?.thumb?.path || file.thumbnail || file.path}`,
              )}
              alt={file.metadata?.alt || file.originalName}
              className={`w-full h-full object-contain rounded ${file.type === "image/svg+xml" ? "p-1" : ""}`}
            />
          ) : file.type?.startsWith("audio/") ? (
            <Music className="text-slate-400" size={24} />
          ) : file.type?.startsWith("video/") ? (
            <Film className="text-slate-400" size={24} />
          ) : (
            <FileText className="text-slate-400" size={24} />
          )}
        </button>
      </td>
      {/* The one flexible column: it takes the room the others leave and cuts a long
          name short, so the table fits its card instead of setting the page's width. */}
      <td className={`${cellClass} w-full max-w-0 truncate`} title={file.filename}>
        {file.type?.startsWith("image/") ? (
          <button
            type="button"
            onClick={onEdit}
            className="block max-w-full truncate text-left hover:text-pink-600 transition-colors"
          >
            {file.filename}
          </button>
        ) : (
          <span className="block truncate">{file.filename}</span>
        )}
      </td>
      <td className={cellClass}>{formatFileSize(file.size)}</td>
      <td className={cellClass}>{file.width && file.height ? `${file.width}×${file.height}` : "-"}</td>
      <td className={cellClass}>{formatDate(file.uploaded)}</td>
      <td className={cellClass}>
        {isInUse ? (
          <Tooltip
            content={
              <div className="min-w-44 max-w-64">
                <div className="mb-1 font-medium">Used in</div>
                <ul className="space-y-1">
                  {usageTitles.map((usageTitle) => (
                    <li key={usageTitle} className="leading-relaxed">
                      {usageTitle}
                    </li>
                  ))}
                </ul>
              </div>
            }
            contentClassName="max-w-64 whitespace-normal text-left"
          >
            <div className={usageBadgeClass}>
              Used in {usageEntries.length} place{usageEntries.length > 1 ? "s" : ""}
            </div>
          </Tooltip>
        ) : (
          <span className="text-slate-400 text-xs">Unused</span>
        )}
      </td>
      <td className={`${cellClass} text-right`}>
        <div className="relative inline-flex items-center justify-end" ref={menuRef}>
          <IconButton
            onClick={onMenuToggle}
            variant="neutral"
            size="sm"
            className={`border transition-all ${
              openMenu
                ? "border-pink-200 bg-pink-50 text-pink-600"
                : "border-transparent bg-white/80 hover:border-slate-200 hover:bg-white hover:text-slate-900"
            }`}
            aria-label="Media actions"
            aria-haspopup="menu"
            aria-expanded={openMenu}
          >
            <MoreVertical size={18} />
          </IconButton>

          {openMenu && (
            <div className="absolute right-0 top-full z-10 mt-1 w-56 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
              <button type="button" onClick={() => { onMenuClose(); onView(); }} className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}>
                <Search size={14} />
                View
              </button>
              <button type="button" onClick={() => { onMenuClose(); onCopyUrl(); }} className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}>
                <Copy size={14} />
                Copy URL
              </button>
              {file.type?.startsWith("image/") && (
                <button type="button" onClick={() => { onMenuClose(); onEdit(); }} className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}>
                  <Edit2 size={14} />
                  Edit metadata
                </button>
              )}
              {!isInUse && (
                <>
                  <div className="my-1 border-t border-slate-200" />
                  <button type="button" onClick={() => { onMenuClose(); onDelete(); }} className={`${menuButtonClass} text-red-600 hover:bg-red-50`}>
                    <Trash2 size={14} />
                    Delete
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </td>
    </>
  );
}
