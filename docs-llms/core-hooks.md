# Custom Hooks

Index of the custom React hooks in `@widgetizer/editor-ui`. All hook files live under `packages/editor-ui/src/hooks/`. Hooks that are really the surface of a larger subsystem (media, export, app settings) are demoted here to a one-line pointer into the subsystem doc; the editor-only utility hooks are documented in full.

## Confirmation & Modal Hooks

### `useConfirmationModal` (`packages/editor-ui/src/hooks/useConfirmationModal.js`)

A reusable hook for managing confirmation modal state and workflows, commonly used for destructive actions throughout the application.

#### Purpose

Standardizes confirmation dialogs across the application, providing consistent UX for operations like deletion, bulk operations, and other destructive actions.

#### Usage

```javascript
import useConfirmationModal from "../hooks/useConfirmationModal";

// Handler function that receives data from the confirmation
const handleDelete = async (data) => {
  try {
    await deleteItem(data.itemId);
    showToast(`${data.itemName} deleted successfully`, "success");
  } catch (error) {
    showToast("Failed to delete item", "error");
  }
};

// Initialize the hook
const { modalState, openModal, closeModal, handleConfirm } = useConfirmationModal(handleDelete);

// Open confirmation modal
const openDeleteConfirmation = (itemId, itemName) => {
  openModal({
    title: "Delete Item",
    message: `Are you sure you want to delete "${itemName}"? This action cannot be undone.`,
    confirmText: "Delete",
    cancelText: "Cancel",
    variant: "danger",
    data: { itemId, itemName },
  });
};
```

#### API Reference

**Parameters:**

- `onConfirm` (function): Callback executed when the user confirms the action. Receives the `data` object passed to `openModal`.

**Returns:**

- `modalState` (object): Current modal state including visibility, text, and data
  - `isOpen` (boolean): Whether the modal is currently visible
  - `title` (string): Modal title
  - `message` (string): Modal message/content
  - `confirmText` (string): Text for the confirm button
  - `cancelText` (string): Text for the cancel button
  - `variant` (string): Modal style variant (`"danger"`, `"warning"`, etc.)
  - `data` (any): Custom data passed through to the confirmation handler
- `openModal(options)` (function): Opens the modal with the specified options
- `closeModal()` (function): Closes the modal
- `handleConfirm()` (function): Executes the confirmation action and closes the modal

#### Used In

- Media file deletion (`useMediaSelection`, which snapshots the file ids into the modal `data` so the set deleted is exactly the set confirmed)
- `useConfirmationAction` (below), which every other destructive list surface goes through

### `useConfirmationAction` (`packages/editor-ui/src/hooks/useConfirmationAction.js`)

Thin wrapper around `useConfirmationModal` that removes the repeated modal-wiring boilerplate from list pages with destructive actions. It owns the `ConfirmationModal` element so the page only has to render it.

#### API Reference

**Parameters:**

- `onConfirm` (function): Callback executed when the user confirms; receives the modal `data` (same contract as `useConfirmationModal`).

**Returns:**

- `confirm(options)` (function): Opens the confirmation dialog — same options object as `openModal`. Pass `returnFocusTo` (an element or a ref) when the opener unmounts on the same click: the list pages' row menus close as their "Delete" item opens the dialog, so the item that was focused is gone before the modal can note it, and without a target focus would be dropped on close. Those callers pass the row's menu trigger (`menuRef.current?.querySelector('[aria-haspopup="menu"]')`, read while the menu is still mounted). Openers that stay mounted (bulk-action buttons) don't need it — the modal returns focus to whatever was focused when it opened. The value is per-open, never inherited from a previous `confirm()`.
- `confirmationModal` (React element): A ready-to-render `<ConfirmationModal />` already wired to the hook's state.

Pages still own their mutation logic and localized copy; this hook only eliminates the `modalState`/`openModal`/`closeModal`/`handleConfirm` plumbing and the manual `<ConfirmationModal />` props.

Used in `Pages.jsx`, `CollectionItems.jsx`, `CollectionItemForm.jsx`, `Menus.jsx`, `ExportHistoryTable.jsx`, and the OSS shell's `Projects.jsx` and `Themes.jsx`.

