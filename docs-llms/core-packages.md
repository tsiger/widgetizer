# Packages & Adapter Architecture

This document is the home for the workspace/package layout, the adapter contracts, the dependency-injection assembly, and the editor-ui library seams. Other `core-*` docs cross-reference this file rather than duplicating adapter detail.

The repo is an npm workspace (`"workspaces": ["packages/*"]` in the root `package.json`). The OSS app and the Electron app are thin **shells** that wire concrete adapters into a runner-agnostic backend and a mountable React editor. The hosted product reuses the same packages and swaps in its own cloud adapters.

---

## The five packages

| Package | Role | Key exports | Depends on |
| --- | --- | --- | --- |
| `@widgetizer/core` | Shared FE/BE primitives: Liquid tags/filters/snippets, fonts config, 3 core widgets (`core-divider`, `core-form`, `core-spacer`) with their `site` locales, browser helpers, structured data, **plus the adapter contracts, error types, `LIMIT_KEYS`, and runner-agnostic conformance suites** | `adapters`, `errors`, `test-helpers/*`, Liquid tags/filters, the utility subpaths listed below, `config/fonts.json`, `config/settingTypes`, `locales/*`, `widgets/locales/*` | `liquidjs ^10.30.1`, `slugify` |
| `@widgetizer/render-engine` | Scope-free LiquidJS rendering — functions take a per-project `deps` bag; never resolves projects or touches SQLite, and reads templates/schemas from paths supplied by `deps` | `renderWidget`, `renderPageLayout`, `renderCollectionItemPage`, `renderEnqueuedAssetTags`, `widgetSupportsTransparentHeader`, `planPagination`, `createLiquidEngine` / `widgetizerLiquidTags` (the runtime Liquid dialect, reused by theme tooling), `resolveMenuSettings` / `schemaHasMenuSetting`, `resolveThemeSettingReferences`, `createRenderResources` / `attachRenderResources`, `forgetProjectRenderCaches` | `@widgetizer/core`, `liquidjs` |
| `@widgetizer/builder-server` | Express 5 backend: routes/controllers/services/SQLite db layer | `setupBuilderServer`, `createEditorApp`, `initDb` / `getDb` / `closeDb`, `runMigrations`, `errorHandler`, `createExportSiteApp`, `withContentWriteLock` / `assertIntroducedMediaExists`, `selectBuildPages` / `resolveMaxFormsPerSite` / `generateSite`, `listAreas` / `readArea`, `readSiteIdentity`, `registerPresetMedia`, `loadSiteStrings`, `projectLanguages`, `injectThemeReads`, `hasInterruptedThemeUpdate`, `listSeedThemeIds` / `resolveSeedThemeDir`, media-path/usage & collection/render/theme-update helpers (see `packages/builder-server/src/index.js`); `./env` subpath | `@widgetizer/core`, `@widgetizer/render-engine` (**not** `@widgetizer/adapters-local`) |
| `@widgetizer/editor-ui` | Mountable React editor library | Root exports: extension API plus `EditorShell`, `EditorProvider`, `createEditorRoutes`; host-facing stores/hooks/queries/API clients/utils are exposed through explicit subpath exports (incl. `./queries/sharedAreaManager`, `./utils/structuredDataSummary`) | `@widgetizer/core`; peers: `react`/`react-dom` >=19, `react-router-dom` >=7 |
| `@widgetizer/adapters-local` | OSS (local FS + SQLite) implementations of the adapter contracts | `LocalScopeResolver`, `LocalPreviewScopeResolver`, `LocalStorageAdapter`, `LocalAssetStorageAdapter`, `LocalPublishAdapter`, `LocalLimitsAdapter` | `@widgetizer/core` |

### `@widgetizer/core` subpath exports

Besides the root index, `packages/core/package.json` maps these subpaths (all under `src/utils/` unless noted). Front end and back end import the same files, so a rule lives in one place:

