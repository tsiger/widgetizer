# Site Exporting

This document explains **site exporting**, which generates a complete, static HTML version of a project's website that can be deployed to any standard web host. The export system includes automatic version management, configurable retention, and comprehensive export-history tracking.

> **Note**: Site exporting is different from **project exporting**. Site export generates a deployable static HTML website; project export creates a ZIP archive of a project's source files for backup or transfer to another Widgetizer installation. See [Project Management](core-projects.md) for project import/export.

Site export lives in the **site workspace** (`/export-site`), not the admin area. The editor UI is in `@widgetizer/editor-ui`; the server-side generation, history API, and scope-bound serving are in `@widgetizer/builder-server`; the rendering primitives are split between `@widgetizer/builder-server` (capability/path wiring) and the scope-free `@widgetizer/render-engine`.

## 1. Frontend Implementation (`@widgetizer/editor-ui`)

The export interface is a small orchestrator (`packages/editor-ui/src/pages/ExportSite.jsx`) that composes specialized components and a state hook. All user-facing text is localized via `react-i18next`.

### Route Context

- `/export-site` renders inside the site workspace shell.
- `RequireActiveProject` redirects to `/projects` if accessed without an active project.
- Three display modes: a history view when exports exist, an empty-state `ExportCreator` (`variant="empty"`) when none do, and a failure card ("The export history couldn't be loaded", with **Try again** and no export controls) when the history can't be read. A failed history must not read as "No exports yet": a failed load deletes nothing, it only leaves the list unknown. **Try again** is disabled while a load runs.
- When a reload fails while the history is showing (e.g. the refresh after an export), the rows stay, a red bar above them says the list may be out of date, with **Try again**, and the creator stays usable.

### State Hook — `useExportState` (`packages/editor-ui/src/hooks/useExportState.js`)

Centralizes export state and data loading:

- **Active project** (from `projectStore`) and validation
- **Export history** loading through one stale-response gate (`createAsyncRequestGate`) shared by every load (opening, **Try again**, the refresh after an export): only the newest load's result is applied, and a project switch mid-fetch is dropped safely
- **`maxVersionsToKeep`** and **`developerMode`** read from the history response (the latter gates the Issues column in the history table)
- `loadExportHistory(projectId)` for refreshing after an export completes
- **`historyFailed`**: the last history load failed (initial or refresh). Each failure also shows the toast "Couldn't load the export history."; a successful load clears it

### Components

#### `ExportCreator` (`packages/editor-ui/src/components/export/ExportCreator.jsx`)

Handles the creation workflow:

- Project-name display and an "Export Project" button with loading state
- A **Markdown checkbox** ("Also export pages as Markdown (.md)") whose state is passed as `{ exportMarkdown }` to `exportProjectAPI`
- Success/error toasts with version info, and a history refresh on success

#### `ExportHistoryTable` (`packages/editor-ui/src/components/export/ExportHistoryTable.jsx`)

Displays history and per-version actions:

- Version numbers (v1, v2, …), timestamps, status, and on-disk size
- **View** (smart entry-point detection), **Download** (ZIP), **Delete** (with confirmation)
- An **Issues** column (only when `developerMode` is on) surfacing the dev-mode HTML-validation report when present
- Current retention setting from app config

### Export Manager (`packages/editor-ui/src/queries/exportManager.js`)

Thin API client over `editorFetchJson`:

- `exportProjectAPI(projectId, { exportMarkdown })` — `POST /export` with `{ exportMarkdown }` in the body
- `getExportHistory`, `deleteExportAPI`, `getExportEntryFile`
- `getExportViewUrl` / `getExportDownloadUrl` — build **absolute** URLs (`API_URL(getApiBase() + …)`) because View/Download are real browser navigations (`window.open` / `<a download>`), not `editorFetch` calls, and a relative `/api` base would resolve against the Vite dev origin and return the SPA shell.

The active project is carried as the `X-Project-Id` header by `editorFetch`; it is **not** in the URL path (see the endpoint table below).

## 2. Backend Implementation (`@widgetizer/builder-server`)