`ConfirmationModal` itself (shared by all three confirmation APIs) owns the keyboard while open: a capture-phase `document` listener swallows every key except Escape (cancel), Tab (trapped inside the dialog), Enter and Space, so page-editor shortcuts, Escape-listening drawers and a browser Ctrl/Cmd+S cannot act behind it. With two dialogs open only the newest answers keys. Focus moves to Cancel on open and returns on close to `returnFocusTo` or the previously focused element, skipping a target that has left the DOM. A window-capture keydown listener would fire before this guard, so none may be registered (a repo test, `noCaptureKeydown`, enforces it).

### `useConfirm` (`packages/editor-ui/src/components/ui/ConfirmProvider.jsx`)

App-level confirmation dialog. It is one surface per window, so the **shell** mounts `ConfirmProvider` once — the OSS app root wraps the whole router with it (editor routes and picker routes alike), and every embedding shell mounts its own — exactly the way `ToastContainer` is handled. `EditorProvider` deliberately does not mount one; a shell that forgets gets a render-time throw from `useConfirm()` ("must be used within a <ConfirmProvider>"), and `app/src/__tests__/confirmProviderMount.test.jsx` proves the OSS mount tree-level, and `confirmProviderCoverage.test.js` pins the absence of one in `EditorProvider`. `useConfirm()` returns `confirm(options) => Promise<boolean>` — `true` on confirm, `false` on cancel/Escape/backdrop. The returned promise also carries `.cancel()`, which closes the dialog and resolves `false`, but only while that request is still the open one — so a caller unmounting mid-prompt cleans up without closing someone else's dialog. Opening a second dialog supersedes the first, resolving it `false` rather than leaving its caller awaiting forever.

Use this when the asking code is not a component that renders (side-effect-only hooks like the navigation guards). Pages with a visible destructive action should keep using `useConfirmationAction`, which returns an element they render themselves.