| Subpath | Holds |
| --- | --- |
| `./adapters`, `./errors` | Adapter typedefs + `LIMIT_KEYS` / constants; `WidgetizerError` family |
| `./test-helpers/{storage,asset-storage,publish,limits,scope-resolver}` | Conformance suites (in `test-helpers/`) |
| `./contentAddress` | Every storage/preview/output key by language (`pageKey`, `globalKey`, `menusDir`, …), `isHomeSlug`, reserved-slug checks |
| `./languages` | Language-code rules (right-to-left refused), `SUPPORTED_LANGUAGES`, `DEFAULT_LANGUAGE`, `hreflangCase` |
| `./translations` | `buildTranslations` for `page.translations`, `translationSibling`, `isNoindex` |
| `./internalHref` | `pageHref` / `itemHref` (clean URLs, language folders, output prefix), `absoluteSiteUrl` / `siteUrlBase` |
| `./linkPrefixer` | `prefixInternalHref` / `outputPathPrefixFor` for pages rendered below the site root |
| `./publishedUrls` | Canonical/self URLs for pages, paginated pages, items and published images |
| `./breadcrumbs` | `buildBreadcrumbs` and listing-parent resolution |
| `./structuredData` (`src/structuredData/`) | JSON-LD graph builders (`structuredDataScript`, `buildGraph`), collection structured-data types |
| `./siteIdentity` | Site identity normalization, readiness and theme projection |
| `./mediaMetadata` | Per-language alt/title/caption resolution |
| `./themeSettingChanges` | Diff/apply helpers for change-only theme-settings saves |
| `./themeReads`, `./themeFonts` | Theme-setting read tracking (for targeted preview re-renders) and font-resolution helpers |
| `./sharedAreas` | Theme-declared shared widget area helpers and validation |
| `./dateFormat` | Date-only formatting in the page's language |
| `./assetUrl` | Versioned theme/widget asset URLs |
| `./urlSafety`, `./escapeHtml`, `./pathSecurity` | `sanitizeHref` / site-URL validation, HTML escaping, `isWithinDirectory` / `assertWithin` |
| `./richtextLinks`, `./richtextMedia` | Stable-reference link and media path handling inside richtext |
| `./widgetOrder` | `uniqueWidgetOrder` / `uniqueBlockOrder` / `uniqueBlockOrders`: a page's or area's widget order, and a widget's `blocksOrder`, with each id kept once (first place); used by every render and by saves, page/area/language copies and the editor's load |
| `./mimeTypes`, `./youtube`, `./blockLimits` | Content types, YouTube embed helpers, block caps |
| `./config/settingTypes`, `./config/fonts.json`, `./locales/*`, `./widgets/locales/*` | Setting-type registry, font list, app UI locales, core widget dictionaries |

### Shell directories (not packages)

- `app/` — OSS frontend + server assembly. `app/server-common.js` exports `buildOssApp()` / `startOssServer()`: it constructs the six local adapters and calls `createEditorApp({ adapters })`. `app/src/main.jsx` is the FE entry; `app/src/App.jsx` composes routes via `createEditorRoutes`.
- `electron/` — Electron shell. `electron/main.js` forks `electron/server-bootstrap.js`, which calls `startOssServer`.
- `server.js` (repo root) — web entry; calls `startOssServer`.
- Preview-iframe runtime modules live in `@widgetizer/core` at `packages/core/src/runtime/` — `previewRuntime.js`, `standalonePreviewTarget.js` (+ its `__tests__/standalonePreviewTarget.test.js`). They are served raw by path (`express.static(/runtime)`), not exported from the package index.

---

## The OSS/hosted boundary

The most important architectural invariant:

- **`@widgetizer/adapters-local` is consumed ONLY by the OSS shells (`app/`, `electron/`), never by `@widgetizer/builder-server`.** builder-server is adapter-agnostic: it receives adapters via dependency injection and never imports a concrete implementation.
- This protects the OSS/hosted boundary. The hosted product mounts the same builder-server routers but injects its own **cloud adapters** (cloud storage, asset CDN, publish pipeline, finite limits, multi-tenant scope resolution).
- The shells own the adapter wiring; the backend owns the behavior. Swapping local FS/SQLite for cloud infrastructure is a wiring change in the shell, not a fork of the server.

