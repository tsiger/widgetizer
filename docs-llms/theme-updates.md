# Theme Update System

This document describes the theme update system that allows theme authors to distribute improvements to projects using their themes.

## Overview

The theme update system enables:

- **Theme authors** to publish new versions of their themes
- **Users** to receive and apply theme updates to their projects
- **Safe updates** that preserve user content and customizations

## Core Concepts

### Two-Directory Architecture

Themes exist in two locations with distinct roles:

1. **Seed directory** (`themes/{name}/`) — The authored source that ships with the app. Checked into git. Read-only at runtime; never modified by the system.
2. **User data directory** (`data/themes/{name}/`) — The working copy where all runtime operations happen. Gitignored. Provisioned by copying the seed on first launch.

The `latest/` snapshot is only built in the **user data directory** — the seed stays clean (no generated files in source).

When `buildLatestSnapshot` runs, it first syncs any `updates/` folders from the seed into the user data directory, then builds `latest/` there.

> **Note.** Theme-update reads and writes go through direct `fs-extra` / `path` calls (the controller and service both `import fs from "fs-extra"`), **not** the scope-first storage adapter — this subsystem operates on the global `themes/` and `data/themes/` trees rather than per-project, scoped content. Source-directory and metadata resolution (`getThemeSourceDir`, `readThemeSourceMetadata`) is gated by a 5-second cache (`THEME_SOURCE_CACHE_TTL_MS = 5000` in `themeController.js`), so a freshly built `latest/` may take up to ~5s to become visible to readers; `buildLatestSnapshot` calls `invalidateThemeSourceCache(themeId)` to clear it eagerly.

The **seed directory** isn't limited to a single root: `THEMES_EXTRA_ROOTS` names additional seed roots that are searched *before* `THEMES_ROOT`. Multiple roots are separated by the OS path-list delimiter (`path.delimiter` — `:` on macOS/Linux, `;` on Windows), e.g. `THEMES_EXTRA_ROOTS=/srv/partner-themes:/srv/client-themes`. The first root containing `<id>/theme.json` owns that theme wholesale — its base version, `updates/`, `presets/`, and preset media all resolve from that root, not from `THEMES_ROOT`. `theme.json` is required to claim ownership. This is meant for an embedding host that wants to ship themes beyond the bundled set, or to intentionally shadow a bundled theme with its own version, without touching the seed directory's contents.

### Version Structure

Theme authors create update folders in the **seed** directory:

```
themes/                          # Seed directory (source, git-tracked)
  arch/
    theme.json                   # Base version (e.g., 1.0.0)
    layout.liquid
    screenshot.webp
    widgets/
    assets/
    locales/
    templates/
    menus/
    snippets/
    collection-types/
    updates/                     # Version update folders (partial updates)
      1.1.0/
        theme.json               # Required, version must match folder name
        widgets/
          new-widget/
      1.2.0/
        theme.json
        assets/
          updated-file.css
```

At runtime, the system builds a composed snapshot in the **user data** directory:

```
data/themes/                     # User data directory (runtime, gitignored)
  arch/
    theme.json                   # Copied from seed
    layout.liquid
    widgets/
    assets/
    locales/
    updates/                     # Synced from seed + any uploaded updates
      1.1.0/
      1.2.0/
    latest/                      # Materialized snapshot (auto-built here)
```

### Partial Updates (Delta Updates)

Each version folder in `updates/` contains **only the files that changed** in that version, not a complete theme copy. This makes authoring updates simple:

1. Create a new version folder (e.g., `1.1.0/`)
2. Add a `theme.json` with the matching version number
3. Add only the files that changed (new widgets, updated assets, etc.)
4. The system layers these on top of previous versions

### File Deletions

To **remove** files from previous versions, add a `deleted/` folder to your version update (in the seed). The structure inside `deleted/` mirrors the paths you want to remove:

```
themes/arch/updates/             # In the seed directory
  1.2.0/
    theme.json
    deleted/                     # Files/folders to remove
      widgets/
        deprecated-widget/       # This widget will be deleted from latest/
      assets/
        old-style.css            # This file will be deleted from latest/
```

**How it works:**