**Why it exists**: `window.confirm()` is unusable in the Electron build. On Windows the native dialog leaves the window believing it lost focus, so every input goes dead until the user alt-tabs away and back — an upstream bug reported since 2019 and still open. The canonical issue is [electron#31917](https://github.com/electron/electron/issues/31917) (the maintainers consolidated the duplicates into it in 2026-08 — [#41603](https://github.com/electron/electron/issues/41603) and [#19977](https://github.com/electron/electron/issues/19977) are closed as dupes); [#40212](https://github.com/electron/electron/issues/40212) is the formally confirmed variant. A candidate fix, [electron#50770](https://github.com/electron/electron/pull/50770), is open but unmerged and untested on Windows. Reproduced on Electron 40 / Windows 11 (not rechecked since the move to Electron 45), not on macOS. Whether or not that PR lands, never calling the native dialog is the only fix that does not depend on the user's Electron version. The guards' `beforeunload` layer is unchanged: in **web builds** it triggers the browser's own leave-page prompt on tab close/refresh (a browser dialog, not `window.confirm()`, and not affected by the Electron bug). In the **Electron build**, Electron shows no `beforeunload` prompt. The main process catches the objection on close or quit and has the page ask in this same in-app dialog ("Discard changes" / "Keep editing"); see `docs-llms/core-electron.md` (Error Handling).

## Navigation & Protection Hooks

### `useNavigationGuard` (`packages/editor-ui/src/hooks/useNavigationGuard.js`)

Provides comprehensive navigation protection to prevent users from losing unsaved changes when attempting to leave the page editor.

#### Purpose

Implements a two-layer protection system for preventing accidental data loss during navigation:

1. **Browser Navigation Protection**: Prevents tab closing, URL changes, and browser navigation
2. **Internal Navigation Protection**: Provides guarded navigation for React Router

#### Usage

```javascript
import useNavigationGuard from "../hooks/useNavigationGuard";

function PageEditor() {
  // Hook has no return value - it works automatically via side effects
  useNavigationGuard();

  // The hook integrates with the saveStore to check for unsaved changes
  // and blocks navigation automatically when there are pending changes

  return <div>{/* Component content */}</div>;
}
```

#### API Reference

**Parameters:** None

**Returns:** None (void) — manages navigation protection via side effects only

**How It Works:**

- Integrates with `saveStore` to check for unsaved changes
- Uses React Router's `useBlocker` to intercept navigation
- Awaits the app-level `useConfirm()` dialog when blocking navigation; on confirm it calls `saveStore.reset()` (which also discards the theme draft) and proceeds
- Blocks a change of pathname **or** search, so switching pages in the editor (`?pageId=`) or changing `?language=` is guarded too
- Unmounting mid-prompt (a project switch tearing down the editor) cancels the open dialog
- Uses the `beforeunload` event for browser navigation protection

#### Integration Points

Called only from `PageEditor.jsx`; because `useBlocker` intercepts every router navigation, that one call also covers the sidebar and the top bar's page switcher and language menu.

This hook is purpose-built for the page editor's `saveStore`. Form pages (Projects, Pages, Menus, Settings) use the form-state variant below instead.

### `useFormNavigationGuard` (`packages/editor-ui/src/hooks/useFormNavigationGuard.js`)

A simplified navigation guard for form pages, driven by a single dirty-state boolean plus an optional bypass ref.

#### Purpose

Provides streamlined navigation protection for form-based pages where the dirty state is tracked by the page (typically `react-hook-form`'s `isDirty`). Unlike `useNavigationGuard`, it does not read `saveStore`.

#### Usage

```javascript
import { useRef } from "react";
import useFormNavigationGuard from "../hooks/useFormNavigationGuard";

function ProjectForm() {
  const {
    formState: { isDirty },
  } = useForm();
  const skipRef = useRef(false);

  // Protect against navigation when the form is dirty.
  useFormNavigationGuard(isDirty, skipRef);

  // Set skipRef.current = true immediately before a programmatic navigate()
  // (e.g. after a successful save) to bypass the guard for that transition.
}
```

#### API Reference

**Parameters:**

- `hasUnsavedChanges` (boolean): Whether the form has unsaved changes.
- `skipRef` (`React.RefObject<boolean>`, optional): A ref that, when `true`, bypasses both layers of the guard. Used to allow programmatic navigation after a save without prompting. Defaults to `null` (no bypass).

**Returns:** Nothing — both protection layers are wired via side effects.

#### Key Features

- **Layer 1 — Browser protection**: `beforeunload` handler blocks tab close / refresh / external URL changes while dirty (and `skipRef` is not set). In the desktop app the same objection makes a close or quit ask in the in-app dialog (see `useConfirm` above).
- **Layer 2 — Internal protection**: `useBlocker` blocks React Router navigation while dirty and the location is actually changing; awaits the app-level `useConfirm()` dialog and proceeds or resets accordingly. Because the prompt is async, the blocker simply stays `"blocked"` until the user answers.
- **Bypass**: `skipRef.current === true` short-circuits both layers.

Most pages consume this indirectly through `useGuardedFormPage` rather than calling it directly.

### `useGuardedFormPage` (`packages/editor-ui/src/hooks/useGuardedFormPage.jsx`)

Standardizes the shell around guarded form pages: it owns the `skipRef`, wires `useFormNavigationGuard`, and exposes a guard-bypassing navigate plus a dirty-dot title helper. Pages keep ownership of their dirty state, submission logic, and toast behavior.

#### API Reference

**Parameters:**

- `hasUnsavedChanges` (boolean): Whether the form has unsaved changes.

**Returns:**

- `navigateSafely(to, options?)` (function): Sets the internal `skipRef`, calls React Router `navigate(to, options)`, then resets the ref in a `queueMicrotask` so the guard re-arms even when navigation keeps the component mounted (e.g. a slug-change `replace`). Use after a successful save or on cancel.
- `getDirtyTitle(title)` (function): Wraps a title string/node with the pink dirty-dot indicator when `hasUnsavedChanges` is true.

Stay-in-place pages (`Settings.jsx`, App Settings) that don't navigate after save simply ignore `navigateSafely` — the guard still works from `hasUnsavedChanges` alone.

#### Used In

- `PagesAdd.jsx`, `PagesEdit.jsx`
- `MenusAdd.jsx`, `MenusEdit.jsx`, `MenuStructure.jsx`
- `CollectionItemAdd.jsx`, `CollectionItemEdit.jsx`
- `Settings.jsx`

### `useListLanguage` (`packages/editor-ui/src/hooks/useListLanguage.js`)

The language tab of a content list (pages, collection items, menus), kept in the URL as `?language=` so that coming back to the list lands on the tab the user left: the browser's back button returns to a URL that names it, and every back, Cancel and after-create link from a page, item or menu names that content's language (`pagesListHref`, `itemsListHref`, `menusListHref` in `lib/contentRoutes.js`). Returns `[language, setLanguage]`.

- A URL with no language shows the optional `fallback`, else the default language. Choosing a tab always writes it, the default included, so "no language" means "not said".
- A code the site does not have (a removed language, a hand-typed URL) is dropped from the URL. A fallback tab is written into it. Both replace the history entry, as does choosing a tab, so back leaves the list rather than stepping through its tabs.
- A single-language site ignores the parameter.

### `useTranslationVersions` (`packages/editor-ui/src/hooks/useTranslationVersions.js`)

Groups a list holding every language's pages or items into translation groups (by `translationGroupIdOf`) and creates a missing version. Takes `{ entries, defaultLanguage, createVersion, onCreated, afterCreate?, keys? }` and returns `{ siblingsOf(entry), createIn(entry, targetLanguage), pendingKey }`: `siblingsOf` maps language → entry for the entry's group, `createIn` calls `createVersion` and toasts the error if it fails; on success it records the version, toasts success, runs `afterCreate` (work that must happen wherever the user now is, such as refreshing the list and caches), and calls `onCreated` (usually a navigation) only if the user has neither left the screen nor navigated anywhere since the click, so a slow creation never pulls them back; `pendingKey` (`<id>:<language>`) marks the creation in progress. A created version is patched into the groups until `entries` itself carries it, so a navigation cancelled by a guard cannot offer the same version again. Feeds the pages and collection lists, `LanguageMenu` in the page editor's top bar, and the collection item form.

### `useStaleActiveProjectDetection` (`packages/editor-ui/src/hooks/useStaleActiveProjectDetection.js`)

OSS single-tenant only, mounted by the shell in the editor scope. On every focus/visibility regain it asks the server for the active project and sets or clears the "project" warning in `staleProjectStore` (rendered by `StaleProjectCurtain`), so re-activating this project elsewhere and returning dismisses the curtain. No polling. A removed-language warning (raised by `saveStore`, shown by `StaleLanguageBanner`) is left alone by the probe, and comes back when a project warning covering it clears. `isActiveProjectStale` is exported for tests.

### `useThemeUpdateSync` (`packages/editor-ui/src/hooks/useThemeUpdateSync.js`)

Mounted once by the shell, above every route. When another tab of the same browser applies a theme update (`lib/themeUpdateChannel.js`), it drops what this tab keeps from that project's theme (`dropThemeDerivedData`), and the sidebar, link pickers and icon fields on screen read it again. It then calls `refreshAfterThemeUpdate` (`lib/refreshAfterThemeUpdate.js`) for what the editor, Site settings and the previews hold, and shows a message when an unsaved edit could not be kept ([Theme updates](theme-updates.md)). The server answers those reads for its active project, so while another project is the active one, or the check fails, the update waits and is tried again when the active project changes or the tab regains focus. A refresh that could read only part of the updated theme is tried again the same way. A screen or cache whose own read failed says so with `reportThemeRefreshFailed` (`lib/themeUpdateListeners.js`; a `useOnThemeUpdate` callback returns `false`), and then only those reads are made again, not the editor's.

### `useOnThemeUpdate` (`packages/editor-ui/src/hooks/useOnThemeUpdate.js`)

Runs a callback while mounted, each time a theme update was applied to the open project, in this tab or another; `{ anyProject: true }` is for a screen that lists every project. A screen uses it to load its list again in the background: keep what is shown until the answer arrives, and if it fails, show no spinner and no error. Where two loads can overlap, `createLoadOrder` (`lib/loadOrder.js`) keeps an older answer from replacing a newer one.

## Selection & Shortcut Hooks

### `usePageSelection` (`packages/editor-ui/src/hooks/usePageSelection.js`)

Manages multi-item selection state for bulk operations, designed for page management but with reusable patterns.

#### Purpose

Provides selection state management for list interfaces that support bulk operations like deletion, with features like select-all and visual feedback.

#### API Reference

**Returns:**

- `selectedPages` (array): Currently selected page IDs
- `togglePageSelection(pageId)` (function): Toggles selection state for a specific page
- `selectAllPages(pageIds)` (function): Selects all pages from the provided ID array
- `deselectPage(pageId)` (function): Removes one id if present, never adds. Called after a row-menu delete so a deleted page cannot linger in the selection
- `deselectPages(pageIds)` (function): Removes the given ids. A bulk delete prunes only the ids it submitted, so rows selected while the request ran stay selected
- `clearSelection()` (function): Clears all selected pages
- `isAllSelected(pages)` (function): Returns true if all provided pages are selected

#### Integration

- **Pages Interface**: Used in `Pages.jsx` for bulk page operations
- **Bulk Operations**: Powers bulk deletion and other multi-page actions

`CollectionItems.jsx` keeps its own slug selection with the same pruning rules (functional filters over the deleted slugs).

### `useDeleteKeyShortcut` (`packages/editor-ui/src/hooks/useDeleteKeyShortcut.js`)

Editor-wide keyboard shortcut: <kbd>Delete</kbd> / <kbd>Backspace</kbd> removes the currently selected block or widget in the page editor.

#### API Reference

**Parameters:** None

**Returns:** None — registers a single `keydown` listener for the editor's lifetime.

#### Behavior

- Ignores the keystroke when a modifier (`meta`/`ctrl`/`alt`) is held or when the event target is an editable field — `isEditableTarget()` treats `INPUT`/`TEXTAREA`/`SELECT` and any `contentEditable` element as off-limits, so text editing keeps its Backspace.
- `resolveDeleteTarget()` decides what to remove from the current `widgetStore` selection: a selected block wins over its parent widget; `header`/`footer` are singletons and cannot be deleted (only their blocks can).
- Block deletes on a global widget (`header`/`footer`) persist via `saveStore.markWidgetModified`; block deletes on a page widget set `setStructureModified(true)`; widget deletes go through `deleteWidget`, which already signals the structure flag.
- Selection and store actions are read fresh from the stores on every keystroke (`useWidgetStore.getState()`), so the listener is registered once and never goes stale.

Both `isEditableTarget` and `resolveDeleteTarget` are exported for unit testing. Used in `PageEditor.jsx`.

## Layout Hooks

### `useStickyActionBar` (`packages/editor-ui/src/hooks/useStickyActionBar.js`)

Detects when a `position: sticky; bottom: 0` action bar is floating over scrollable content, so the caller can show a drop shadow only while it floats.

#### API Reference

**Parameters:**

- `deps` (array, optional): Re-establish the observer when these change (e.g. a collapsible section that alters the form's scroll height, or async content that loads after mount). Defaults to `[]`.

**Returns:**

- `sentinelRef` (`React.RefObject<HTMLElement>`): Attach to a 1px element placed **immediately after** the sticky bar in the DOM.
- `isStuck` (boolean): True while the bar is covering content (the sentinel is out of view).

#### Behavior

An `IntersectionObserver` watches the sentinel and roots on the actual scrolling ancestor (the app shell's `overflow-y-auto` container), not the window, since the form scrolls inside an inner container. When the sentinel — only visible at the very bottom or when the form is too short to scroll — leaves the viewport, `isStuck` flips true.

Used in `PageForm.jsx` and `CollectionItemForm.jsx`.

## Media Management Hooks

The media library is built from six cooperating hooks. They are documented in full in [Media Library](core-media.md); the one-line roles:

- `useMediaState` (`packages/editor-ui/src/hooks/useMediaState.js`) — core state, data loading, view-mode persistence, and search filtering for the media library.
- `useMediaUpload` (`packages/editor-ui/src/hooks/useMediaUpload.js`) — file upload operations with per-file XHR progress and toast feedback; uploaded files go to the top of the list (and the shared media cache), matching the library's newest-first order.
- `useProjectLimits` (`packages/editor-ui/src/hooks/useProjectLimits.js`) — reads `GET /limits` (per-project module cache) to expose `maxUploadBytes` / `maxSizeMB` for upload drop zones and client-side per-file size checks (Media page, media picker drawer, image/file setting inputs).
- `useMediaSelection` (`packages/editor-ui/src/hooks/useMediaSelection.js`) — file selection and deletion workflows, with usage-protection validation via `useConfirmationModal`.
- `useMediaUsageTitles` (`packages/editor-ui/src/hooks/useMediaUsageTitles.js`) — the titles the "Used in" labels show, from the page list and every collection's items. When the page list can't be loaded it keeps only the global labels and calls `onError`, and the library shows a toast saying the labels show raw references.
- `useMediaMetadata` (`packages/editor-ui/src/hooks/useMediaMetadata.js`) — metadata-edit drawer state and saving (alt text, title, caption; these three are per language, sent with `?language=`) plus image viewing.

See [Media Library](core-media.md) for the full architecture, API, and usage-protection rules.

## Export Management Hooks

### `useExportState` (`packages/editor-ui/src/hooks/useExportState.js`)

Centralizes all export-related state for the static-site export system — project validation, export-history loading (with stale-response protection on project switch), max-versions from app settings, and last-export tracking. It is the primary hook for `ExportSite.jsx`.

Full behavior, history shape, and stale-response handling are documented in [Export System](core-export.md).

## App Settings Hooks

### `useAppSettings` (`packages/editor-ui/src/hooks/useAppSettings.js`)

Manages global application settings with schema-driven validation, nested dot-notation paths, change tracking, and save/cancel logic. Used by the App Settings page.

Full behavior is documented in [App Settings](core-appSettings.md).

### `useFormatDate` (`packages/editor-ui/src/hooks/useFormatDate.js`)

Formats dates using the current app-level date format from `useAppSettings()`.

#### Purpose

Removes repeated `useAppSettings()` wiring from list/history surfaces that only need to format timestamps for display. The low-level formatting logic lives in `packages/editor-ui/src/utils/dateFormatter.js`; this hook supplies the app-aware format string and a memoized formatter.

#### API Reference

**Returns:**

- `dateFormat` (string): The active app-level date format (`settings.general.dateFormat`), falling back to `DEFAULT_DATE_FORMAT`.
- `formatDate(date)` (function): Formats a `Date`, ISO string, or timestamp using the current app setting.

#### Used In

- List/history surfaces such as `Projects.jsx`, `Pages.jsx`, `Menus.jsx`, `ExportHistoryTable.jsx`, and media list rows.

## Collection Data Hooks

Two thin data-loading hooks for collections, mirroring the `useAppSettings` per-project pattern. See [Collections](core-collections.md) for the data model.

### `useCollections` (`packages/editor-ui/src/hooks/useCollections.js`)

Loads the active project's collection schemas. Per-project module-level cache (1-minute TTL, in-flight dedup).

**Returns:** `{ schemas, loading, error, refetch }`. `refetch()` forces a fresh fetch, bypassing the cache.

**Named export:**

- `invalidateCollectionSchemas(projectId)` — drops the project's cached schemas when they changed outside the editor's own writes (a theme update replaces `collection-types/`). Every mounted `useCollections` of that project, the sidebar included, reads them again with one shared request, keeping the current schemas on screen until the answer arrives.

Each hook applies only its latest read, so an older read answering late never replaces newer schemas on screen; switching projects or unmounting also stops an earlier read from updating that hook. A read that an invalidation or a manual `refetch()` superseded does not fill the cache either.

### `useCollectionItems` (`packages/editor-ui/src/hooks/useCollectionItems.js`)

Loads the items of a single collection type. Unlike schemas, item lists are **not** cached across navigations — list pages mutate them frequently, so each mount fetches fresh.

Only the newest load updates `items`, `loading` and `error`: a load still running when the type, project or language set changes (or the screen unmounts, or `refetch` starts another) is discarded. `refetch` keeps one identity and always loads for the current type, project and languages, so a caller holding it from an earlier render (an edit that finishes after the user moved on) cannot load what that render saw. After the hook unmounts, `refetch` does nothing. `CollectionItems` also renders one screen per collection (keyed by type), so a pending refresh or an open delete confirmation from one collection cannot act on the next; an edit already sent still finishes on the collection it was made in. The language tab being viewed lives in the URL (`useListLanguage`), and the last one shown is held above that key, so it carries over between collections even though the sidebar's collection links name no language.

**Parameters:** `type` (collection type slug), `params` (optional query params: sort, invalid, limit, offset).

**Returns:** `{ items, loading, error, refetch }`.

## Link Target Hook

### `useLinkTargets` (`packages/editor-ui/src/hooks/useLinkTargets.js`)

Loads the link-target options for the active project — all pages plus the items of every `hasItemPages` collection, in **every** language of the site — as a flat, grouped option list the shared `<Combobox>` renders (per language, a "Pages" group then one group per collection, each A–Z). Every option carries its `language`, which the picker uses for its language filter and badges.

#### Purpose

Powers the link picker in `LinkInput.jsx`, the richtext internal-link picker (`RichTextInput.jsx`) and the menu editor (`MenuEditor`). Each option carries a stable `value` that is a **uuid**, so a stored link reference survives renames; the rendered `href` is re-derived at render time from the uuid, so a briefly-stale picker label can never produce a wrong link. Collection-item options additionally carry `collectionType`, `slugPrefix`, and `slug`.

#### API Reference

**Returns:**

- `options` (array): Grouped option objects. Page options have `{ value: uuid, label, slug, isPage, group: "Pages", language }`; collection-item options have `{ value: uuid, label, isCollectionItem, collectionType, slugPrefix, slug, group, language }`.
- `loading` (boolean): True while a load is in flight, the first one or a retry.
- `failed` (boolean): True when the load couldn't read everything: the page list, the collection list, or some collection's items. The options keep what was read, and each picker shows `LinkTargetsNotice` ("Some pages and items couldn't be loaded…") with **Try again**; a link already set is kept as it is.
- `stale` (boolean): True with `failed` when the list was complete before and only a reload failed. The picker keeps the options it had for whatever couldn't be read, and the notice says the list may be out of date.
- `retry` (function): Loads again in every mounted picker, so **Try again** in one clears the notice in all of them.

**Named export:**

- `invalidateLinkTargetsCache(projectId?)` — drops the cached targets so the next load refetches, and has that project's mounted pickers load again, keeping their options on screen meanwhile. Call after creating, renaming, or deleting a page or collection item, or after a theme update, so a new target appears in the picker immediately instead of after the TTL. Clears one project when given an id, or all projects when omitted.

#### Caching

- Module-level cache (1-minute TTL) keyed by project **and** its language list (adding, removing or reordering languages changes the answer under the same project id), shared across all pickers, so the many link inputs a page can host don't each refetch.
- Single in-flight promise per project deduplicates concurrent loads.
- A load that was in flight when the cache was invalidated still answers the picker that started it, but doesn't refill the cache, so the next picker loads afresh.
- A load that couldn't read everything isn't cached either, so the next picker asks again.

#### Used In

- `LinkInput.jsx` (settings link picker)
- `MenuEditor/index.jsx` (menu link picker)
- Cache invalidated from `PagesAdd.jsx`, `PagesEdit.jsx`, `Pages.jsx`, `CollectionItemAdd.jsx`, `CollectionItemEdit.jsx`, and `CollectionItems.jsx` after writes.

## Theme Locale Hook

### `useThemeLocale` (`packages/editor-ui/src/hooks/useThemeLocale.js`)

Fetches the active project's theme locale JSON for the current language and provides a `tTheme()` resolver for `tTheme:`-prefixed i18n keys used in widget schemas.

#### Purpose

Widget `schema.json` files typically use `tTheme:`-prefixed keys for displayName, label, description, and option labels instead of plain English strings. This hook loads the active project's copied theme locale files and returns a resolver that translates those keys into localized strings at runtime. Non-prefixed strings are returned unchanged, so simpler one-off themes can use direct labels.

#### API Reference

**Returns:**

- `tTheme(str)` (function): If `str` starts with `tTheme:`, strips the prefix and walks the dot-path through the loaded locale object to return the translated string. Non-prefixed strings are returned as-is.

The pure resolver `resolveThemeKey(str, locale)` is exported separately so it can be unit-tested without React.

#### Caching

- Module-level locale cache keyed by `projectId:lang`, shared across all component instances via `useSyncExternalStore`.
- 5-minute staleness window before re-fetching.
- **Stale-while-revalidate**: when the cache expires, stale data keeps being served while the re-fetch runs in the background, preventing a flash of raw keys between expiry and fetch completion.
- Single in-flight promise (tracked at module level) deduplicates concurrent fetches across instances.
- **Refresh after a theme update**: `invalidateThemeLocale(projectId)` marks every language of that project stale and refetches wherever the hook is mounted, keeping the old labels until the new ones arrive; a per-project generation stops a fetch begun earlier from storing its older answer, and a failed reply never replaces cached labels. `projectManager.applyThemeUpdate` calls it after a successful update, through `forgetThemeDerivedData` (see [Theme Updates](theme-updates.md#what-an-update-clears)); an embedding app that applies updates through its own request calls `forgetThemeDerivedData` too.
- **Developer-mode invalidation**: on first use the hook reads `/api/settings` once; if `developer.enabled` is true the cache is always treated as stale (`isStale()` returns true), so theme/locale edits show up without waiting out the TTL.
- Backend endpoint: `GET /api/themes/project/:projectId/locales/:lang` (served by `themeController.js`).
- Locale source: the project's copied `data/projects/<folder>/locales/`, merged server-side over the core widget locales in `packages/core/src/widgets/locales/` (the `themeController.js` `loadMergedLocale` / `CORE_WIDGET_LOCALES_DIR` path); requests for a missing language fall back to English.

#### Used In

About a dozen components, including the page editor's `SettingsPanel`, `ThemeSelector`, `ThemeSettingsSection`, `PreviewPanel`, `WidgetSelector`, `BlockSelector`, `WidgetItem`, `FixedWidgetItem` and `BlockItem`, plus `SettingsRenderer`, the Theme Settings `SettingsPanel` and `CollectionItemForm`.

---

## Hook Design Patterns

### Common Patterns

1. **Separation of Concerns**: Each hook handles a specific aspect of functionality
2. **Reusability**: Hooks are designed to be reusable across different components
3. **State Isolation**: Each hook manages its own state without interfering with others
4. **Error Handling**: Comprehensive error handling with user feedback
5. **Integration Points**: Hooks are designed to work together when needed (e.g. `useConfirmationAction` over `useConfirmationModal`, `useGuardedFormPage` over `useFormNavigationGuard`)

### Best Practices

- **Single Responsibility**: Each hook has a clear, single purpose
- **Predictable APIs**: Consistent naming and return patterns across hooks
- **Performance**: Module-level per-project caches and in-flight dedup where data is project-scoped (`useCollections`, `useLinkTargets`, `useThemeLocale`)
- **Testing**: Pure helpers (`resolveThemeKey`, `resolveDeleteTarget`, `isEditableTarget`) are exported for unit tests

---

**See also:**

- [App Settings](core-appSettings.md) — settings managed by `useAppSettings`
- [Export System](core-export.md) — export functionality using `useExportState`
- [Media Library](core-media.md) — media management using the media hooks
- [Collections](core-collections.md) — data model behind `useCollections` / `useCollectionItems` / `useLinkTargets`
- [Page Editor](core-page-editor.md) — editor functionality using the navigation guards and delete shortcut
- [Themes](core-themes.md) — theme locale files resolved by `useThemeLocale`
