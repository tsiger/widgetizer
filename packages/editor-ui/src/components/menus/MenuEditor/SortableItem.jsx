import { useCallback, useMemo, memo } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { ChevronRight, ChevronDown, GripVertical, Plus, Trash2 } from "lucide-react";
import { IconButton } from "../../ui/Button";
import Tooltip from "../../ui/Tooltip";
import { hrefFragment } from "@widgetizer/core/internalHref";
import { changesOnlyFragment, linkOptionHref } from "../../../utils/linkValueResolver";
import MenuCombobox from "./MenuCombobox";
import { MENU_DEFAULT_LABEL_NEW_ITEM, MENU_DEFAULT_LABEL_NEW_CHILD } from "./utils/menuUtils";

// SortableItem component - memoized
const SortableItem = memo(function SortableItem({
  id,
  item,
  depth = 0,
  onRemove,
  onEdit,
  onAddChild,
  onToggle,
  expandedItems,
  pages,
  openDropdownId,
  onDropdownOpen,
  projectedDepth,
  indicatorPosition,
}) {
  // Memoize expensive calculations
  const isExpanded = useMemo(() => expandedItems.includes(item.id), [expandedItems, item.id]);

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });

  // Memoize style calculation
  const style = useMemo(
    () => ({
      transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
      transition,
      opacity: isDragging ? 0.4 : 1,
      position: "relative",
      zIndex: isDragging ? 1000 : 1,
    }),
    [transform, transition, isDragging],
  );

  // Prevent inputs from triggering drag
  const handleInputMouseDown = useCallback((e) => {
    e.stopPropagation();
  }, []);

  // Memoize event handlers
  const handleRemoveClick = useCallback(
    (e) => {
      e.stopPropagation();
      onRemove(item);
    },
    [onRemove, item],
  );

  const handleToggleClick = useCallback(
    (e) => {
      e.stopPropagation();
      onToggle(item.id);
    },
    [onToggle, item.id],
  );

  const handleAddChildClick = useCallback(
    (e) => {
      e.stopPropagation();
      onAddChild(item.id);
    },
    [onAddChild, item.id],
  );

  const handleLabelChange = useCallback(
    (e) => {
      onEdit(item.id, { ...item, label: e.target.value });
    },
    [onEdit, item],
  );

  // The option a stable ref names; none when the page or item was deleted.
  const refUuid = item.collectionItemUuid || item.pageUuid;
  const refOption = useMemo(() => (refUuid ? pages.find((p) => p.value === refUuid) : undefined), [refUuid, pages]);
  // Its current address, with the `#part` the stored link carries.
  const refHref = refOption ? linkOptionHref(refOption, hrefFragment(item.link)) : "";

  // What the combobox shows: the target's uuid (which it shows by name), or its address
  // when the link goes to part of a page, as the name would hide the `#part`. With no
  // stable ref, the link itself (a custom URL or anchor).
  let resolvedLinkValue = item.link || "";
  if (refUuid) resolvedLinkValue = refOption && hrefFragment(refHref) ? refHref : refOption?.value || "";

  const handleLinkChange = useCallback(
    (value) => {
      // Match the chosen value against a stable option (page or collection item).
      const option = pages.find((p) => p.value === value);

      const trimmedLabel = String(item.label ?? "").trim();
      const isDefaultLabel =
        !trimmedLabel ||
        trimmedLabel === MENU_DEFAULT_LABEL_NEW_ITEM ||
        trimmedLabel === MENU_DEFAULT_LABEL_NEW_CHILD;

      if (option?.isPage) {
        // Internal page - store pageUuid, derive link from current slug.
        onEdit(item.id, {
          ...item,
          pageUuid: option.value,
          collectionType: undefined,
          collectionItemUuid: undefined,
          link: linkOptionHref(option),
          label: isDefaultLabel ? option.label : item.label,
        });
      } else if (option?.isCollectionItem) {
        // Collection item page - store a stable collectionType + uuid (#11).
        onEdit(item.id, {
          ...item,
          pageUuid: undefined,
          collectionType: option.collectionType,
          collectionItemUuid: option.value,
          link: linkOptionHref(option),
          label: isDefaultLabel ? option.label : item.label,
        });
      } else if (refHref && changesOnlyFragment(value, refHref)) {
        onEdit(item.id, { ...item, link: value });
      } else {
        // Custom URL - clear both stable refs (menu item updates are merged).
        onEdit(item.id, {
          ...item,
          pageUuid: undefined,
          collectionType: undefined,
          collectionItemUuid: undefined,
          link: value,
        });
      }
    },
    [onEdit, item, pages, refHref],
  );

  // Get background color based on depth for visual hierarchy
  const getBackgroundColor = useMemo(() => {
    switch (depth) {
      case 0:
        return "bg-slate-200"; // Level 1: Dark gray - clearly visible
      case 1:
        return "bg-slate-100"; // Level 2: Medium gray
      case 2:
        return "bg-slate-50"; // Level 3: Light gray
      default:
        return "bg-white";
    }
  }, [depth]);

  const getHoverBackgroundColor = useMemo(() => {
    switch (depth) {
      case 0:
        return "hover:bg-slate-300"; // Level 1: Even darker on hover
      case 1:
        return "hover:bg-slate-200"; // Level 2: Darker gray on hover
      case 2:
        return "hover:bg-slate-100"; // Level 3: Medium gray on hover
      default:
        return "hover:bg-slate-50";
    }
  }, [depth]);

  // Check if this item or any child has an open dropdown
  const hasActiveDropdown = useMemo(() => {
    if (openDropdownId === item.id) return true;

    // Check if any child has the open dropdown
    const hasChildDropdown = (items) => {
      if (!items) return false;
      for (const childItem of items) {
        if (openDropdownId === childItem.id) return true;
        if (hasChildDropdown(childItem.items)) return true;
      }
      return false;
    };

    return hasChildDropdown(item.items || []);
  }, [openDropdownId, item.id, item.items]);

  return (
    <div
      ref={setNodeRef}
      data-menu-sortable-id={id}
      style={style}
      className={`mb-2 relative ${isDragging ? "z-50" : ""} ${hasActiveDropdown ? "!z-[99999]" : ""}`}
    >
      {/* Drop indicator — always shown below the indicator row */}
      {projectedDepth !== null && indicatorPosition !== null && (
        <div
          className="absolute left-0 right-0 pointer-events-none z-10"
          style={{ [indicatorPosition === "above" ? "top" : "bottom"]: "-8px" }}
        >
          <div className="flex items-center" style={{ paddingLeft: `${projectedDepth * 20}px` }}>
            <div className="w-2 h-2 rounded-full bg-blue-500 shrink-0 -ml-1" />
            <div className="h-0.5 bg-blue-500 flex-1 rounded-full" />
          </div>
        </div>
      )}

      <div
        style={{ marginLeft: `${depth * 20}px` }}
        className={`group flex items-center p-3 gap-3 border border-slate-200 rounded-md transition-colors ${getBackgroundColor} ${getHoverBackgroundColor} hover:border-slate-300`}
      >
        {/* Left section: Drag handle and expand/collapse */}
        <div className="flex items-center gap-1">
          <div {...attributes} {...listeners} className="cursor-grab p-1 text-slate-400 hover:text-slate-600">
            <GripVertical size={18} />
          </div>

          {item.items && item.items.length > 0 && (
            <Tooltip content={isExpanded ? "Collapse" : "Expand"}>
              <IconButton onClick={handleToggleClick} onMouseDown={handleInputMouseDown} variant="neutral" size="sm">
                {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
              </IconButton>
            </Tooltip>
          )}
        </div>

        {/* Center section: Inputs */}
        <div className="flex-1 flex items-center gap-3">
          <input
            type="text"
            value={item.label || ""}
            onChange={handleLabelChange}
            onMouseDown={handleInputMouseDown}
            onClick={(e) => e.stopPropagation()}
            className="form-input flex-1"
            placeholder="Menu item label"
          />

          <div className="w-64" onMouseDown={handleInputMouseDown} onClick={(e) => e.stopPropagation()}>
            <MenuCombobox
              options={pages}
              value={resolvedLinkValue}
              onChange={handleLinkChange}
              placeholder="Select page or type URL..."
              isOpen={openDropdownId === item.id}
              onOpenChange={(isOpen) => onDropdownOpen(item.id, isOpen)}
            />
          </div>
        </div>

        {/* Right section: Action buttons (hidden until hover) */}
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {depth < 2 && (
            <Tooltip content="Add child item">
              <IconButton onClick={handleAddChildClick} onMouseDown={handleInputMouseDown} variant="primary" size="sm">
                <Plus size={18} />
              </IconButton>
            </Tooltip>
          )}

          <Tooltip content="Delete item">
            <IconButton onClick={handleRemoveClick} onMouseDown={handleInputMouseDown} variant="danger" size="sm">
              <Trash2 size={18} />
            </IconButton>
          </Tooltip>
        </div>
      </div>

    </div>
  );
});

export default SortableItem;