---

## Adapter contracts

Defined as JSDoc typedefs in `packages/core/src/adapters.js`. Every storage/asset method takes `scope` as its first argument (enforced by lint — see below).

| Contract | Methods |
| --- | --- |
| `ScopeResolver` | `resolveActor(req)`, `resolveScope(req)` |
| `StorageAdapter` | `read`, `write`, `delete`, `list`, `exists`, `stat` — all `(scope, relativePath, …)` |
| `AssetStorageAdapter` | `upload`, `download(scope, key, range?)`, `stat`, `delete`, `list`, `getUrl` — all `(scope, key, …)`. `download` accepts an optional inclusive `{ start, end }` byte range (powers HTTP 206 media seeking); `stat` returns `{ size }` for `Content-Length` / `Content-Range`; `getUrl` takes `{ context: 'editor' \| 'published' }` |
| `PublishAdapter` | `publish(scope, renderStream, options)` |
| `LimitsAdapter` | `getLimit(scope, key)`; optional `reserveStorage(scope, bytes)` → `{ ok: true, commit(actualBytes), release() }` or `{ ok: false, code: "STORAGE_FULL", availableBytes }` (absent = unlimited storage) |

A separate **`previewScopeResolver`** adapter key is also required as a reserved seam. Current preview API routes use the normal `scopeResolver` through `resolveActiveProject`, and `GET /render/:token` dereferences only the preview token store; hosts can wire a distinct preview resolver without changing the required adapter shape.

### The `Scope` shape

```js
Scope = {
  actor: { id, kind: 'local' | 'cloud' },
  projectId,    // UUID — used for DB lookups + authz
  folderName    // fs-friendly id — used to build paths
}

LOCAL_ACTOR = { id: 'default', kind: 'local' }
```

The dual `projectId` (UUID, authz) / `folderName` (path-safe) split matches the existing project-identity model — see [Project Identity](core-project-id-architecture.md).

### Limit keys & constants

`LIMIT_KEYS` (the keys passed to `getLimit`): `MAX_UPLOAD_SIZE_BYTES`, `MAX_PAGES_PER_PROJECT`, `MAX_PROJECTS_PER_USER`, `MAX_MEDIA_BYTES`, `CUSTOM_DOMAIN_ALLOWED`, `ANALYTICS_TIER`, `FORM_SUBMISSIONS_PER_MONTH`, `MAX_WIDGETS_PER_PAGE`, `MAX_MENU_ITEMS`, `MAX_COLLECTION_ITEMS`, `MAX_COLLECTIONS`, `MAX_FORMS_PER_SITE`.

Exported constants: `MAX_WIDGETS_PER_PAGE = 5000`, `MAX_MENU_ITEMS = 1000`, `MAX_FORMS_PER_SITE = 5` (the finite values a host returns for those keys), `MAX_MENU_DEPTH = 32` (`MAX_MENU_DEPTH` is a hard structural cap, not a per-tenant limit key).

`MAX_COLLECTION_ITEMS` (per-collection item count) and `MAX_COLLECTIONS` (collection-type count per project) guard the collection write path and the export-time per-collection enumeration against unbounded growth.

OSS's `LocalLimitsAdapter` returns the App Settings upload cap for `MAX_UPLOAD_SIZE_BYTES`, has no `reserveStorage`, and returns `Infinity` for the count/quota DoS keys so OSS stays otherwise unbounded/byte-neutral; the hosted `CloudLimitsAdapter` returns finite tenant ceilings. See [Platform Security](core-security.md) for how these enforce cross-tenant safety.

### Error types (`packages/core/src/errors.js`)

`WidgetizerError` is the base. Subclasses carry HTTP status codes consumed by the builder-server `errorHandler`:

| Error | Status |
| --- | --- |
| `AuthenticationError` | 401 |
| `AuthorizationError` | 403 |
| `LimitExceededError` | 402 |
| `NotFoundError` | 404 |
| `ConflictError` | 409 |
| `UpstreamError` | 503 |