- Files inside `deleted/` are **placeholders** that mark specific files for deletion
- **Empty directories** in `deleted/` mean "delete this entire folder"
- **Non-empty directories** are just path containers (e.g., `deleted/assets/` won't delete `assets/`, only the files inside)

**Deletion eligibility:**

| Path            | Can be deleted? | Notes                  |
| --------------- | --------------- | ---------------------- |
| `assets/`       | ✅ Yes          | Theme infrastructure   |
| `widgets/`      | ✅ Yes          | Theme infrastructure   |
| `snippets/`     | ✅ Yes          | Theme infrastructure   |
| `locales/`      | ✅ Yes          | Theme infrastructure   |
| `layout.liquid` | ✅ Yes          | Theme infrastructure   |
| `collection-types/` | ✅ Yes      | Theme-owned schemas    |
| `templates/`    | ❌ No           | User content, add-only |
| `menus/`        | ❌ No           | User content, add-only |
| `pages/`        | ❌ No           | Protected user content |
| `uploads/`      | ❌ No           | Protected user content |

### Materialized Snapshot (`latest/`)

The `latest/` folder is a **composed, ready-to-use snapshot** built in `data/themes/{name}/latest/` (never in the seed directory):

1. Sync any new `updates/` folders from the seed into `data/themes/{name}/updates/`
2. Start from the base version (root theme files)
3. Apply, in semver order, only the version folders **newer than the base** — a folder at or
   below the base describes changes the base already contains, so re-applying it would copy
   its older files back over the base, let its `theme.json` decide the version `latest/`
   claims, and re-run its `deleted/` removals against content the base has since restored
4. For each version, copy its files over the previous state
5. For each version, process `deleted/` folder removals
6. Result: `latest/` contains the complete, up-to-date theme

**Key behaviors:**

- **No `latest/` is built when no version folder is newer than the base.** The base already
  *is* the newest state, so readers fall back to it (`getThemeSourceDir`). A bundled theme
  whose base is bumped every release therefore normally has no `latest/` at all; its
  accumulated version folders exist to serve users whose installed base is older — see
  §Two audiences below
- If a file exists in multiple versions, the **latest version wins**
- `latest/` is rebuilt when a theme author clicks "Update" on the Themes page
- The rebuild never exposes a half-built tree: it layers into `latest.tmp/`, then swaps it in by renaming the old `latest/` to `latest.old/` and `latest.tmp/` to `latest/`, deleting `latest.old/` only once the new tree is live. A failed build keeps the previous snapshot; a crash between the two renames is repaired at the next build's start. Builds of one theme run one at a time
- Projects read theme files from `latest/` (or base if `latest/` doesn't exist). `getThemeSourceDir` returns `latest/` only when `latest/theme.json` exists; otherwise it falls back to the root theme — and this resolution is subject to the 5s source cache described above.
- The seed directory (`themes/{name}/`) is never modified — only the user data directory is

## Update Eligibility

### Updatable Paths

These theme files can be updated in projects (the `UPDATABLE_PATHS` list in `themeUpdateService.js`):

| Path                | Behavior                              |
| ------------------- | ------------------------------------- |
| `layout.liquid`     | Replaced with new version             |
| `assets/`           | Entire folder replaced                |
| `widgets/`          | Entire folder replaced                |
| `snippets/`         | Entire folder replaced                |
| `locales/`          | Entire folder replaced                |
| `collection-types/` | Entire folder replaced (theme-owned)  |
| `theme.json`        | **Merged** (see Settings Merge below) |
| `screenshot.webp`    | Replaced with new version             |

`collection-types/` defines the schema/layout for collections and is **theme-owned**, so it is replaced wholesale on update. The collection **item data** under `data/projects/<folder>/collections/<type>/` is user content and stays protected — it is never touched by a theme update. See [Collections](core-collections.md).

### Protected Paths (Never Updated)

User content is never modified:

| Path            | Reason                          |
| --------------- | ------------------------------- |
| `pages/`        | User's page content             |
| `uploads/`      | User's media files              |
| `collections/`  | User's collection item data     |

### Add-New-Only Paths

These paths receive additions but preserve existing files:

| Path         | Behavior                                          |
| ------------ | ------------------------------------------------- |
| `menus/`     | New menus added, existing menus preserved         |
| `templates/` | New templates added, existing templates preserved |

This allows theme authors to add new menus or page templates without overwriting user customizations.

An added page or menu gets the page references a new project's content gets, so its links follow a page the owner later renames. Added pages (not added `header`/`footer` globals) get their `uuid`; slug links (`contact.html`) in their widgets and richtext, and in the added menus' items, gain the `pageUuid` of the page they name; the same goes for `link` and `richtext` defaults and values the update's `theme.json` brings, enriched before the merge so an owner's carried-over value is left as it is (`enrichThemeUpdateAdditions` in `linkEnrichment.js`). A slug resolves against the project's pages plus the added ones in the same language folder, so `contact.html` in an added `el/` page names the Greek Contact. Menu selections in added pages stay slugs: a menu slug already resolves per language at render time. This happens while the update is prepared, before anything is written, so the enriched pages and menus are ordinary additions: a failed swap removes them, and an interrupted one is undone by the next update's recovery (see below).

Existing content is left as it is: a hand-typed link that already names a page the update adds (`team.html`) stays a typed link.

`locales/` belongs to the project-owned theme package. The editor locale API reads `data/projects/<folder>/locales/`, and so does rendering for the visitor `site` strings (`loadSiteStrings` in `siteStringsService.js`), so locale changes — including new or translated visitor words — only affect an existing project after that project applies a theme update (or is recreated).

## Theme Settings Merge

Each setting in a project's `theme.json` has two slots, and the merge treats them differently:

- **`value`** — what the owner chose in the editor. Kept through every update.
- **`default`** — the project's starting look: the theme's default, or, for a project made from a preset, the preset's value written there at creation (see [theme-presets.md](theme-presets.md)). Rebuilt from the new theme on every update.

The update builds the new `theme.json` in three steps while it is prepared (`applyThemeUpdateToDir` in `themeUpdateService.js`):

1. **Read the new theme's `theme.json`.** Its schema and defaults are the starting point.
2. **Apply the project's preset again.** The project row records the preset it was created from (`preset`). Its `preset.json` settings are read from the theme being applied (`presets/<preset>/` in the theme source, so `latest/` when one exists) and written into the matching settings' `default`, exactly as creation does it (`applyPresetSettings` in `utils/presetSettings.js`, matched by setting id across all groups). Without this step the merge would hand a preset project the plain theme defaults and the preset's look would be lost.
3. **Merge in the owner's values** (`mergeThemeSettings`):
   - a setting in both keeps the owner's `value`; everything else comes from the new item
   - a setting the update **moved** to another group keeps the owner's `value` too (`carryMovedSettingValues`)
   - a **new** setting keeps the new definition as it is, including its preset-adjusted default and any `value` the theme itself supplies
   - a setting the theme **removed** is dropped, with its `value`
   - `settings.imageSizes` comes whole from the new theme, or is absent when it has none: the sizes are the theme's design, not an owner's choice. Images already uploaded keep the copies they have

Link defaults and values the new `theme.json` brings, the preset's included, are enriched with page references between steps 2 and 3, so an owner's carried-over value is left exactly as it was.

The preset step, case by case:

| Project's `preset` | Result |
|---|---|
| none, or a preset with no folder (such as `blank`) | no preset settings; the theme's defaults |
| a preset folder with no `preset.json` | no preset settings; the theme's defaults, and the update goes ahead |
| a preset the new theme ships | that preset's settings **as the new version has them** — a preset changed in the update reaches the project, except where the owner set a `value` |
| a preset the new theme no longer ships — deleted from the effective theme source (`latest/`, or the root when there is none), not merely left out of a delta | no preset settings; the project takes the theme's defaults and loses that look, though the owner's values stay (known limit) |
| a name that is not a single safe folder name (only possible through an imported backup) | not read; the theme's defaults |
| a preset whose `preset.json` cannot be read | the update is refused while it is prepared, and the project is unchanged |

`applyThemeUpdateToDir` takes the preset as its `preset` argument. The packaged update passes the project's; an embedding app that calls it directly must pass it too, or preset projects lose their look.

### Example

A project made from a preset that sets `accent` to `#ff6600`. The owner later changed `text` in the editor.

**The project's `theme.json` before the update:**

```json
{
  "settings": {
    "global": {
      "colors": [
        { "id": "accent", "default": "#ff6600" },
        { "id": "text", "default": "#111111", "value": "#222222" },
        { "id": "old_color", "default": "#999999" }
      ]
    }
  }
}
```

**The new theme's `theme.json`** (`old_color` removed, `link` added, `accent`'s default changed):

```json
{
  "settings": {
    "global": {
      "colors": [
        { "id": "accent", "default": "#00ff00" },
        { "id": "text", "default": "#111111" },
        { "id": "link", "default": "#0000ff" }
      ]
    }
  }
}
```

**After the update** (the new version of the preset still sets `accent` to `#ff6600`):

```json
{
  "settings": {
    "global": {
      "colors": [
        { "id": "accent", "default": "#ff6600" }, // the preset's, applied again
        { "id": "text", "default": "#111111", "value": "#222222" }, // the owner's value kept
        { "id": "link", "default": "#0000ff" } // new setting, theme default
        // old_color dropped: the new theme removed it
      ]
    }
  }
}
```

A project with no preset gets `accent` `#00ff00`, the new theme default.

## User Workflow

### 1. Theme Author Publishes Update

1. Create version folder in the **seed** directory: `themes/{name}/updates/` (e.g., `1.2.0/`)
2. Add `theme.json` with matching version
3. Add changed files only
4. Go to Themes page in Widgetizer
5. Click "Update" button on the theme card
6. System syncs seed updates into `data/themes/{name}/updates/` and builds `latest/` there
7. Zip and distribute the entire theme folder (including `updates/`)

> For bundled themes maintained in git (e.g. Arch), steps 1–3 can be generated automatically with `npm run theme:update-delta -- themes/{name} --from <old-version> --version <new-version>` (add `--dry-run` to preview). It runs the theme checker (`validateTheme`, as `npm run validate:theme`) first and stops on any error (warnings are printed; with `--force`, the `updates/<version>/` folder being replaced is left out of the check), then git-diffs between release tags and writes the `updates/<version>/` folder — copied files for additions/edits plus `deleted/` markers for removals. See `scripts/theme-update-delta.js`.

### Distributing Theme Updates

Theme authors can distribute updates by zipping the entire theme folder:

```
arch.zip
  arch/
    theme.json          # Base version (e.g., 1.0.0)
    layout.liquid
    ...
    updates/
      1.1.0/
      1.2.0/
```

**The base version in a distributed zip never changes.** A released zip keeps its original
base (`1.0.0` above) forever and accumulates `updates/<version>/` folders; the base is the
floor the layers build on, not the current version. Bumping it breaks every existing
install: the importer requires the zip's base to equal the **installed root base version**
(not merely one of the installed versions), and rejects a mismatch with HTTP 409 naming both
versions. Supporting a zip that carries a bumped full base plus the delta is a separate,
unbuilt workflow — it needs a decision on whether the installed base is replaced or
kept-and-layered.

This differs from a **bundled** theme such as Arch, which ships inside the app: its base
*is* bumped every release (see §Two audiences).

When a user uploads this zip:

- **New installation**: Entire theme is installed, `latest/` is built automatically
- **Existing theme**: Only new update versions are imported (existing versions are skipped);
  a folder at or below the installed base is accepted and then never applied
- **Up to date**: If the base matches and no folder is new, upload is rejected with a clear
  message
- **Base mismatch**: Rejected before anything is written

Both paths validate collection-type schemas before committing. An update-import validates the **merged** result (base + installed updates + the incoming deltas), not just the new delta in isolation, so it also catches a `slugPrefix` that only collides once a new collection sits next to an existing one. An invalid schema is rejected with HTTP 400 (per-collection errors) and the installed theme is left untouched. Upload validation details (zip structure checks, `theme.json` requirements, version handling) live in [Theme Management](core-themes.md).

### Two audiences, one set of version folders

`data/themes/<id>` is provisioned **once** (`_ensureThemesDirectoryOnce` skips a theme whose
folder already exists) and is never refreshed by an app upgrade. That splits every release
into two audiences, and the same `updates/<version>/` folder serves both — which is why the
newer-than-base filter matters:

| | installed base | the release's own version folder | what they get |
|---|---|---|---|
| **Fresh install** | already the new version | equal to the base → **ignored**, no `latest/` | the base, directly |
| **Upgrading user** | still the old version | newer than their base → **applied** | `latest/` composed to the new version |

So a release that touches a bundled theme needs **both**: the base files fixed (for fresh
installs) *and* an `updates/<that version>/` folder carrying the changed files (for everyone
already installed). Fixing only the base leaves existing users with the old files and no
notification; adding only the folder leaves the shipped theme wrong for new installs.
For Arch, `themeUpdateCopies.test.js` (run by `npm test`) checks one direction: every file in
the newest `updates/<version>/` must be byte-identical to its base counterpart. Nothing checks
the other direction — a base change missing from the folder goes unnoticed.

**Note**: The `latest/` folder in the zip (if present) is ignored; it's always rebuilt from scratch.

### 2. User Receives Update Notification

1. Sidebar shows badge with count of themes having updates
2. User visits Themes page
3. Theme card shows "Update available: v1.2.0"
4. User clicks "Update" to build `latest/`

### 3. User Applies Update to Projects

After the theme is updated:

1. Projects page shows update indicator (arrow icon) next to affected projects
2. User edits the project
3. User clicks "Apply Theme Update" (or similar action)
4. System copies updated files, applies the project's preset settings again, and merges the owner's settings (see [Theme Settings Merge](#theme-settings-merge))
5. Project's `themeVersion` is updated — only after the files are in place, so a failed update stays available to retry. This write is outside the file rollback: if it fails, the new files stay with the old recorded version, and the next update re-applies them
6. Frontend invalidates the cached projects list so refreshed project reads immediately show the new version and cleared update badge, and drops what the editor keeps from the project's theme (see [What an update clears](#what-an-update-clears))

### Applying is staged and rolled back

`applyThemeUpdateToDir` first undoes an interrupted run, if one left its plan behind (see below). It then prepares the whole update in `.theme-update-stage/` inside the project folder before touching anything; a failure there changes nothing. The staged copy is then checked: an update whose staged `collection-types` has a `hasItemPages` collection prefixed with one of the project's languages (the optional `languages` argument; the packaged update passes the project's additional codes) is refused with `statusCode` 409 and its stage removed, since that collection's main-language items would publish into the language's folder. Checking the staged copy checks exactly what would be applied. The schemas are read the way the project loads them (`loadableCollectionSchemas`), so an invalid one, or one sharing its prefix, is no clash. An update that would take the project's `theme.json` past 16 MB, the most a backup can restore, is refused the same way, unless the file gets no larger than it was. A refused update has repaired an interrupted run but applied nothing. Otherwise it writes a plan (what it will add, which paths it will create where the project had none) into `.theme-update-backup/`, moves each displaced path into that backup, and swaps the staged paths, the merged `theme.json` and the new menus/pages in. A failure during the swap attempts to remove what was placed and put back what was displaced; if that undo fails, the backup and plan stay on disk and the update fails without claiming the project was left as it was. A run killed partway, or a failed undo, leaves the plan behind, and the next update of that project tries to undo it first (`recoverInterruptedUpdate`), stopping and keeping the plan if that undo fails again; a backup without a plan belonged to a run that had already finished and is discarded. Both folders start with a dot, which keeps them out of backup exports.

One update runs at a time per project, inside the project's content-write section, so a theme-settings save that arrives during an update waits for it and then applies on top.

### What an update clears

An update changes files that the renderer and the editor keep in memory, so both drop their copies; otherwise the old theme keeps showing until a restart or reload.

- **Renderer.** Whatever the outcome (applied, refused, rolled back, or an interrupted run recovered), `applyThemeUpdateToDir` calls `forgetProjectRenderCaches(projectDir)` from `@widgetizer/render-engine`. It drops the project's Liquid engine, which in production keeps every snippet it has parsed for as long as the process runs (widget templates and the layout are read from disk on every render; LiquidJS's cache holds up to 1,024 templates, far more than a theme's snippets, and past that drops the least recently used, which are then read again), and its cached `icons.json`, which a publish never checks for changes. An icon read that was running at that moment uses what it read for its own render but does not cache it. The caches are per process: `projectDir` must be the same string passed as `deps.projectDir` when rendering, and a process that did not apply the update keeps its copies.
- **Editor.** After a successful apply, `projectManager.applyThemeUpdate` calls `forgetThemeDerivedData(projectId)`. It drops the theme's labels (`invalidateThemeLocale`), its collection types (`invalidateCollectionSchemas`; mounted screens such as the sidebar read them again), the link targets (`invalidateLinkTargetsCache`; the update can add pages), its icons (`iconsStore.invalidate`) and the media list, whose usage the update recounts. Link pickers and icon fields on screen read again too, keeping what they show until the answer arrives. A read that was running when they were dropped cannot put its older answer back into the cache. Theme settings are dropped by the shell that applied the update (`ProjectsEdit`), since only it knows whether the updated project is the one open.
- **Other tabs.** `forgetThemeDerivedData` also announces the update to the browser's other tabs (`lib/themeUpdateChannel.js`), where `useThemeUpdateSync`, mounted by the shell, drops the same data. The screens that keep a copy of their own then read it again in the background (`useOnThemeUpdate`): the Pages, Menus, items and projects lists, Project details' version and update offer, the page, menu and parent-page pickers, item forms and the media library. What is on screen stays until the answer arrives, and if the read fails.
- **Open editor, Site settings and previews.** `refreshAfterThemeUpdate` reads the updated theme settings, widget types, shared areas, header and footer, and applies them in one step, after any running save. Unsaved edits go on top and stay unsaved, undo history is kept on the new theme, and the preview renders again. An unsaved edit to a setting or shared area the theme no longer has can't be kept; a message says so. What could not be read is tried again when the tab regains focus, here and on the screens that read their own lists, which keep what they show until then. Another browser shows the update after a reload.

## Version Validation

The system enforces strict validation when building `latest/`, on the version folders newer than the base (the ones it will layer):

### Requirements

1. **`theme.json` required**: Every version folder must contain a `theme.json`
2. **Version match**: The version in `theme.json` must match the folder name
3. **Valid semver**: Version must be valid semver format (x.y.z)

### Error Handling

If validation fails:

- The build is aborted
- An error message is shown to the user
- Example: "Theme 'arch' has version mismatch: folder '1.1.0' has theme.json version '1.0.0'"

## Project Metadata

Projects track theme update information:

```json
{
  "id": "project-uuid",
  "name": "My Project",
  "theme": "arch",
  "themeVersion": "1.0.0",
  "receiveThemeUpdates": true
  // ... other fields
}
```

- `theme`: Theme folder ID (unchanged)
- `themeVersion`: Currently installed theme version
- `receiveThemeUpdates`: Per-project preference controlled by `PUT /api/projects/:id/theme-updates` (`enabled: boolean`)

## API Endpoints

| Method | Endpoint                                 | Description                                 |
| ------ | ---------------------------------------- | ------------------------------------------- |
| `GET`  | `/api/themes`                            | Get all themes with `hasPendingUpdate` flag |
| `GET`  | `/api/themes/:id/versions`               | Get all versions for a theme                |
| `POST` | `/api/themes/:id/update`                 | Build `latest/` for a single theme          |
| `GET`  | `/api/themes/update-count`               | Get count of themes with pending updates    |
| `GET`  | `/api/projects/:id/theme-updates/status` | Check if project has theme update available |
| `PUT`  | `/api/projects/:id/theme-updates`        | Toggle project `receiveThemeUpdates` preference |
| `POST` | `/api/projects/:id/theme-updates/apply`  | Apply theme update to project               |

## Implementation Files

### Backend (`@widgetizer/builder-server`)

- `packages/builder-server/src/controllers/themeController.js` — Theme CRUD, `latest/` snapshot building (`buildLatestSnapshot`), source resolution, and the 5s source cache
- `packages/builder-server/src/services/themeUpdateService.js` — Project update logic, `UPDATABLE_PATHS`, and `mergeThemeSettings`
- `packages/builder-server/src/utils/presetSettings.js` — `readPresetSettings` / `applyPresetSettings`, shared by project creation and theme updates
- `packages/builder-server/src/utils/semver.js` — Version parsing and comparison
- `packages/builder-server/src/utils/updateStatus.js` — Shared update-status shaping on top of semver comparison
- `packages/builder-server/src/routes/themes.js`, `packages/builder-server/src/routes/projects.js` — REST routes listed above

### Frontend

- `app/src/pages/Themes.jsx` — Theme management UI with update buttons (admin shell)
- `packages/editor-ui/src/stores/themeUpdateStore.js` — Zustand store for sidebar badge
- `packages/editor-ui/src/queries/themeManager.js` — API client functions

---

**See also:**

- [Theme Management](core-themes.md) — Themes page, upload, and upload-validation details
- [Project Management](core-projects.md) — Project theme relationship
- [Collections](core-collections.md) — `collection-types/` vs. protected `collections/` item data
- [Theming Guide](theming.md) — Theme structure and development
- [Packages & Adapters](core-packages.md) — Package boundaries, adapters, scope-first contract
