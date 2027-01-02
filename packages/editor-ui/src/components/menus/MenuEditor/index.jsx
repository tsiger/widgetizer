import { useState, useCallback, useRef, useMemo } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { Plus } from "lucide-react";

import Button from "../../ui/Button";
import SortableList from "./SortableList";
import DragOverlayComponent from "./DragOverlay";
import { findItemById, getItemAtPath, generateId, MENU_DEFAULT_LABEL_NEW_ITEM, MENU_DEFAULT_LABEL_NEW_CHILD } from "./utils/menuUtils";
import {
  flattenTree,
  getProjection,
  getMaxSubtreeDepth,
  applyDrop,
  isDescendant,
  removeActiveFromFlat,
} from "./utils/treeUtils";
import useLinkTargets from "../../../hooks/useLinkTargets";
import LinkTargetsNotice from "../../settings/inputs/LinkTargetsNotice";

const DRAG_DEPTH_STEP = 32; // horizontal drag needed to change depth

/**
 * Shows the menu's items and reports changes, without a copy of its own: with
 * two copies, fast typing left them out of step and letters were lost.
 *
 * @param {object} props
 * @param {Array} props.items - The menu's items; each needs an id
 * @param {(update: (items: Array) => Array) => void} props.onChange - Called at
 *   once, with a function that makes the new items from the current ones
 * @param {(item: object) => void} props.onDeleteItem
 */