### Conformance suites

`packages/core/test-helpers/` ships runner-agnostic conformance suites — `storageConformance.js`, `assetStorageConformance.js`, `publishConformance.js`, `limitsConformance.js`, `scopeResolverConformance.js`. Any adapter implementation (local or cloud) runs the matching suite to prove it satisfies the contract. The `adapters-local` tests invoke them against the local adapters.

---

## Dependency injection

### `setupBuilderServer({ adapters, plugins })`

Returns four Express routers:

```js
const { actorScopedRouter, projectScopedRouter, mediaFileRouter, previewRouter } = setupBuilderServer({ adapters, plugins });
```

**Required adapter keys:** `scopeResolver`, `previewScopeResolver`, `storage`, `assetStorage`, `publish`, `limits`.

| Router | Mounts |
| --- | --- |
| `actorScopedRouter` | `/projects`, `/themes`, `/settings`, `/core` |
| `projectScopedRouter` | `/pages`, `/menus`, `/media`, `/limits`, `/preview`, `/shared-areas`, `/export`, `/widgets`, `/icons`, `/collections`, `/languages`, `/translations` |
| `mediaFileRouter` | `GET /projects/:projectId/media/:fileId`, `/projects/:projectId/uploads/images/:filename`, `/projects/:projectId/uploads/files/:filename` — browser-loaded media files. The OSS shell mounts it at `/api/media`; an embedding app that serves those URLs itself leaves it out. |
| `previewRouter` | `GET /render/:token` |

`req.adapters` is attached **per-router** (not app-wide), so each router is self-sufficient wherever it is mounted.

JSON replies from `actorScopedRouter` and `projectScopedRouter` carry `Cache-Control: no-store` unless the handler sets its own caching (`middleware/noStoreJson.js`), so the browser never hands the editor a stored copy. Non-JSON replies (theme assets, export downloads) and the media file and preview routers cache as usual. An embedding app gets this wherever it mounts the two routers; a request neither router answers leaves them unmarked, so the app's own routes after them keep their caching.

### `createEditorApp({ adapters, plugins })`

Wires the `mediaFileRouter` at `/api/media` (ahead of the others), both scoped routers under `/api` and the `previewRouter` at `/`, plus helmet, cors, per-route JSON body limits, static UI serving, and the error handler. This is what the OSS shell calls.

**OSS vs hosted mounting:** OSS mounts the actor and project routers both under `/api`, and the media file router at `/api/media`. Hosted mounts the project router under `/api/projects/:projectId` (the project id is in the URL for the multi-tenant host) and serves the media file URLs itself, so it doesn't mount `mediaFileRouter`.

### `initDb({ getConnection })`

Injects the SQLite connection factory. Throws if a different connection has already been opened, so a single shared connection is guaranteed across the process.

### `resolveActiveProject` middleware + the write-guard

Lives in builder-server. It delegates to `req.adapters.scopeResolver.resolveScope(req)`, then sets:

- `req.scope` — the resolved `{ actor, projectId, folderName }`
- `req.activeProject` — the loaded project row

**Write-guard:** on `POST`/`PUT`/`PATCH`/`DELETE`, a mismatching `X-Project-Id` header **or** `:projectId` param vs `scope.projectId` returns `409 PROJECT_MISMATCH`. This is the cross-project-write safety boundary; controllers read `req.scope`/`req.activeProject` instead of resolving projects themselves.

---

## The editor-ui library seams

`@widgetizer/editor-ui` is a mountable library: the same editor runs in the OSS SPA and embedded in the hosted app. Four seams keep it host-agnostic.

### API base & fetch