The site itself comes from `generateSite(deps, options)` in `packages/builder-server/src/services/generateSite.js`: an async generator that yields every file of the site as `{ path, content }` or `{ path, source }` (a file to copy), so an embedding app can write the stream wherever its sites live. It owns which languages and pages exist (via the exported helper `selectBuildPages(pages, projectData, { refuse })` in `services/selectBuildPages.js`, which an embedding app can also call directly to compute the included pages/languages and homepage refusals without running a build), collection item enumeration and validation, the refusals, rendering, optional Prettier formatting (`options.formatPages`, default `true`; pass `false` to skip CPU-heavy formatting, as the OSS export does unless Developer Mode is on), the sitemap, robots.txt, enqueued widget assets and `widgetizer.forms.json`. Wording of a refusal, which failed writes are tolerable (`softFailure`), media, `manifest.json` and the issues report stay with the app. A site that would be built broken is refused here too, for every app (unreadable content, a missing layout, a failed render, a failed site icon; see [§7](#7-export-management)).

A generator's return value is lost in `for await`, so what the run found goes into the `report` object the caller passes in `options`, filled in as the site is generated: `languages` (the additional languages written), `languagesSkipped`, `structuredData`, `collections`, `formsCount`, and `pageOutputs` — one `{ pageId, language, path }` per page HTML file written, page 1 and every paginated copy (`blog/page/2.html` and the homepage's `page/2.html` name their page too). `pageId` is the page's slug, `language` its language code and `path` the file's path in the site, with no leading slash. Collection item pages are not in it.

`exportProjectToDir(projectId, options, collectionDeps)` in `packages/builder-server/src/controllers/exportController.js` is the export's disk sink: it writes the stream into the version folder, copies the used media and writes `manifest.json` after it, and records the export. The Express handler `exportProject` is a thin wrapper: it pulls `projectId` from `req.scope`, builds a scope-aware `collectionDeps` from `req.adapters.storage` + `req.scope`, and calls `exportProjectToDir`.

Rendering is delegated through `renderingService.js`, which wires capability (collection loaders, schemas, theme settings, link prefixing) and filesystem roots into a `deps` bag and calls the scope-free renderers in `@widgetizer/render-engine` (`renderWidget`, `renderPageLayout`, `renderCollectionItemPage`, `widgetSupportsTransparentHeader`). The render engine imports no backend services and receives no `scope`; it reads templates/schemas from the paths supplied in `deps`.

### Fail-Fast Ordering: Validation Before Any Write

`exportProjectToDir` is structured so **all read-only setup and validation happen before the first disk write**. A blocked export (missing homepage, two homepages in one language, invalid collection items, missing collection template, invalid forms) therefore leaves **no** output directory, favicon, manifest, or partial HTML behind. Nothing touches disk until the "validation passed" marker.

Read-only setup + validation phase:

1. **Resolve project** — `projectRepo.getProjectById(projectId)` yields `folderName`, `siteUrl`, theme, etc. Missing project throws.
2. **Compute version + output path** — `exportRepo.getNextVersion(projectId)` (auto-incrementing v1, v2, …); the output dir is `<publishDir>/<folderName>-v<version>`, built as `<folderName>-v<version>.partial` and renamed when complete.
3. **Load theme + pages** — `readThemeDataFromDir` (then `preprocessThemeSettings`), `listPagesFromDir` (every language folder; `utils/projectContentFs.js`).
4. **Homepage validation** — the default language must have a homepage: a page slugged `index` or `home` (page `id` is derived from filename), both of which publish as `index.html`. Otherwise throws `statusCode 400` / "Export failed: No homepage found". A language holding both an `index` and a `home` page throws `statusCode 400` / "Export failed: two homepages", since both would write that language's `index.html`; the editor refuses the pair, but older projects, imports and theme updates can carry one. An additional language with no homepage does not fail the export: it is left out entirely and reported as a `{ code: "LANGUAGE_SKIPPED", language }` warning. Link resolution is seeded from the exported pages and items only (`pagesByUuidForExport`, `collectionItemsByUuidForExport`), so a link into a skipped language reads as absent and is cleared like a link to deleted content.
5. **Two-pass collection validation** (only when `collectionDeps` supplies storage + scope) — see [§3](#3-collection-item-page-export).
   Then **pagination plans**: `planPagination` runs per page, and the totals (`pageCounts`) feed the sitemap and the page loop. If any exported language's homepage paginates while a `hasItemPages` collection uses `slugPrefix: "page"`, the export throws `statusCode 400` / "Export failed: homepage pages clash with a collection" — both would write into that language's `page/` folder (`page/` at the root, `el/page/` for Greek). It also throws `statusCode 400` / "Export failed: a collection clashes with a language" when a `hasItemPages` collection's `slugPrefix` is the code of a language the export writes: the collection's main-language items and that language's pages share one folder. A language the export leaves out (no homepage) writes no folder, so it does not clash.
6. **Forms** — `buildFormsManifest` validates every included page's `core-form` widgets against the hosting contract and the distinct-form ceiling from the limits adapter (interpreted via the exported `resolveMaxFormsPerSite` helper). A failure is a refusal like the ones above: nothing written, no history row. A limits adapter that throws is a recorded failure instead.

Once validation passes, the writes begin. Every file goes into the build folder `<folderName>-v<version>.partial`, so a folder under the final name is always a whole export, and a half-built one cannot be viewed or downloaded (`exportDirBelongsToScope` accepts `<folderName>-v<digits>` and the bare folder name only). First `removePartialExports(folderName)` removes the project's leftover `.partial` folders (a crash mid-export, or a failed export whose removal failed), which also leaves this export's build folder empty; if that one cannot be removed, the export fails rather than build on top of its files. After the manifest is written, any folder already under the final name is removed (a crash between the rename and the history row, or a reused version number, can leave one) and the build folder is renamed to it.

### Generation phase

7. **Site icons** — `generateExportSiteIcons(...)` writes favicon/app-icon assets at the export root when the theme's `favicon` setting is set (found by id in any group, `general` first) (`favicon.svg` for SVG sources, `favicon.ico`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, and `site.webmanifest`). `favicon.ico` (a single-entry ICO wrapping the 32px PNG) exists for agents that request `/favicon.ico` directly and is intentionally never linked in the HTML; `icon-192.png` is linked via `site_icons.serpIconHref` (export-only — runtime renders leave it blank). See [Media Library](core-media.md) and [App Settings](core-appSettings.md).
8. **SEO files** (conditional on `siteUrl`) — `buildSitemap` and `buildRobotsTxt` (`services/seoArtifacts.js`) write `sitemap.xml` and `robots.txt` with absolute URLs. Collection item pages are included via `itemPagesForSeo` (valid items of `hasItemPages` collections, in listing order). When the project's **Clean URLs** setting (`projects.clean_urls`) is on, sitemap/robots URLs and the auto-generated canonicals (SeoTag + collection item pages) drop the `.html` extension to match hosts that publish extensionless paths, and every uuid-resolved internal link is emitted in the same shape (step 13); exported filenames are unaffected. The flag is read once per export and seeded into each page's `sharedGlobals.cleanUrls`, so a toggle landing mid-export cannot split one bundle. Paginated copies (page 2+) join the sitemap through `pageCounts`, and a noindex page disallows its copies too. Both files cover every exported language; sitemap entries carry hreflang alternates from the same `buildTranslations` the page's own `<link rel="alternate">` tags use, and a noindex page is left out of every alternate set (x-default included).
   Every page render also carries its JSON-LD graph when `siteUrl` is usable — see [Structured data](#structured-data-json-ld) below.
9. **Render global widgets** — each language's pages use that language's own header and footer (read once per exported language; a language with none renders none). They are rendered per page (so each page captures its own enqueued styles/scripts) in `"publish"` render mode, which keeps asset paths relative (`assets/images/logo.png`) instead of absolute API URLs.
   - **Transparent header**: when the header has `transparent_on_hero`, the first widget of each page is checked; if its `schema.json` declares `"supportsTransparentHeader": true` (`widgetSupportsTransparentHeader`), a `transparent-header` class is added to that page's `<body>`.
10. **Render pages** — for each page, and for a paginating page once per copy (`blog.html`, then `blog/page/2.html`, …): render its widgets in order (skipping `header`/`footer`), wrap via `renderPageLayout` (which applies `layout.liquid`), then post-process (steps 10–13). The page `sharedGlobals` carry `renderMode: "publish"`, `assetVersion` (the cache-busting token stamped on CSS/JS URLs — see [§Asset cache busting](#asset-cache-busting)), `siteIcons`, and `currentCanonicalPath`. Each render also carries `outputPathPrefix` (`outputPathPrefixFor(outputFilename)`) and, on a paginating page, `paginationPlan` with that copy's number. Copies keep the base page's `currentCanonicalPath`, so menus and breadcrumbs match page 1.
11. **Format** — when `formatPages` is `true` (the default), each page's HTML is run through **Prettier** (`formatHtml`). On failure the unformatted HTML is written with a warning. Pass `formatPages: false` to `generateSite` to skip Prettier formatting. The OSS export (`exportProjectToDir`) passes the Developer Mode setting: Prettier takes about as long as building the pages and blocks the server, so a normal export writes the HTML as rendered. The sitemap never goes through Prettier; `buildSitemap` indents it.
12. **Storage-path rewrite** — after formatting, any remaining raw `/uploads/` paths are rewritten to published locations: `/uploads/images/` → `assets/images/`, `/uploads/files/` → `assets/files/`, prefixed by the file's depth (`rewriteStoragePaths`). Dedicated tags (`{% image %}`) already resolve via context variables in publish mode; this is the safety net for paths pasted into generic link fields (e.g. a button `href` of `/uploads/files/brochure.pdf`).
13. **HTML validation** (developer mode only) — see [§5](#5-developer-mode-html-validation).
14. **Easter-egg comment + write** — an ASCII comment is prepended at the very top of every page before the doctype:

    ```html
    <!--
    Made with Widgetizer v<appVersion>
    Per aspera ad astra
    -->
    ```

    The file is written as `index.html` when the page slug is `index` or `home`, otherwise `<slug>.html`. Paginated copies go to `<slug>/page/<n>.html`, or `page/<n>.html` for the homepage (`pageOutputPath`). A non-default language's pages go under its folder (`el/index.html`, `el/about.html`, `el/blog/page/2.html`). Internal links inside the HTML follow the project's Clean URLs setting (see `internalHref.js`); file names do not.
15. **Markdown alternate + `.md`** (when `exportMarkdown` is true; page 1 only on a paginating page) — a `<link rel="alternate" type="text/markdown" href="…">` is injected into `<head>` (absolute href when `siteUrl` is a valid URL, otherwise the relative `.md` filename). The page content (widget HTML only, no layout) is then converted to Markdown via `TurndownService` (ATX headings, fenced code blocks, `-` bullets). Non-content elements (`style`, `script`, `noscript`, `form`, `input`, `button`, `select`, `textarea`) are removed and inline style/script/form blocks plus placeholder images are stripped before conversion. Each `.md` is written with YAML frontmatter (`title`, `description`, `source_url.html`, `source_url.md`). Markdown errors are logged and do **not** fail the export.

After pages: collection item pages ([§3](#3-collection-item-page-export)), the validation report ([§5](#5-developer-mode-html-validation)), asset copying ([§4](#4-asset-copying)), and metadata files ([§6](#6-export-metadata-files)).

### Structured data (JSON-LD)

**Product rules.** Structured data is automatic: derive it from the project's identity, page relationships and declared collection fields rather than asking authors to write SEO markup. It should describe the site's actual content. Core owns safe graph output; themes declare collection field meanings and display the same project-owned business details. Use plain-language readiness messages and actions, not a technical configuration screen. Widget-level schemas, arbitrary JSON-LD editors and special About/Contact page types are outside the current feature.

`{% seo %}` appends one `<script type="application/ld+json">` to every page, numbered copy and item page. It does this in preview and export alike, and a project gets it with no theme change. The graph is built by `packages/core/src/structuredData/`: `buildGraph` runs the builders in `GRAPH_BUILDERS`, isolating any that throw, and `serializeJsonLd` prunes empty values and writes `<`, `>`, `&`, U+2028 and U+2029 as `\u` escapes so user text cannot close the element. The tag appends the script inside its own `try`, so a structured-data failure never costs the page its other meta tags.

**Site URL required.** Every node carries an absolute `@id`, so without a usable `siteUrl` the graph is empty and no script is written — never a relative or preview address.

| Page | Nodes |
|---|---|
| Homepage (`index`/`home`, page 1) | `WebSite` (`<site>/#website`); the identity node (`<site>/#identity`: `Organization`, `Person` or the category's local business type) when a name resolves; `WebPage` |
| Other page, homepage page 2+, numbered copy | `WebPage`, plus `BreadcrumbList` when the trail has two or more entries |
| Collection item page | `WebPage`, `BreadcrumbList`, and the type's node when its schema declares a `structuredData` block (News → `BlogPosting`, [Collections §5c](core-collections.md)) |

- **Ids and `url` use the page's own published address** (`pageSelfUrl` in `publishedUrls.js`, shared with the canonical): `<address>#webpage`, `#breadcrumb`, `#article`. An explicit `seo.canonical_url` does not move them. Clean URLs shapes them like every other address, and a homepage is its language's directory: the Site URL root, or `el/` under it.
- **Identity node** (`siteNodes.js`), from `project.siteIdentity` via `resolveSiteIdentity`: `name` (public name, else Site Title), `description`, `url`, `email`, `telephone`, `sameAs` (project profiles only). An organization gets `logo`, a person `image`, and a local business both, plus `priceRange`, `address` (`PostalAddress` from the primary location) and `openingHoursSpecification` (one entry per day and range; a closed day is `00:00`–`00:00`). VeterinaryCare is typed `["VeterinaryCare", "LocalBusiness"]`. `WebSite.publisher` and the homepage `WebPage.about` point at it.
- **`BreadcrumbList`** comes from `page.breadcrumbs`, the same trail the visible breadcrumb draws: the home crumb is its language's homepage as a directory (the Site URL root, or `el/` under it, whatever the Clean URLs value), other crumbs are absolute `canonicalPath` addresses, and a numbered copy's last crumb is named with the page language's `site.breadcrumbs.page` word (`Page N`, `Σελίδα N`), the same word the snippet defaults to. A theme that passes its own `page_label` / `home_label` to the breadcrumbs snippet will show different words than the JSON-LD.
- **Images** use the og:image rules (`publishedImageUrl`): `<site>/assets/images/<file>`, the `large` variant for rasters that have one. The identity logo is tracked as media usage `global:site-identity` ([Media Library](core-media.md)), so the used-images copy in [§4](#4-asset-copying) ships it.

**Readiness.** `exportProjectToDir` returns `structuredData: { readiness }` and `POST /api/export` passes it through. `readiness` is `identityReadiness(siteIdentity, project)`: one `{ item, ok }` for `siteUrl` and `name`, `logo` unless the identity is a person, and `address` for a local business (street, city and country all set). Project details computes the same list for its readiness note beside the form.

**Warnings.** `structuredData.warnings` holds one `{ path, code, fields? }` per item problem found while rendering item pages: `emptyArticleFields` when an item leaves some of its schema's mapped article fields empty (`fields` names them, via core `emptyArticleFields`), `noListingPage` when no page lists the item's collection, and `ambiguousListingPage` when several pages list it and none is the anchor. Both come from `listingParentStatus` in core `breadcrumbs.js`, the same rule the breadcrumb trail uses, so a homepage listing (anchored, or the only one) counts as resolved. Neither blocks the export. The export screen (`ExportCreator`) summarises readiness and warnings in a note after a successful export (`summarizeStructuredData` in `editor-ui/src/utils/structuredDataSummary.js`). In developer mode, `__export__issues.html` gets a "Structured data (whole site)" entry for missing readiness items and one entry per affected item path; these issues carry no line or column.

### The not-found page

A page whose slug is `404` (`isNotFoundSlug` in core `contentAddress.js`) is the site's not-found page, exported as `404.html` and, in another language, `<code>/404.html`. Static hosts show the root `404.html` for a missing address (GitHub Pages, GitLab Pages, Netlify, Vercel, Firebase Hosting; Cloudflare Pages uses the nearest `404.html` up the folder tree; Apache, nginx and S3 take a configured name). `generateSite` gives it this treatment, whatever its own settings:

- **Root-relative links.** The page is shown at whatever address was missing, so its `outputPathPrefix` is the Site URL's path (`siteUrlPathname`: `/repo/` for `https://user.github.io/repo/`, `/` with no Site URL) instead of the usual relative prefix. Everything the generator links (assets, media, menus, page and item links, the language switcher) starts from there; `#section` links stay as they are. A site in a subfolder with no Site URL gets `/`, and its not-found page looks broken there. The [export viewer](#export-viewer) serves an export with its Site URL path as the root, so the page works there: asked for by name (`/404.html`, status 200) or shown for a missing address (status 404). In a file opened from disk, and in the viewer when it is off, the page shows unstyled, since its links start from the server root. What the owner typed is not rewritten: a custom link, custom CSS or a custom script on it should use an address starting with `/` or `https://`.
- **Hidden from search engines.** Its `seo.robots` is set to `noindex` plus the owner's follow choice when the pages are loaded, so the robots tag, the sitemap (left out), robots.txt (a `Disallow` line, when there is a Site URL) and `hreflang` all follow. It has no canonical tag, a hand-set one included (`SeoTag.js`).
- **One file.** A paginated list on it keeps its per-page limit but gets no copies and no pager: the render engine's `planPagination` gives a page at `404` a one-page plan with `pager: false` (so the export and every preview agree), and exposes no `pagination` for such a plan. No Markdown twin is written.
- **Out of trails and switchers.** It is never a collection's listing page, a breadcrumb trail skips it and goes on with the pages above it, and its own trail is always `Home → itself`, whatever parent it stores (`breadcrumbs.js`), and the language switcher never links it: on the not-found page every language goes to its homepage (`buildTranslations`).

Why it works this way, and what was accepted:

- **Root-relative links, not a `<base>` tag.** A `<base>` tag would also make the page work at any depth, but it sends `#section` links (Arch's skip link `#main-content`) to the base address, and the export viewer could only fix it by rewriting the tag. A custom link typed relative (`contact.html`) breaks on this page at a nested address, as it already does on language and item pages.
- **Forced noindex.** Without it a sitemap entry for `/404.html` shows as "Submitted URL not found (404)" in Search Console, and static hosts serve `/404.html` directly with status 200, so it can get indexed. The `Disallow` line is a prefix match like every noindex page's (with Clean URLs on, `Disallow: /404` also covers `/404-guide`); the 404 page follows them.
- **No canonical**, because it would name `/404`, an address that answers 404. **Structured data stays**: its JSON-LD names `/404`, but search engines ignore structured data on a noindex page or a 404 answer.
- **The switcher, both ways.** On the 404 page every language links its homepage (the current one included); on other pages a `404` page in the same translation group (a hand-edited file, an old import) is skipped. A collection item at slug `404`, or a collection with the prefix `404`, is an ordinary page.
- **Menus.** An owner can still put the 404 page in a menu; that link answers 404, by their choice. Only starter content is checked (`validate:theme`).

## 3. Collection Item-Page Export

Collections participate in export only when the request supplies a scope-aware capability: the handler builds `collectionDeps = { storage: req.adapters.storage, scope: req.scope }` and threads it through `exportProjectToDir` into every `renderWidget` / `renderPageLayout` / `renderCollectionItemPage` call (so `| collection` filters in exported pages read items through the same storage adapter as the API). Callers that don't supply `collectionDeps` (e.g. tests) skip collections entirely.

Every collection read in the export goes through one `createCollectionReader` snapshot — validation, `itemPagesForSeo`, the item-reference map, the item loop and, via the render deps, listings and pagination counts. An item added or deleted mid-export therefore can't end up linked without its page, or on two paginated copies.

### Two-Pass Collection Validation (fail-fast)

Before any HTML is written, `exportProjectToDir` enumerates `listCollectionSchemas(storage, scope)` and, for each schema, `collectionReader.sorted(type)`:

- **Pass 1 — gather.** Items are read and validated in every exported language, so an untranslated required field blocks the export. Every collection contributes to `manifestCollections` (`{ type, itemPages, itemCount, itemCountByLanguage }`, feeds `manifest.json`; the counts are accumulated over the exported languages and pushed once per collection). Invalid items (`item.invalid`) are accumulated into `invalidCollectionItems` with their per-field `validationErrors`. For `hasItemPages` collections, valid items (in listing order) are pushed into `itemPagesForSeo` (feeds sitemap/robots) and the item render loop.
- **Pass 1 — template preflight.** A `hasItemPages` collection that has renderable (valid) items but **no** `template.liquid` (`loadCollectionTemplate` returns `null`) is recorded in `missingTemplates`.
- **Pass 2 — refuse.** If any invalid items exist, the export throws `statusCode 400` / "Export failed: invalid collection items" with the full per-item-per-field error list; the reply carries it as `invalidItems` (`{ collection, collectionName, slug, title, language, errors: [{ fieldId, reason, fieldLabel }] }`), which the Export screen lists — the first five, each linking to its item editor, then "and N more". If any templates are missing, it throws `statusCode 400` / "Export failed: missing collection template". Either way **no HTML is written**.

### Item-page render loop

After the page loop, for each `hasItemPages` collection with valid items, every item is rendered to `<slugPrefix>/<itemSlug>.html` (`<lang>/<slugPrefix>/<itemSlug>.html` for a non-default language, with that language's header and footer):

- Fresh per-item `sharedGlobals` (new enqueue Maps) so enqueued assets never bleed between items, plus `outputPathPrefix` derived from the item's output path (`../` — items live one directory deep; `../../` under a language folder) and `currentCanonicalPath`.
- A `pagesByUuid` map and `loadCollectionItemsByUuid(storage, scope, collectionReader)` map are built once and shared, so `menu`/`link`-type item settings that target a page or another item resolve correctly.
- `renderCollectionItemPage(projectId, { schema, item, template, …, headerData, footerData, projectData, siteUrl }, collectionDeps)` returns the full layout-wrapped HTML plus the content-only `mainContentHtml` (for markdown).
- The same post-processing as pages applies, at item depth: Prettier (when `formatPages` is on), storage-path rewrite to `../assets/images/` and `../assets/files/`, dev-mode validation (issues join the same report), the easter-egg comment, and — when `exportMarkdown` — a markdown alternate link and a content-only `.md` (frontmatter adds `collection` and `slug`).
- The template's existence is re-checked defensively inside the loop so a race can never produce partial output.

See [Collections](core-collections.md) for the collection model and item-template semantics.

## 4. Asset Copying

All copying happens **after** HTML generation, into the export's `assets/` tree:

- **Theme assets** — the project's `assets/` directory (e.g. `base.css`, `scripts.js`) is copied to `assets/` with subfolders preserved, excluding dot-named files and folders, OS metadata and the render-time `icons.json` source. Shared dependencies requiring subfolders belong here; widgets enqueue them with `theme: true`.
- **Core placeholder assets** — `placeholder.svg`, `placeholder-portrait.svg`, `placeholder-square.svg` from `STATIC_CORE_ASSETS_DIR` are copied to `assets/` so placeholder-using widgets work.
- **Widget assets** — the project's `widgets/` tree is searched recursively for `.css`/`.js` files, but only filenames registered by script/style enqueues during rendering are selected for copying. Selected files are intentionally flattened into `assets/`. The supported authoring contract requires CSS/JS directly in each widget folder, with widget-prefixed filenames (`slideshow.css`, `comparison-slider.js`) unique across widgets and shared theme assets. Recursive discovery does not imply nested widget asset support: generated URLs retain subpaths while copying drops them. Later copies overwrite filename conflicts. See [Widget asset rules](theming-widgets.md#enqueuing-external-css--js); the app does not currently enforce these requirements, and automated checks belong to the future theme-author CLI.
- **Used images only** — the export's one read of the media metadata (`readExportMedia` in `exportController.js`) decides what to copy, and only images with a non-empty `usedIn` whose `path` starts with `/uploads/images/` are copied to `assets/images/`. For each, all generated public sizes except `thumb` are copied; raster originals are copied only when there is no public `large` variant; SVG originals are always copied. The count copied vs. skipped is logged. If media tracking fails, it falls back to copying the entire `uploads/images/` tree. A stored path that names an original the export leaves out is published as the image's `large` file, which the export holds: rich-text links and images through `resolveRichtextMediaPaths` (given `createPublishedImageNamer`'s answer in publish mode), and any `/uploads/images/…` path a template prints as written through `generateSite`'s `rewriteStoragePaths`. Both follow `publicImageFilename` (`@widgetizer/core/publishedUrls`), the rule the image tag, `og:image` and structured data already use. Rendering and copying share that one read, so they can't disagree about which files exist. If it fails, it isn't tried again: paths keep naming their originals and the copy takes the whole `uploads/images/` tree, so those originals are in the export.
- **Used file assets only** — the same usage-based approach copies non-image file assets (PDFs, audio, video): media files with non-empty `usedIn` whose `path` starts with `/uploads/files/` are copied to `assets/files/`. Files have no size variants. If tracking fails, it falls back to copying the entire `uploads/files/` tree.
- **Containment** — a tracked path is copied only when it resolves inside the project's `uploads/images/` or `uploads/files/` (`uploadSourcePath`); media metadata can arrive from a backup made elsewhere, and a `../` path would otherwise publish a file from outside the project.

The file-asset path (copy to `assets/files/`, `/uploads/files/` → `assets/files/` rewrite, and the `filePath` render variable supplied to widget templates) is what makes referenced PDFs downloadable and MP4/MP3 files playable from the exported static site. See [Media Library](core-media.md) for the shared image/file media model and usage tracking, and [Setting Types](theming-setting-types.md) for the `file` and `video` setting types that themes use to reference a file asset.

### Hidden files and OS metadata

Every file and folder whose name starts with a dot, and OS metadata (`Thumbs.db`, `__MACOSX/`, …), is left out of both the export directory and the ZIP (`isExportableEntry`): a dot entry in a project's `assets/` is a hidden note, a credentials file or a `.git/` folder, never something to publish, and nothing the export writes has such a name. A backslash in a name counts as a folder separator, as it does once the ZIP is unpacked. The rule covers the whole-folder copies (the project's `assets/`, and the two copy-everything fallbacks for uploads) and the ZIP walk. The one exception is `.well-known/` at the export root, the only place a host reads it from; `assets/.well-known/` and a dot entry inside `.well-known/` are left out. No copy step writes to the export root, so only a `.well-known/` added to an export folder by hand reaches the exception. `findWidgetAssets` skips dot entries too, so a file in a widget's hidden folder is never published in place of the enqueued asset it shares a name with. Used images and files are copied by name from the media library, whose upload names never start with a dot.

### Asset cache busting

Exported **CSS and JS** URLs (`.css` / `.js`, any case) carry a `?v=` token so a re-exported site is not served from a stale browser or CDN cache. An author-supplied query survives — `main.js?channel=stable` becomes `main.js?channel=stable&v=…` — and a `#fragment` stays last. Images and other binaries are not versioned.

The token is built once per export by `buildAssetVersionToken` (`packages/core/src/utils/assetUrl.js`), passed to every render as the `assetVersion` global, and appended by `buildAssetUrl` — the single function every stylesheet/script-emitting site goes through (`{% asset %}`, `{% header_assets %}` including its `as: "script"`/`"style"` preloads, `{% footer_assets %}`, and the render engine's enqueued-asset writer). Format:

```
assets/base.css?v=3-0.9.10-20260806T142530
                   │  │      └─ build time, compact ISO 8601, UTC
                   │  └─ Widgetizer version that produced the export
                   └─ per-project export number
```

It is deliberately readable: viewing source on a live site tells you which export is deployed, which Widgetizer version built it, and when.

The **timestamp is what makes the token effectively unique**. The export number is a per-machine counter derived from the local SQLite `exports` table, so a user who backs up a project and imports it on another computer restarts at 1 — without the timestamp that second machine would re-issue `?v=1` for completely different bytes, and clients holding the old cache entry would keep serving the stale asset. The stamp is second-granular: a collision needs the same export number, Widgetizer version and UTC second — two machines exporting the same restored project at once, or one machine that deleted its export history (which lowers the counter) and re-exported within the same second. Accepted as negligible. The version segment keeps only letters, digits, dots and dashes: semver's build-metadata `+` is stripped but the text after it stays (`1.2.3+build.7` → `1.2.3build.7`); prerelease suffixes (`-beta.1`) survive intact.

## 5. Developer Mode (HTML Validation)

When **Developer Mode** is enabled in App Settings (`developer.enabled`), each exported page and item page is validated after formatting via `validateHtml` (`utils/htmlProcessor.js`, built on `html-validate`) with a relaxed ruleset suited to widget-based HTML — it allows inline styles, dynamic widget patterns, style tags inside sections/headers, and Prettier formatting (lowercase doctype, self-closing tags).

Issues are collected across all pages and item pages with severity, line/column, message, rule ID, and a source snippet. If any are found, `generateIssuesReport` writes a `__export__issues.html` report at the export root — a dark-themed, developer-friendly view grouping issues per page with highlighted source context and rule links. It lists at most 500 issues of a page, with the number left out, and of a long source line only the 300 characters around the issue. When dev mode is off, validation does not run, so production exports carry zero validation overhead.

## 6. Export Metadata Files

`widgetizer.forms.json` is the last file of the generated site; the export then copies the used media and writes `manifest.json`:

- **`manifest.json`** (always) — `{ generator: "widgetizer", widgetizerVersion, themeId, themeVersion, exportVersion, assetVersion, exportedAt, projectName, sitePath, collections }`. `sitePath` is the Site URL's path at export time (`/`, or `/repo/`), the root the [export viewer](#export-viewer) serves the export from. `assetVersion` is the `?v=` token stamped on this export's CSS/JS, so a live page can be traced back to the export that produced it. `collections` is `manifestCollections` from the two-pass validation: one entry per collection with `{ type, itemPages, itemCount, itemCountByLanguage }`. `itemCount` is the total across every exported language — the same scope `itemPages` describes — and `itemCountByLanguage` maps each exported language code to its own count. A language the export skipped is absent from both.
- **`widgetizer.forms.json`** (only when the project contains `core-form` widgets) — `buildFormsManifest(pages, appVersion)` (`services/formsManifestService.js`) produces a forms manifest describing each form's fields. It is built and validated with the other checks, before the first file is written; validation errors throw `statusCode 400`, are surfaced to the client, and record no failed export; non-fatal warnings are logged. See [Form Widget](core-form-widget.md).
- **`site.webmanifest`** (when site icons were generated) — references `icon-192.png` and `icon-512.png`.

Finally `recordExport(projectId, version, "<folderName>-v<version>", "success")` records the export in SQLite and trims old versions ([§7](#7-export-management)).

## 7. Export Management

### Versioning & History

Every export operation on a project — create, delete, and project-deletion cleanup — runs through one per-project serializer (`withExportOpLock`, built on `createKeyedSerializer` in `utils/serializeByKey.js`, exported from the package for embedding hosts). An export allocates its version at the start and records it at the end, so overlapping exports would otherwise claim the same version and output dir. A failed export's row is also written inside the lock. The lock is in-process and not reentrant; history reads and downloads are not serialized.

Each export gets an auto-incrementing version. Records live in the SQLite `exports` table (via `exportRepository.js`) and store the **relative** directory name only (e.g. `my-project-slug-v1`); `resolveOutputDir()` prepends the publish path at runtime. Retention is user-configurable (1–50) via `export.maxVersionsToKeep` in [App Settings](core-appSettings.md). See [Database](core-database.md) for the `exports` schema.

### History response enrichment

`getExportHistory` augments each record on read (no stored columns):

- **`sizeBytes`** — total on-disk size via `getDirectorySize` (recursive sum); `null` when the directory is gone (failed export or trimmed by retention).
- **`hasIssuesReport`** — whether `__export__issues.html` exists in the directory. Because that report is written only when dev mode was on **and** issues were found, its presence reliably means "issues found"; its absence can't distinguish "clean" from "not validated".

The response also returns `maxVersionsToKeep` and `developerMode` (the latter gates the Issues column in the history table).

### Automatic cleanup (retention)

`recordExport` calls `exportRepo.trimExports(projectId, max)`; for each trimmed record it removes the physical directory (`resolveOutputDir` + `fs.remove`) and the history entry. The export's own row is written before the trim, so an error while trimming is logged and the export still succeeds; so is a directory that cannot be removed. `deleteExport` removes the directory before the row, so a failed removal keeps the version reserved instead of handing its number to the next export.

### Project deletion — `cleanupProjectExports(projectId)`

Exported as a standalone function: removes **all** export directories and history records for a project. Used when a project is deleted so its publish artifacts don't outlive it; project deletion holds the export lock across this cleanup and the row removal (`{ withinLock: true }`). Directories go first; one that cannot be removed is logged and returned in `orphanedDirs` rather than blocking the deletion.

### Failed-export recording

If `exportProjectToDir` throws, the `exportProject` handler records a `"failed"` row (`recordExport(projectId, nextVersion, null, "failed")`) before responding — except for a refusal from the checks that run before any write (missing homepage, two homepages, invalid items, missing template, homepage pages clashing with a collection, a collection clashing with a language, forms the hosting contract can't register). Those are built with `exportRefusal` (`refusedBeforeWrite`), write nothing and record nothing, so they never take a version number. Errors carrying an explicit `statusCode` return that code with `errorTitle`/`message` (plus `invalidItems` for invalid collection items); theme- and page-read failures map to 404/500; anything else is a generic 500 (with `stack` outside production). A failed export removes its build folder before the row is recorded, so it leaves nothing in the publish dir; if the history row for a finished export cannot be written, the finished folder is removed too. A `.partial` folder whose removal fails is logged, and it goes with the project's next export or with the project's deletion (`cleanupProjectExports` removes `.partial` folders as well, also for a project with no history). A finished folder whose row could not be written and that then cannot be removed stays on disk, untracked. There is no sweep at startup: a host running several processes over one publish dir could have an export in flight. A `.partial` folder left under a project's earlier folder name is not found.

**A broken site is never a finished export.** An export is the whole site, or it fails with a message that names what is wrong. Nothing below is logged and carried past:

| What is wrong | Where it is caught | Outcome |
| --- | --- | --- |
| A page, header, footer or shared-area file that exists but can't be parsed, in a language the site builds | `generateSite`, before the first file (`unreadable` collectors on `listPagesFromDir`, `readGlobalWidgetFromDir`, `readAreasFromDir`; the editor's own listings still skip such a file). A damaged homepage file is named before the homepage checks, so it isn't reported as missing; a page file in a folder for a language the site leaves out, or a dot-file such as macOS's `._about.json`, is no page of the site | refusal `UNREADABLE_CONTENT` (`{ files }`, paths relative to the project), `400`, no history row |
| `layout.liquid` missing | `generateSite`, before the first file | refusal `MISSING_LAYOUT`, `400`, no history row |
| A layout, widget or collection-item template that fails, or a widget whose template the theme doesn't have | The render engine still answers its error markup (the preview shows it in place), and records the failure on `sharedGlobals.renderErrors` when the caller supplies that array. `generateSite` supplies it, yields none of those pages, renders the rest, and refuses once with every page that failed | `RENDER_FAILED` (`{ pages: [{ path, pageId?, name?, errors: [{ kind: "widget" \| "layout" \| "item", type?, widgetId?, message }] }] }`), `400`, history row `failed` (other pages were written) |
| The site icon can't be made from its image | `generateExportSiteIcons({ failOnError: true })`; a file error while writing the icons (one with a `code`, such as a full disk) is a write failure instead | `SITE_ICON_FAILED` (`{ message }`), `400`, history row `failed` |
| A page's Markdown copy can't be produced | `generateSite` (the page already links to it) | the error propagates: `500`, history row `failed` |
| Any file the stream yields can't be written, `softFailure` entries included (`sitemap.xml`, `robots.txt`, Markdown, widget CSS/JS) | `exportProjectToDir`'s write loop, which does not call `softFailure` | `500` naming the file, history row `failed` |
| The widgets folder can't be read (`failOnAssetScanError: true`), or the theme's assets, the placeholder images, a used image or file, or a copy-everything fallback can't be copied | `exportProjectToDir` (`copyFailures`, checked once the manifest is written) | `500` naming each file, history row `failed` |

Every message goes through `withoutServerPaths` (render-engine's `serverPaths.js`, which the preview's error boxes use too) before it reaches a reply: a path inside a folder it is given (the project, the export's build and output folders, the core snippets and widgets, the data and app folders, the OS temp folder) becomes relative to it, and any other absolute path keeps its last part. The server log keeps the full error. A message names at most two pages, files or failures, then a count; the server log lists them all. `softFailure` stays in `generateSite`'s contract for an embedding app that can carry on without a file; the standalone export can't. Still tolerated, with a console warning: a page that Prettier can't format (written unformatted), a tracked image or file missing from disk (skipped), and a `sitemap.xml` / `robots.txt` that can't be built from the Site URL. A corrupt collection item, menu or widget `schema.json` is still skipped by its own reader. Six core tags catch their own errors, write them into an HTML comment and are not recorded: `seo`, the header and footer asset tags, custom CSS, and the custom head and footer scripts.

### API Endpoints

All export actions mount under `/api/export` (the `export` router is attached to the **project-scoped** router). The mutating/listing routes are **scope-resolved**: the active project comes from `req.scope` (set by `resolveActiveProject` from the `X-Project-Id` header) — there is **no** `:projectId` in the path. The browser-native serve/download routes stay keyed by `exportDir`.

| Method & Path | Scoping | Purpose |
| --- | --- | --- |
| `POST /api/export` | `X-Project-Id` → `req.scope` | Create a new export (`{ exportMarkdown }` optional in body); the response includes `structuredData: { readiness, warnings }` and `warnings` (skipped languages) |
| `GET /api/export/history` | `X-Project-Id` → `req.scope` | Export history (with `sizeBytes`, `hasIssuesReport`, `maxVersionsToKeep`, `developerMode`) |
| `DELETE /api/export/:version` | `X-Project-Id` → `req.scope` | Delete a specific export version |
| `GET /api/export/files/:exportDir` | `exportDir` (scope-bound) | Entry-file info for an export |
| `GET /api/export/download/:exportDir` | `exportDir` (scope-bound) | Download an export as a ZIP |
| `GET /api/export/view/:exportDir` | `exportDir` (scope-bound) | View the export's entry file (`index.html`): a page that moves on to the [export viewer](#export-viewer), or the file itself when there is none |
| `GET /api/export/view/:exportDir/*filePath` | `exportDir` (scope-bound) | View a specific exported file the same way. Served from the app, an extensionless path also tries `<path>.html` then `<path>/index.html`; a trailing-slash path tries `<path>.html` then `<path>/index.html` |

Every candidate is confined to the selected export directory, and a request that escapes it answers 404 — the route does not distinguish "outside the export" from "missing".

### Export viewer

The view routes above serve an export on the app's own origin under `/api/export/view/<dir>/`, where a URL starting with `/` resolves against the app, not the export. The export viewer serves it on a second origin (its own port) with the Site URL's path as the root, the way a static host does, so root-relative links, the 404 page and missing addresses behave as they will once published.

**Pieces.** `builder-server` never binds a socket: it provides the listener-free site app (`createExportSiteApp({ getCurrent })`, `services/exportSite.js`) and reads an optional `exportViewer` adapter in the view routes (not a required adapter key; hosted injects none and blocks the export routes). The OSS shell supplies `LocalExportViewer` (`packages/adapters-local/src/LocalExportViewer.js`), which owns the port and the address, and starts it after the app binds (`app/viewerStartup.js`); the log says `Export viewer is running on …`, or why it is off or failed. A viewer failure never stops the app.

**The hand-off.** After the scope check (`exportDirBelongsToScope`), a ready viewer whose `baseUrlFor(req)` gives an address gets `show({ exportDir, exportRoot, sitePath })`, making that export the one it serves, and the route answers `200` with a page that moves on to `<viewer>/__widgetizer/view-start?to=<sitePath><file><query>` with `location.replace` (each file-path segment re-encoded, so `#`, `%` and spaces survive; the script carries the View URL's `#fragment` along, and a `<noscript>` meta refresh covers a browser without scripts). Not a `302`: Safari ignores the start page's `Clear-Site-Data` when the page is reached through a redirect from another origin (tested; it honours it after a script navigation from one). `sendNavigationPage` (`services/exportSite.js`) builds both this page and the start page. Otherwise (no viewer, not ready, no address, or a scope failure) the file is served from the app itself. `sitePath` comes from the export's `manifest.json` (written by `exportProjectToDir` as `siteUrlPathname(siteUrl)`); an export without it uses the project's current Site URL path, so if that path changed since, its 404 page keeps the old prefix and shows broken until re-exported.

**One viewer, the last export viewed.** There is one viewer port, showing the export last opened: viewing a second version replaces what an open viewer tab shows on its next navigation, and every export shares the viewer's origin.

**The start page** (`/__widgetizer/view-start`, reserved on the viewer origin) answers `200` with `Clear-Site-Data: "storage"` (a normal page, since Safari ignores the header on a redirect and on any page reached through a redirect from another origin) and moves on with `location.replace`, plus a `<noscript>` meta refresh. It parses `to` against a fixed origin and accepts it only when it stays on that origin and has no control characters (so `//host`, `/\host` and absolute URLs fall back to `sitePath`), then emits the parsed **path only** (`pathname + search + hash`), never the raw string; a path starting with `//` gets `/.` in front so it can't be read as a host. Being path-only, the destination resolves against whatever address the browser used for the viewer, so the viewer itself trusts no `Host` or `X-Forwarded-*` header. The script keeps the View URL's `#fragment` when the destination has none.

**Serving** (`createExportSiteApp`):

- `GET`/`HEAD` only (`405` otherwise); every response `Cache-Control: no-store`, since one origin serves different exports over time; no CORS headers.
- No export shown yet: a short page ("Open an export from the Export page"), status `404`.
- `/` (and the site path without its trailing slash) redirects to `sitePath` when that isn't `/`; any other path outside `sitePath` is a plain `404`.
- Inside `sitePath`: the rest is resolved with `resolveExportFile` (the Clean URLs fallbacks above, regular files only, contained), with the same content types and dot-folder handling as the app's view route. Decoded `..`, `.`, backslashes and NUL get a plain `404`.
- An existing file answers `200`, `404.html` asked for by name included. A miss shows the nearest `404.html` walking up from the requested folder to the export root (`/el/missing` gets `el/404.html` when it exists, else `404.html`) with status `404` (Cloudflare Pages' rule; most hosts show only the root one), or a plain `404` when the export has none.

**Port** (`LocalExportViewer.start`, on the app's `HOST`):

- `EXPORT_VIEWER_PORT` set to a port: that port; if it's taken, the viewer stays off (logged) and View serves from the app. `0` asks the OS for a port.
- `EXPORT_VIEWER_PORT=off` (any case): no viewer (below).
- Anything else: the viewer stays off (logged).
- Otherwise, when the app's port was asked for: **one above it** (3001 → 3002), if it is free on `127.0.0.1`, `::1`, `::` and `0.0.0.0` (on macOS a bind on `127.0.0.1:P` succeeds while another program holds `[::1]:P`, and `localhost:P` could reach that program); else an OS-assigned port.
- When the app itself is on an OS-assigned port (`PORT=0`, the desktop app): an OS-assigned port.

**Address** (`baseUrlFor(req)`, worked out per request to the app):

1. `EXPORT_VIEWER_URL`'s origin (`overrideOrigin`): an absolute `http://` or `https://` URL, with any path, query or fragment dropped (a warning when the viewer starts), since the viewer serves the site from `/` and the start page moves on to path-only destinations; a proxy that serves the viewer under a path can't work, so it needs its own host or port. Anything else is ignored (a warning when the viewer starts) and the rules below apply; `origins()` and Electron's `viewerOriginsFromEnv` apply the same rule.
2. When the port was defaulted to the app's + 1 (not when `EXPORT_VIEWER_PORT` happens to equal it): the request's protocol and hostname with **the port the browser used plus one** (`http://localhost:8080` → `:8081`; `https://builder.example.com` on 443 → `:444`). Under `trust proxy` (on when `NODE_ENV=production`) Express reads `X-Forwarded-Host`/`-Proto`, and a numeric first `X-Forwarded-Port` value is taken as the browser's port.
3. Otherwise: the request's protocol and hostname with the viewer's own port (the desktop app; a fixed `EXPORT_VIEWER_PORT`, which in Docker must be published on the same host port or paired with `EXPORT_VIEWER_URL`).

A malformed host gives no address, and View serves from the app. Behind a proxy the address is derived from the request to the **app**, so that proxy must pass `Host` and `X-Forwarded-Proto` (`DOCKER.md` has the nginx and Caddy rules).

**Limits.** `Clear-Site-Data` clears localStorage, sessionStorage and IndexedDB only in a secure context (loopback or HTTPS), so over plain HTTP on a LAN address nothing is cleared. Cookies are never cleared: the `"cookies"` directive clears them for the whole registrable domain, signing the user out of other apps on `localhost`, so a viewed site's cookies survive between views. On loopback the viewer origin passes the API's CORS check (it trusts every local origin), so exported scripts can still call the editor API, as the live preview's can.

**`EXPORT_VIEWER_PORT=off`** is a last resort for installs that can expose only one port: View serves from the app as above, so root-relative links and assets break, every 404 page shows unstyled with dead links, a missing address answers JSON instead of the 404 page, exported scripts run on the app's own origin, and nothing is cleared between views. The exported files are unaffected.

**Desktop app.** The server reports the viewer's origins in `server-ready`, and the content windows accept them (see [Electron](core-electron.md#new-windows-and-outside-links)).

### Smart entry-file detection

When viewing/serving an export, `findEntryFile` prefers `index.html`, then `home.html`, then the first HTML file — so exports still open even if the main file was renamed.

### Downloads

ZIPs (`archiver`, level 9) bundle all generated HTML, the full `assets/` tree, root metadata (`manifest.json`, and when present `widgetizer.forms.json` / `site.webmanifest` / site icons), and the preserved directory structure — ready to deploy to any static host. The ZIP walk leaves out what the copies do (see [Hidden files and OS metadata](#hidden-files-and-os-metadata)), so a dot entry already in an export folder (added by hand, or by an older version) is not downloaded either.

## 8. Storage & Cross-Tenant Safety

Export directories live under `data/publish/` via `getPublishDir()` (from `packages/builder-server/src/config.js`). The current export route is **scope-bound but filesystem-backed**: it resolves through `req.scope`, then `exportDirBelongsToScope()` rejects any path separator or `..` token first, anchors the directory name to exactly `<folderName>` or `<folderName>-v<digits>` (an anchored allowlist, not a prefix match), and finally `isWithinDirectory()` confirms it stays inside the publish dir. The `PublishAdapter` exists as an adapter contract/local implementation, but this static export route writes and serves local files directly today. This prevents one tenant from serving another tenant's export. Byte-neutral for OSS standalone: the single active project's own request always matches.

See [Packages & Adapter Architecture](core-packages.md) and [Platform Security](core-security.md#11-cross-tenant-safety-multi-tenant-host-contract) for the isolation contract, and [core-architecture.md](core-architecture.md) for the package map.

---

**See also:**

- [App Settings](core-appSettings.md) — Export retention limit and developer mode
- [Media Library](core-media.md) — Image/file media model and usage tracking that drive selective copying
- [Setting Types](theming-setting-types.md) — The `file` and `video` setting types for referencing file assets
- [Collections](core-collections.md) — Collection model and item-template rendering
- [Form Widget](core-form-widget.md) — The `core-form` widget and the forms manifest
- [Platform Security](core-security.md) — Path-traversal and cross-tenant export-serving safeguards