function MenuEditor({ items, onChange, onDeleteItem }) {
  const [expandedItems, setExpandedItems] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [activeItem, setActiveItem] = useState(null);
  const [activeItemDepth, setActiveItemDepth] = useState(0);
  const [activeItemWidth, setActiveItemWidth] = useState(null);
  // Link targets for the per-item combobox: all pages + the items of every
  // `hasItemPages` collection (#11), grouped + cached + cache-invalidated by the
  // shared hook — the same source LinkInput uses. (`pages` keeps its historical
  // name; it now also carries collection-item options.)
  const { options: pages, failed: linkTargetsFailed, stale: linkTargetsStale, retry: retryLinkTargets } = useLinkTargets();
  const [openDropdownId, setOpenDropdownId] = useState(null);

  // Cross-level drag state
  const [projection, setProjection] = useState(null);
  const activeDepthRef = useRef(0);
  const activeSubtreeDepthRef = useRef(0);
  const projectionRef = useRef(null);
  const rafRef = useRef(null);

  // Set up sensors for drag detection
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // Flatten tree for rendering — memoized
  const flattenedItems = useMemo(() => flattenTree(items, expandedItems), [items, expandedItems]);

  const sortableIds = useMemo(() => flattenedItems.map((f) => f.id), [flattenedItems]);

  // Flat list without active item's subtree — for projection calculations
  const flatItemsWithoutActive = useMemo(
    () => (activeId ? removeActiveFromFlat(flattenedItems, activeId) : flattenedItems),
    [flattenedItems, activeId],
  );

  // Reset all drag state
  const resetDragState = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    setActiveId(null);
    setActiveItem(null);
    setActiveItemDepth(0);
    setActiveItemWidth(null);
    setProjection(null);
    activeDepthRef.current = 0;
    activeSubtreeDepthRef.current = 0;
    projectionRef.current = null;
  }, []);

  const getPointerY = useCallback((event) => {
    const translatedRect = event.active.rect.current.translated;
    if (translatedRect) {
      return translatedRect.top + translatedRect.height / 2;
    }

    const initialRect = event.active.rect.current.initial;
    if (initialRect) {
      return initialRect.top + initialRect.height / 2 + event.delta.y;
    }

    return null;
  }, []);

  const getRowRects = useCallback((itemsForProjection) => {
    if (typeof document === "undefined") {
      return [];
    }

    const rectMap = new Map();
    document.querySelectorAll("[data-menu-sortable-id]").forEach((element) => {
      const id = element.getAttribute("data-menu-sortable-id");
      if (!id) return;

      const rect = element.getBoundingClientRect();
      rectMap.set(id, {
        id,
        top: rect.top,
        bottom: rect.bottom,
        mid: rect.top + rect.height / 2,
      });
    });

    return itemsForProjection.map((item) => rectMap.get(item.id)).filter(Boolean);
  }, []);

  // Handle drag start
  const handleDragStart = useCallback(
    (event) => {
      const { active } = event;
      setActiveId(active.id);
      setActiveItemWidth(active.rect.current.initial?.width ?? null);

      const flatItem = flattenedItems.find((f) => f.id === active.id);
      if (flatItem) {
        setActiveItem(flatItem.item);
        setActiveItemDepth(flatItem.depth);
        activeDepthRef.current = flatItem.depth;
        activeSubtreeDepthRef.current = getMaxSubtreeDepth(flatItem.item);
      }
    },
    [flattenedItems],
  );

  // Handle drag move — track projection with rAF throttling
  const handleDragMove = useCallback(
    (event) => {
      const { delta } = event;

      if (rafRef.current) cancelAnimationFrame(rafRef.current);

      rafRef.current = requestAnimationFrame(() => {
        const pointerY = getPointerY(event);
        const rowRects = getRowRects(flatItemsWithoutActive);
        if (pointerY === null) {
          projectionRef.current = null;
          setProjection(null);
          return;
        }

        const nextProjection = getProjection(
          flatItemsWithoutActive,
          pointerY,
          delta.x,
          DRAG_DEPTH_STEP,
          activeDepthRef.current,
          activeSubtreeDepthRef.current,
          rowRects,
        );

        if (nextProjection) {
          const prev = projectionRef.current;
          if (
            !prev ||
            prev.depth !== nextProjection.depth ||
            prev.parentId !== nextProjection.parentId ||
            prev.targetIndex !== nextProjection.targetIndex ||
            prev.indicatorId !== nextProjection.indicatorId ||
            prev.indicatorPosition !== nextProjection.indicatorPosition
          ) {
            projectionRef.current = nextProjection;
            setProjection(nextProjection);
          }
        }
      });
    },
    [flatItemsWithoutActive, getPointerY, getRowRects],
  );

  // Handle drag end — apply the drop
  const handleDragEnd = useCallback(
    (event) => {
      const { active, delta } = event;

      if (rafRef.current) cancelAnimationFrame(rafRef.current);

      const currentActiveId = active.id;
      const currentActiveDepth = activeDepthRef.current;
      const currentSubtreeDepth = activeSubtreeDepthRef.current;
      const pointerY = getPointerY(event);
      const rowRects = getRowRects(flatItemsWithoutActive);

      const projection =
        projectionRef.current ||
        (pointerY !== null
          ? getProjection(
              flatItemsWithoutActive,
              pointerY,
              delta.x,
              DRAG_DEPTH_STEP,
              currentActiveDepth,
              currentSubtreeDepth,
              rowRects,
            )
          : null);

      resetDragState();

      if (!projection) return;

      // Prevent dropping into own subtree
      if (isDescendant(items, currentActiveId, projection.parentId)) return;

      onChange((prevItems) => {
        return applyDrop(prevItems, currentActiveId, projection, flatItemsWithoutActive);
      });

      // Auto-expand parent if item was dropped into a collapsed parent
      if (projection.parentId && !expandedItems.includes(projection.parentId)) {
        setExpandedItems((prev) => [...prev, projection.parentId]);
      }
    },
    [expandedItems, flatItemsWithoutActive, getPointerY, getRowRects, items, onChange, resetDragState],
  );

  // Handle drag cancel
  const handleDragCancel = useCallback(() => {
    resetDragState();
  }, [resetDragState]);

  // Add a new top-level item
  const handleAddItem = useCallback(() => {
    onChange((prevItems) => [
      ...prevItems,
      {
        id: generateId(),
        label: MENU_DEFAULT_LABEL_NEW_ITEM,
        link: "",
        items: [],
      },
    ]);
  }, [onChange]);

  // Edit an item by ID
  const handleEditItem = useCallback(
    (id, updatedData) => {
      onChange((prevItems) => {
        const result = findItemById(prevItems, id);
        if (!result) return prevItems;

        const { path } = result;
        // Use structuredClone instead of JSON.parse/stringify
        const newItems = structuredClone(prevItems);

        // Navigate to the item using the utility function
        const parentPath = path.slice(0, -1);
        const current = parentPath.length === 0 ? newItems : getItemAtPath(newItems, parentPath);

        // Update the item
        if (Array.isArray(current)) {
          const index = path[path.length - 1];
          current[index] = { ...current[index], ...updatedData };
        }

        return newItems;
      });
    },
    [onChange],
  );

  // Add a child item to a parent
  const handleAddChildItem = useCallback(
    (parentId) => {
      onChange((prevItems) => {
        const result = findItemById(prevItems, parentId);
        if (!result) return prevItems;

        const { path } = result;
        // Use structuredClone instead of JSON.parse/stringify
        const newItems = structuredClone(prevItems);

        // Navigate to the parent item using the utility function
        const parentPath = path.slice(0, -1);
        const current = parentPath.length === 0 ? newItems : getItemAtPath(newItems, parentPath);

        // Get the parent item
        const parentItem = current[path[path.length - 1]];

        // Ensure it has an items array
        if (!parentItem.items) {
          parentItem.items = [];
        }

        // Add the new child
        parentItem.items.push({
          id: generateId(),
          label: MENU_DEFAULT_LABEL_NEW_CHILD,
          link: "",
          items: [],
        });

        return newItems;
      });

      // Expand the parent
      setExpandedItems((prev) => {
        if (!prev.includes(parentId)) {
          return [...prev, parentId];
        }
        return prev;
      });
    },
    [onChange],
  );

  // Toggle expanded state for an item
  const handleToggleExpand = useCallback((id) => {
    setExpandedItems((prev) => {
      if (prev.includes(id)) {
        return prev.filter((itemId) => itemId !== id);
      } else {
        return [...prev, id];
      }
    });
  }, []);

  // Handle dropdown open/close
  const handleDropdownOpen = useCallback((dropdownId, isOpen) => {
    setOpenDropdownId(isOpen ? dropdownId : null);
  }, []);

  // Function to collect all expandable item IDs (items that have children)
  const getAllExpandableIds = useCallback((menuItems) => {
    const expandableIds = [];

    const traverse = (items) => {
      if (!items || !Array.isArray(items)) return;

      items.forEach((item) => {
        if (item.items && Array.isArray(item.items) && item.items.length > 0) {
          expandableIds.push(item.id);
          traverse(item.items); // Recursively check nested items
        }
      });
    };

    traverse(menuItems);
    return expandableIds;
  }, []);

  // Expand all items
  const handleExpandAll = useCallback(() => {
    const allExpandableIds = getAllExpandableIds(items);
    setExpandedItems(allExpandableIds);
  }, [items, getAllExpandableIds]);

  // Collapse all items
  const handleCollapseAll = useCallback(() => {
    setExpandedItems([]);
  }, []);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="menu-editor">
        <div className="flex justify-between items-center mb-4">
          <div className="flex items-center gap-4">
            <h3 className="text-lg font-medium">Menu Structure</h3>
            {/* Show expand/collapse controls when there are 3+ expandable items total */}
            {(() => {
              const totalExpandableItems = getAllExpandableIds(items);

              if (totalExpandableItems.length >= 3) {
                return (
                  <div className="flex gap-3 text-sm">
                    <button onClick={handleExpandAll} className="text-blue-600 hover:text-blue-800 underline">
                      Expand all
                    </button>
                    <button onClick={handleCollapseAll} className="text-blue-600 hover:text-blue-800 underline">
                      Collapse all
                    </button>
                  </div>
                );
              }
              return null;
            })()}
          </div>
          <Button onClick={handleAddItem} variant="primary" size="sm" icon={<Plus size={16} />}>
            Add Item
          </Button>
        </div>

        {linkTargetsFailed && (
          <div className="mb-2">
            <LinkTargetsNotice stale={linkTargetsStale} onRetry={retryLinkTargets} />
          </div>
        )}

        <SortableList
          flattenedItems={flattenedItems}
          sortableIds={sortableIds}
          onRemove={onDeleteItem}
          onEdit={handleEditItem}
          onAddChild={handleAddChildItem}
          onToggle={handleToggleExpand}
          expandedItems={expandedItems}
          activeId={activeId}
          pages={pages}
          openDropdownId={openDropdownId}
          onDropdownOpen={handleDropdownOpen}
          projection={projection}
        />

        {items.length === 0 && (
          <div className="h-20 border-2 border-dashed rounded-md mb-2 flex items-center justify-center border-slate-300 bg-slate-50">
            <p className="text-slate-500 text-sm">
              No menu items yet. Click &quot;Add Item&quot; to create your first menu item.
            </p>
          </div>
        )}

        <DragOverlay>
          {activeId ? (
            <DragOverlayComponent
              activeItem={activeItem}
              projectedDepth={projection?.depth ?? activeItemDepth}
              width={activeItemWidth}
            />
          ) : null}
        </DragOverlay>
      </div>
    </DndContext>
  );
}

export default MenuEditor;