- `lib/apiBase.js` — module singleton `_apiBase` (default `/api`), with `setApiBase` / `getApiBase`.
- `lib/apiFetch.js` — `editorFetch(path, opts)` calls `apiFetch(getApiBase() + path)` and injects the `X-Project-Id` header. Query managers pass project-relative paths; the base is resolved at call time.
- `apiFetchJson` / `editorFetchJson` take an `expect` option, `"array"` or `"object"`: a successful reply of another shape (an empty body, an HTML page from something in front of the server, a list where an object belongs) is rejected as an `ApiError` with code `UNEXPECTED_REPLY` and the call's fallback message, so the screen's load-error path shows it. Every editor GET query names its shape, except the active-project read, whose reply is `null` when there are no projects.

### Mutation-success notification

- `subscribeMutationSuccess(handler)` (`lib/mutationEvents.js`, exported from the package root) — registers a listener called with `{ method, path }` after a successful modifying request; returns an unsubscribe function. Two announce points: `apiFetch` (any non-GET/HEAD/OPTIONS response that is `ok` and not a followed redirect; `path` as passed in, API base included for editor calls) and `uploadRequest` (XHR uploads, announced as `POST` on a 2xx unless the XHR followed a redirect).
- "Success" means HTTP success, not a content change: read-shaped POSTs (preview render, export, media refresh-usage) and a `207` partial result are announced too, so subscribers filter for what they care about. A listener that throws or returns a rejecting promise is logged and never breaks the request.

### Request hooks

- `setRequestHooks({ requestHeaders, observeResponse })` (`lib/requestHooks.js`, exported from the package root) — lets an embedding shell add headers to every editor request and see every response, for both transports (`apiFetch` and the `uploadRequest` XHR uploads). `requestHeaders()` may return a promise (a shell fetching a fresh auth token); use header names the editor doesn't set itself (in `apiFetch` the request's own headers win; an XHR combines repeated names). `observeResponse({ status, getHeader, method, path })` runs for each response that reached the server, not for network failures or aborts. One registration at a time (a new call replaces the old); returns a function that removes it. The OSS shells register nothing, so nothing is added or observed; a hook that throws is logged and never breaks the request.

### Save-failure message

