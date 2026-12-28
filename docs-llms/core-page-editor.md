# Page Editor (`PageEditor.jsx`)

## Overview

The `PageEditor` is the primary component for building and editing pages within the application. It serves as a central orchestrator, bringing together various UI panels, modals, and state management stores to provide a comprehensive visual editing experience.

The editor's interface is divided into three main columns: a component list on the left, a live preview in the center, and a settings panel on the right. It supports a real-time preview that updates as you modify widgets and settings.

> **Library note.** The page editor now ships inside the `@widgetizer/editor-ui` package (`packages/editor-ui/src/`), mounted by the OSS shell and embeddable in a host. Its API calls route through the `apiBase` singleton via `editorFetch` (auto-injecting `X-Project-Id`) and its internal links resolve through `useEditorPath`, so the editor is host-agnostic. See [Packages & Adapter Architecture](core-packages.md#the-editor-ui-library-seams).

## Component Structure

The `PageEditor` is composed of several specialized child components, each with a distinct responsibility:

- **`EditorTopBar`**: Located at the top of the page. Left to right: a back-to-pages button (to the list tab of the page's language); a page switcher dropdown listing the pages of the language being edited (with a pink dot on the current page when it has unsaved page changes, and a "New page" entry); the language menu (`LanguageMenu`, multilingual sites only) that opens this page's version in another language or creates a missing one through `useTranslationVersions`; the `ThemeSelector` (passed as `children`, a "Settings" dropdown of theme-setting groups with its own unsaved dot); a desktop/mobile preview switcher (persisted in `localStorage.editorPreviewMode`); the Preview button (a reusable browser tab on the web, a dedicated preview window in Electron); Undo/Redo; and the Save button, which reads "Saving..." while a save runs and is disabled when nothing is unsaved. A failed manual save shows an error toast (a dedicated message when an image it uses has left the media library), and a save refused because saving is suspended says so. A `pageEditorActions` slot at the far right takes shell-provided actions; the OSS app leaves it empty. Fully localized.

- **`WidgetList`**: The left-hand panel that displays the hierarchical structure of all widgets and their inner blocks for the current page. It's the main interface for:
  - Selecting widgets or blocks for editing.
  - Reordering widgets and blocks via drag-and-drop.
  - Adding, duplicating, and deleting widgets.
  - Adding blocks to a widget.

- **`PreviewPanel`**: The central panel that renders a live, interactive preview of the page. It works declaratively. Instead of being told _how_ to change, it simply receives the latest application state from the editor and uses a central `updatePreview` function to synchronize the `<iframe>`'s DOM. Link navigation is intercepted to avoid leaving the editor while still allowing widget/block selection. `PreviewPanel` is mounted **only** in the in-editor live preview; the standalone site preview uses a separate headless flow (`SitePreviewLayout` + `PagePreview` + `PreviewStage`, see "Previewing a Page" below).

- **`SettingsPanel`**: The right-hand panel. When a widget or block is selected, this panel dynamically displays the relevant configuration options based on its schema. All changes made here are immediately applied to the selected component and reflected in the preview. Schema labels that use `tTheme:` prefixed keys are resolved at render time through the `useThemeLocale` hook's `tTheme()` function. Link settings (`LinkInput`) and richtext settings (the `RichTextInput` internal-target picker, `allowInternalLinkTargets`) can point at any page or item page in any of the site's languages (`useLinkTargets`); the stored reference is a uuid, so it follows renames. The editor's `SettingsPanel` offers both for widget, block, header/footer and theme settings alike.

- **`WidgetSelector`**: A modal dialog that opens when the user wants to add a new widget to the page. It presents a list of available widgets to choose from.

- **`BlockSelector`**: Similar to the `WidgetSelector`, this modal allows the user to add a nested block (e.g., a slide in a carousel, a column in a grid) to a compatible widget.

- **`ThemeSelector`**: The top-bar "Settings" dropdown. Choosing a group sets `selectedThemeGroup` in `useWidgetStore`, and the `SettingsPanel` then edits that theme-settings group in place; theme edits share the page's undo history and save with it.

Widget and block deletion (context menu or <kbd>Delete</kbd>/<kbd>Backspace</kbd> via `useDeleteKeyShortcut`) does not ask for confirmation — undo restores it.

## State Management and Data Flow

The `PageEditor` does not manage complex state internally. Instead, it relies on a set of [Zustand](https://github.com/pmndrs/zustand) stores for centralized, modular state management. This keeps the component lean and focused on orchestration.

- **`useProjectStore`**: Manages the currently active project. The editor requires an active project to know which database or context to load the page from.
- **`usePageStore`**: Responsible for fetching and holding the core page data itself, including its name and the top-level list of widgets it contains.
- **`useWidgetStore`**: Manages all state related to widgets. This includes loading the available widget schemas, tracking the currently selected widget/block, and handling all actions for manipulating widgets and blocks (add, delete, update settings, reorder, etc.).
- **`useThemeStore`**: Canonical owner of theme settings for the active project. Both the Settings page and the editor read/write through this store.
- **`usePageStore`**: Also holds `globalWidgets` plus a thin `themeSettingsSnapshot` used only so theme edits participate in the editor's unified undo/redo history.
- **`saveStore.js`** (exported as `useAutoSave`): A critical store that manages the saving mechanism. It tracks whether there are unsaved changes and performs automatic background saves, reducing the need for constant manual saving.

## Core Workflows

### Loading a Page

1.  The `PageEditor` mounts and reads the `pageId` from the URL search parameters.
2.  A `useEffect` hook, dependent on the `pageId` and the current active-project identity, triggers the data loading functions from the relevant stores. Project switches are also handled one level higher: `RequireActiveProject` remounts the workspace subtree by project ID, and the OSS shell resets project-scoped singleton stores via `projectSwitchCoordinator`.
3.  It calls `usePageStore.getState().loadPage(pageId, language)` to fetch the page structure, with `language` taken from the URL's `?language=`.
4. Simultaneously, it calls `useWidgetStore.getState().loadSchemas(language)`. `pageStore.loadPage()` fetches page data and that page language's global widgets (`readGlobalWidgets`), then ensures `themeStore` has theme settings for the same project before capturing a history snapshot for undo/redo. Project-switch store reset is coordinated by the OSS shell's `projectSwitchCoordinator`.
5.  Before loading, it calls `useAutoSave.getState().resumeSaving()`: a page load is a new editing session, so saving suspended by a removed language (see Saving Changes) is re-enabled and its banner cleared.
6.  While data is being fetched, a `LoadingSpinner` is displayed.
    If the widget schemas fail to load, the editor shows that failure, with **Back to Pages** and a **Try again** button that calls `loadSchemas` again, instead of the editor: without schemas there are no settings and nothing to insert, and the page would look as if it had no widgets.
7.  The editor renders inside `EditingLanguageProvider` with the loaded page's language.

### Editing a Widget

1.  A user clicks on a widget in the `WidgetList` or `PreviewPanel`.
2.  The `handleWidgetSelect` callback is invoked, which updates the `selectedWidgetId` in the `useWidgetStore`.
3.  The `SettingsPanel` listens for changes to `selectedWidgetId` and re-renders to show the settings for the newly selected widget.
4.  The user modifies a setting in the `SettingsPanel`. The `handleSettingChange` function is called.
5.  This function executes two key actions:
    - It calls `updateWidgetSettings()` from the `useWidgetStore` to update the data.
    - It calls `useAutoSave.getState().markWidgetModified()` to notify the save store that a change has occurred.
6.  The `PreviewPanel`, subscribed to all relevant stores, detects the state change.
7.  It triggers a master `updatePreview` function located in `packages/editor-ui/src/queries/previewManager.js`. This function intelligently diffs the new state against the previous state and applies only the necessary changes to the preview `<iframe>`. This ensures the preview is always a perfect, up-to-date reflection of the application state and resolves complex ordering and selection bugs.

#### Preview Update Messages

The preview iframe communicates via `postMessage`. For non-structural changes, `updatePreview` sends targeted messages instead of reloading:

| Message | When | What it does |
|---------|------|-------------|
| `MORPH_WIDGET` | Widget settings/blocks change | Fetches re-rendered widget HTML and replaces the DOM node |
| `UPDATE_CSS_VARIABLES` | Theme colors/fonts/scales change | Updates `<style id="theme-settings-styles">` with new CSS variable values |
| `LOAD_FONTS` | Font picker or CDN changes | Swaps the font stylesheet `<link>` to the URL the editor built (Google or Bunny, the same as the published page) |
| `UPDATE_STYLE_CLASSES` | Theme style settings change (shapes, card style, spacing, etc.) | Swaps body classes (e.g., `corner-sharp` → `corner-rounded`) to activate different CSS rulesets |
| `UPDATE_BODY_CLASS` | Header transparent setting changes | Toggles a CSS class on `<body>` (e.g., `transparent-header`) |
| `UPDATE_WIDGET_SETTINGS` | Simple text/image changes | Optimistic instant feedback before morph completes |

Handlers live in `packages/core/src/runtime/previewRuntime.js` (injected into the iframe).

#### Messages from the preview

The preview document runs the site's own scripts next to the runtime, so the editor treats everything it posts as untrusted. Every listener (`PreviewPanel`, `SelectionOverlay`, `SitePreviewLayout`) reads messages through `readPreviewMessage(event, iframe?)` (`packages/editor-ui/src/lib/previewMessages.js`): the sender's origin must be the preview's (`getPreviewTargetOrigin()`; an unparsable render base accepts nothing), the sender must be the panel's own iframe when one is passed, and the payload must match its type's shape — `PREVIEW_READY { themeReads }` (keys and strings capped at 256 characters, but no cap on the number of entries or the total size; what passes is copied into fresh objects, read once), `WIDGET_SELECTED`, `REORDER_WIDGET`, `NAVIGATE_PREVIEW`, `SCROLL_POSITION`. Listeners use only the payload it returns; anything else is dropped.

The editor never reads the frame's DOM or scroll position, because the frame may be on another origin. The editor-mode runtime reports `SCROLL_POSITION` on scroll (rAF-throttled) and once after `PREVIEW_READY`; `PreviewPanel` keeps the last value for the structural-reload and morph paths and sends it back with `RESTORE_SCROLL`. The runtime also keeps the view still itself across each widget swap.

The editor's preview frame carries `sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"`: no top navigation and no pop-ups, so a site script cannot take over the editor's tab. It binds only while the preview is cross-origin; a same-origin frame can reach the editor's document.

**Preview sessions (host-supplied).** A host may load each preview document under a session of its own. Its mint answers `{ token, session, absoluteExpiresAt, idleExpiresAt }` (deadlines in epoch milliseconds) instead of `{ token }`. Every new document goes through one coordinator (`lib/previewReload.js`). It runs one mint at a time: a reload asked for meanwhile waits, the answer it waited for is dropped unshown, and one follow-up mints from the editor's latest state, so the document in the frame is always the one whose session the coordinator holds. Each mint names the newest session as `replaces`, so overlapping reloads leave one live session. The coordinator echoes the shown document's session on widget re-renders as `X-Preview-Session` and keeps it alive with `startPreviewKeepAlive` (`queries/previewManager.js`): a touch every 5 minutes while the tab is visible, and a reload when the absolute deadline passes (visible), when the tab returns after it, or when the server answers 410. A re-render answered 410 morphs nothing and asks for that same reload; overlapping "session ended" signals cause one reload. The touch answer's deadlines are not kept: only a 410 says the session ended. A failed widget re-render falls back to one full reload, but a failed mint is not retried: `PreviewPanel` shows it in its error panel (a host's `code: "preview_capacity"` refusal as "too many previews are open") and updates nothing until the panel's button loads the preview again; meanwhile the keep-alive is off, so nothing reloads on its own. A mint that answers after the editor moved on (the change was undone) has still ended the shown document's session, so the frame reloads at once onto a live one. The OSS server returns no session, so none of this sends anything there.

**Transparent header sync:** When the header's `transparent_on_hero` setting is toggled, the editor sends an `UPDATE_BODY_CLASS` message to add/remove the `transparent-header` class from the iframe's `<body>`. The preview runtime also manages `header-scrolled` state on the header element after morphs, since the theme's scroll listener (`scripts.js`) references the pre-morph element. A persistent scroll listener in the runtime re-queries the current header element from the DOM to keep the transparent/solid transition working correctly.

### Previewing a Page

The editor provides a way to see a true, live preview of the page, exactly as an end-user would see it, free of any editor UI.

1.  The user clicks the **Preview** button in the `EditorTopBar`.
2.  In the web app, this opens or reuses a named browser tab at `/preview/:pageId`; on a multilingual site the language is spelled out as `/preview/page/:lang/:pageId` (a bare `/preview/el/contact` could not tell a language from a collection prefix). All opens go through `openPagePreview` (`lib/openSitePreview.js`).
3.  In Electron, the toolbar uses IPC to open or reuse a dedicated `BrowserWindow` for preview. New windows match the editor bounds with an offset; subsequent opens restore the window if minimized, then show and focus it.
4.  The `/preview` route is a persistent `SitePreviewLayout` (separate from the main editor layout) that owns the toolbar + iframe stage; its children resolve a render for it. `PagePreview` handles `:pageId`, `page/:lang/:pageId` and the numbered copies of a paginated listing page (`paged/:pageId/:pageNumber`, `page/:lang/:pageId/page/:pageNumber`); `CollectionItemPagePreview` handles `collection/:prefix/:slug` and `collection/:lang/:prefix/:slug` (`app/src/previewRoutes.jsx`).
5. These children are **headless one-shot resolvers** (they render `null`): `PagePreview` fetches the page data, mints a render token, and reports the resulting render src up to the layout via outlet context. `PagePreview` uses the headless preview flow instead of the live-edit `PreviewPanel`.
6.  `SitePreviewLayout` displays that src in a shared `PreviewStage` `<iframe>`, providing an accurate representation of the final published page. Because the layout is persistent, navigating page↔item never remounts the toolbar/iframe.
   Before the frame loads, `SitePreviewLayout` calls `detachPreviewFromOpener()` (`lib/openSitePreview.js`), which sets `window.opener` to `null`. The tab is opened by name so it can be reused, which rules out `noopener`; cutting the link from the preview side keeps the site's own scripts (theme code, pasted embeds) from navigating the editor tab. An embedding app that renders its own preview page calls it the same way.
7.  Internal links in the preview (`about.html`, `rooms/suite.html`, or their extensionless Clean-URLs forms `about`, `rooms/suite`, `./`) post `NAVIGATE_PREVIEW` up to `SitePreviewLayout`, which routes to the matching preview route (another page, a collection item, another language or a numbered listing page), while external links remain disabled.

### Saving Changes

The editor is designed to save changes automatically, providing a seamless user experience.

1.  Most actions that alter page data—such as editing a setting, adding a widget, or reordering the list—also call a corresponding function on the `useAutoSave` store (e.g., `markWidgetModified`, `setStructureModified`).
2.  These functions set internal dirty flags and also rely on deep comparison between current and original page/theme state so the `EditorTopBar` reflects the real save state after undo/redo operations. The saved copy is a JSON round trip, the form a save sends, and the current page and header/footer are compared in that same form, so a key holding `undefined` (which no save can store) never keeps the page dirty after a save or an undo/redo reconcile.
3.  The `useAutoSave` store implements a **debounced auto-save** strategy. Instead of a fixed interval, a 60-second timer is reset on every modification. This ensures that auto-saving only occurs after a period of inactivity, providing a smoother experience. A failed autosave is retried silently with backoff (the delay doubles per consecutive failure, capped at 10 minutes); a new edit resets the count.
4.  For immediate persistence, the user can also click the "Save" button in the `EditorTopBar` (or use the `Ctrl+S` / `Cmd+S` shortcut), which directly invokes the `save()` action. A refusal is shown through `saveFailureMessageKey`: an image no longer in the media library names the page or, when the site settings were the part refused (`savePart: "theme"` on the error), the site settings.
5.  One save runs at a time. A `save()` called while one is in flight joins a single queued follow-up that runs when it settles, and every caller gets that run's real outcome; a manual caller joining a queued autosave turns it manual, so its failure still reaches the caller.
6.  A save writes in two phases: the page and any changed header/footer in parallel (header/footer to the page's language), then theme settings through `themeStore.saveSettings`, which sends only the changed settings, keeps one theme save in flight, and on a conflict keeps the edits on top of the server's copy (see Undo/Redo below).
7.  Save results the store cannot show itself are set as flags and announced by `PageEditor` as toasts: `listingAnchorMoved` (the save moved a collection's listing anchor onto this page from the named pages), `mediaUsageStale` (saved, but image-usage records could not be updated — a warning, not a failure; `{ at, page, theme }` records which part carried it, so the notice names the page — its header, footer and areas included — the site settings, or both), `themeConflict`, and `themeValuesCorrected` (the server reset site settings it refused to their defaults; the toast names each one whose label it can show, worded as on the Site settings page by `describeThemeSaveWarning`).
8.  Saving stops for good in two cases. A project mismatch (another tab changed the active project) raises the stale-project curtain. A `LANGUAGE_REMOVED` refusal (the language being edited was removed from the site) sets `savingSuspended`: autosave stops, `save()` returns `{ status: "suspended" }` without a request, and the editor Layout shows a removed-language banner (`StaleLanguageBanner`) in the page flow above the editor. Edits are kept but cannot be saved; loading a page (`resumeSaving()`) ends the suspension.
9.  Leaving with unsaved changes and confirming the discard calls `reset()`, which also reverts the theme draft (`themeStore.discardDraft`). A save already in flight still lands; the saved values are then taken rather than reverted on top.

### Undo/Redo System

The Page Editor features a comprehensive undo/redo system powered by `zundo` (Zustand temporal state management).

- **Implementation**: The `usePageStore` is wrapped with `temporal` middleware to track page content, global widgets, and a theme snapshot.
- **Tracked Data**:
  - `page`: All widget settings and top-level page metadata.
  - `globalWidgets`: Changes to the header and footer widgets.
  - `themeSettingsSnapshot`: Theme-wide settings snapshot stored only for editor history; undo/redo pushes the restored snapshot back into `themeStore`.
- **UI Controls**: The `EditorTopBar` includes Undo and Redo buttons that reflect the current history state.
- **Keyboard Shortcuts**:
  - `Ctrl+Z` (or `Cmd+Z`): Undo
  - `Ctrl+Shift+Z` (or `Cmd+Shift+Z`) / `Ctrl+Y`: Redo
  - `Ctrl+S` (or `Cmd+S`): Save Changes
  - Undo/redo shortcuts are ignored while focus is in an input, textarea, select or contenteditable, so the field's own undo runs instead; `Ctrl+S` still works there.
- **History Management**:
  - The history is cleared whenever a new page is loaded to prevent cross-page undoing. Saving (manual or autosave) keeps it: undoing past a save makes the page dirty again, and autosave re-saves it.
  - Whenever `themeStore` takes the server's copy of the theme (a save response, a conflict refetch, a reconcile), it tells `pageStore.rebaseThemeHistory` what it expected the server to hold and what the server holds. Within one theme version, `applyThemeCorrections` swaps each value the server changed (a correction, or another screen's edit) into every history entry that still holds the expected value, so undoing an unrelated edit can't bring the old value back. With a different theme version, whose structure differs, each history entry becomes the new theme with the values that entry had changed on top.
  - A theme update applied in another tab gives every history entry the areas, header and footer the page now has (`pageStore.applyThemeUpdate`), so undo neither brings a removed shared area back nor takes a new one away. A step left with nothing to change, such as an edit to an area the theme no longer has, is dropped. The update is not an undo step itself, and raises `themeRevision`, which makes the preview render the page again.
  - A theme save refused because the settings changed elsewhere keeps the edits on top of the current settings; the editor announces it (`themeConflict` in `saveStore`) and autosave sends them.
  - Quick edits to one value — typing into a field, dragging a color or range — are one step. `pageStore`'s `handleSet` extends the last step instead of adding one when the change touches the same single value within 500 ms and nothing was undone, redone or cleared in between.
  - The system tracks up to 150 steps.
  - It intelligently handles state snapshots to ensure that only relevant data changes (and not loading/error states) are recorded.

### Navigation Protection (`useNavigationGuard`)

The page editor protects against accidental loss of unsaved changes when the user tries to leave the editor. The `PageEditor` activates this by calling `useNavigationGuard()` (in `packages/editor-ui/src/hooks/useNavigationGuard.js`); the hook operates entirely through side effects and returns nothing.

It layers a `beforeunload` listener (tab close, URL change, browser back/forward — effective in web builds only; the Electron shell overrides it and closes without a prompt) over React Router's `useBlocker` (in-app navigation), and only engages when the save store reports actual unsaved changes. In-app navigation prompts through the app-level `useConfirm()` dialog rather than `window.confirm` (which breaks focus in the Electron/Windows build — see [Custom Hooks](core-hooks.md)); on confirm-to-leave it resets the unsaved-changes state. For the full hook contract — both protection layers, the confirmation flow, and integration notes — see [Custom Hooks](core-hooks.md).

### Editing Global Widgets

The page editor supports editing global widgets (header and footer) alongside regular page widgets, providing a unified editing experience.

#### Global Widget Selection

Global widgets appear in the `WidgetList` component as fixed, non-draggable items:

- **Header Widget**: Displayed at the top of the widget list with a "Global Header" label
- **Footer Widget**: Displayed at the bottom of the widget list with a "Global Footer" label
- **Visual Distinction**: Global widgets use a different visual styling (grey background) to distinguish them from page widgets

#### Global Widget Settings

When a global widget is selected:

1. **Selection State**: Tracked separately from page widgets using `selectedGlobalWidgetId` in the widget store
2. **Settings Panel**: The `SettingsPanel` component detects global widget selection and loads the appropriate schema
3. **Settings Persistence**: Changes to global widget settings are saved using `updateGlobalWidgetSettings()` which updates the global widget data
4. **Real-time Updates**: Changes are immediately reflected in the preview panel

#### State Management

Global widgets are managed through the `usePageStore`:

- **Loading**: `loadPage()` reads the page language's global widgets alongside the page (`readGlobalWidgets`)
- **Storage**: Global widget data is stored in `pageStore.globalWidgets` object with `header` and `footer` properties (including `blocks` and `blocksOrder` when the widget schema defines block types)
- **Updates**: Changes trigger `updateGlobalWidget()` which maintains separation from page widget data

#### Block Support

Global widgets support blocks with the same `blocks`/`blocksOrder` data model as page widgets. When a global widget's schema defines block types (via the `blocks` array in `schema.json`), the editor displays full block management UI:

- **Rendering**: The `FixedWidgetItem` component renders blocks (add, reorder via drag-and-drop, delete, duplicate) when the widget schema has block definitions
- **Settings**: The `SettingsPanel` shows block-specific settings when a block within a global widget is selected
- **Store Operations**: All block operations (`addBlock`, `deleteBlock`, `reorderBlocks`, `updateBlockSettings`, `duplicateBlock`) in `widgetStore.js` work for both page widgets and global widgets via internal helpers (`isGlobalWidgetId()`, `getWidgetData()`, `setWidgetData()`)
- **Save**: Block changes to global widgets are tracked via `markWidgetModified("header"/"footer")` and saved through the existing global widget save path
- **Preview**: Block changes are reflected in the live preview immediately, same as page widget blocks

#### Key Differences from Page Widgets

- **Persistence**: Global widget changes affect every page in the same language; each language has its own header and footer
- **No Reordering**: Global widgets cannot be reordered or moved
- **Fixed Position**: Header always appears first, footer always appears last
- **Language-wide**: Changes apply to every page in that language, not just the current page
- **Blocks**: Fully supported — same block add/edit/reorder/delete/duplicate capabilities as page widgets

---

**See also:**

- [Page Management](core-pages.md) - Page CRUD operations
- [Custom Hooks](core-hooks.md) - `useNavigationGuard` and other hooks
- [Theming Guide](theming.md) - Widget schemas and settings