- `saveFailureMessageKey(err)` (`utils/saveFailureMessage.js`, exported from the package root) — the i18n key for a page-editor save the server refused, for a host running its own save button: a refusal over an image no longer in the media library names the part refused (`pageEditor.mediaUsage.missing`, or `pageEditor.mediaUsage.missingSiteSettings` when `saveStore` marked the refusal as the site settings' with `savePart: "theme"` — they save after the page, so the page may already be saved); anything else is `pageEditor.toolbar.saveFailed`.

### Route base

- `lib/routeBase.jsx` — `RouteBaseProvider` + `useEditorPath()` (React context) builds hrefs from a configurable base: `""` in OSS, `/sites/:siteId/edit` in hosted. Internal links go through `useEditorPath()` so they resolve correctly under either host.

### Provider / shell / routes

- `EditorProvider({ apiBase, previewRenderBase, standalonePreviewPath, standaloneCollectionPreviewPath, routeBase, project, scope, plugins, slots, formatUploadRefusal })` — binds the singletons, seeds the project store, composes `[builtinNavPlugin, ...plugins]`, and wraps children in `PluginProvider` + `RouteBaseProvider`.
- `EditorShell` — adds the editor's own `Layout` on top of `EditorProvider`.
- `createEditorRoutes({ … })` — returns a react-router route object. `EditorShell` deliberately owns **no** router, so the host supplies a single data-router context (needed for `useBlocker`). `excludePaths` (default: none, every route kept) drops child routes by their relative `path` (e.g. `"export-site"`), so a host can 404 a surface server-side without a dead client route. It is route-only: the built-in nav plugin still advertises every entry, so a host using the stock `Layout`/`Sidebar` must filter its navigation separately.
- `ConfirmProvider` / `useConfirm`, `ToastContainer` — per-window surfaces the **host shell mounts once** above the router (EditorProvider mounts neither). The navigation guards prompt through `useConfirm()`, which throws without a `ConfirmProvider` above it; the toast store renders nowhere without a `ToastContainer`.

### Extension system (`packages/editor-ui/src/extension/`)

- `buildRegistry(plugins)` — merges declarative `navItems` / `routes` / `commands` / `pageSettingsFields` from all plugins, in plugin order.
- `pageSettingsFields: [{ id, field, Component }]` — extra fields on the page settings form (`PageForm`, used by both the add and the edit screen), rendered after the filename field. `field` names a top-level page property: the form starts from the page's stored value, and whatever the field holds is submitted with the form's own fields (the server stores page properties it doesn't know as they are). `Component` receives `{ value, onChange(value), page, slug, isNew, language }`, where `slug` is the filename as typed, once it has stayed the same for a moment (the filename fills itself from the title, so it can pass through other values; the stored page is `page`); `onChange` marks the form changed. `usePageSettingsFields()` reads them (an empty list outside a `PluginProvider`). With none contributed, the form is unchanged.
- `createHookRunner(plugins)` — runs the lifecycle `HOOK_EVENTS` defined in `packages/editor-ui/src/extension/hooks.js` (`before*` run sequentially and halt on the first `{ proceed: false }`; `after*` are fire-and-forget); `has(event)` says whether any plugin handles one. `beforeOpenMediaFile({ projectId, fileId, url })` runs before the Media page opens a file in a new tab, for a host whose media requests need preparing (the browser's own request carries cookies, not the host's API credentials); with a handler registered, the page opens a blank tab at once, cuts its opener and sends it to the file once the hook allows it.
- `SLOT_NAMES`: `sidebarHeader`, `sidebarFooter`, `topbarLeft`, `topbarRight`, `topbarBanner`, `overlay`, `publishConfirmation`, `pageEditorActions` (the page-editor top bar beside Preview/Save, distinct from the admin `topbarRight`), `mediaHeader` (above the Media page's upload area; empty in the OSS app), `mediaToolbarTop` (between the Media page's upload area and its toolbar; empty in the OSS app).
- `formatUploadRefusal({ code, limitBytes, sizeBytes, originalName }) => string | null` — optional `EditorProvider`/`EditorShell` prop. A file the server (or the browser's own size check) refuses carries one of those `code`s (`FILE_TOO_LARGE`, `STORAGE_FULL`, `SVG_TOO_LARGE`, `SVG_TOO_COMPLEX`, or a request-level code); the editor shows the string the function returns in place of the refusal's `reason`, and the `reason` itself when the function is absent, returns null, or the refusal has no `code`.
- `builtinNavPlugin` — supplies the default nav with `NAV_GROUPS` `site` and `tools`.

### Tailwind v4 preset

Exported as `@widgetizer/editor-ui/tailwind-preset` → `packages/editor-ui/src/styles/preset.css` (the package.json export maps `./tailwind-preset` → `./src/styles/preset.css`; CSS-first). A consumer does `@import "tailwindcss"` then `@import "@widgetizer/editor-ui/tailwind-preset"`. The preset uses `@source ".."` so it scans across the workspace symlink.

---

## Render-engine Scope-Free Boundary

`@widgetizer/render-engine` never resolves projects or touches SQLite. Its functions take a `RenderDeps` bag that supplies both capabilities and filesystem roots; the engine reads templates, schemas, snippets, menus, and icons from those supplied paths rather than importing builder-server services or concrete storage adapters. The bag has these keys:

`projectId`, `projectDir` (absolute), `coreWidgetsDir`, `coreSnippetsDir`, `getProjectData()`, `getMediaFiles()`, `listPages()`, `sanitizeWidgetData()` (async; the engine awaits it), `preprocessThemeSettings()`, `buildRuntimeSiteIcons()`. Optional `loadSiteStrings()` supplies all configured languages' visitor dictionaries; the engine uses it when available and caches the result on render globals. Optional collection capabilities (`buildCollectionItemsLoader`, `getCollectionSchemas`, `loadCollectionItemsByUuid`, `countCollectionItems`) come from builder-server's `buildCollectionRenderDeps`; `planPagination` returns `null` without `countCollectionItems`. The engine does not resolve storage scope itself, and the widget, schema, collection, menu, icon and layout paths it opens go through `resolveInside` (`safePath.js`), which contains both `..` and symlink escapes inside the roots `deps` supplied.

**One `sharedGlobals` object is one render pass.** The engine keeps the media list, theme settings, icons, menus, site strings, language settings and listing index on it under a private symbol, so a page's widgets and layout load them once. Nothing there expires: make a new object for each preview, and don't change the theme object or the page and item maps while rendering. An export renders each page with its own `sharedGlobals`; `generateSite` makes one set with `createRenderResources` and gives it to every page with `attachRenderResources`, so the whole site loads that data once.

A preview render's URLs hang off `sharedGlobals.apiUrl`: theme and widget assets, placeholders, uploaded media (`imagePath` / `filePath`, richtext, collection items), runtime site icons and the engine's `formSubmitUrl`. OSS passes `""`, so they stay origin-relative (`/api/media/projects/:id/uploads/images/…`) and resolve against the render document's own origin; a host may pass an absolute base, path included, and every one of them follows it. Publish output never uses it. `packages/builder-server/src/tests/renderSnapshot.test.js` pins the preview, morph, collection-item and export output byte for byte.

builder-server's `services/renderingService.js` is a **thin wrapper**: `buildRenderDeps(projectId)` resolves `folderName` (the project-resolution error boundary lives here), assembles the bag, and preserves the historical `(projectId, …)` call signatures so existing controllers are unchanged. Hosted assembles its own (cloud) deps bag and reuses the shared helpers re-exported from builder-server's index.

---

## Language within a project

Content language is a partition within `Scope.projectId`, not a new adapter or actor. Default content remains at root; additional pages/globals/menus use a language subfolder, and collection items use `collections/<type>/<code>/`. Shared `contentAddress` helpers build those keys and language-first published paths. Builder-server validates request language through `contentLanguage.requestLanguage(req, res)` (`?language=` or `body.language`) before reading/writing the partition. Code rules (right-to-left refused) and the picker list live in `@widgetizer/core/languages`; `@widgetizer/core/translations` builds `page.translations`. `/languages` adds/removes one language at a time (`languageService`); `POST /pages/:id/translations` and `POST /collections/:type/:slug/translations` create a version in another language, and `/translations/:groupId` lists a group's members (`translationService`). Content writes, media deletion and language removal share one per-project section (`services/contentCoordination.js` `withContentWriteLock`), which re-checks the language and referenced media inside the lock. Theme settings, assets and identity stay shared; media descriptions have per-language overrides.

`GET /widgets?language=<code>` resolves schema `defaultKey` values from app-owned core dictionaries with project-theme overrides, returning `resolvedDefault` and starter-block `resolvedDefaults` for `defaultKeys`. Values with `defaultKey` alone remain runtime suggestions; a literal `default` alongside it requests a stored localized initial value (needed by form field definitions). Widget catalog loads track language and request generation. See [domain language contracts](domain/multilingual.md) and [settings defaults](domain/entities/settings.md#localized-defaults-and-dates).

## The `require-scope-arg` lint rule

Custom ESLint rule `local/require-scope-arg` (`eslint-rules/require-scope-arg.js`) errors when a `storage.*` / `assetStorage.*` adapter call's first argument is not the `scope` identifier. It matches both direct calls (`storage.read(scope, …)`) and namespaced calls (`req.adapters.storage.read(scope, …)`). Wired at **error** level for builder-server, adapters-local, and the OSS shell so adapter calls cannot silently lose tenant scoping.

---

**See also:**

- [App Architecture](core-architecture.md) — how the packages assemble into the running app
- [Platform Security](core-security.md) — the cross-tenant-safety contract these adapters uphold
- `packages/editor-ui/src/extension/hooks.js` — the lifecycle hook events the extension system runs
- [Electron App](core-electron.md) — how the workspace packages get bundled into the asar
- [Project Identity](core-project-id-architecture.md) — the `projectId` (UUID) vs `folderName` split mirrored in `Scope`
