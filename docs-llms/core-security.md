# Platform Security

This document covers all security measures in Widgetizer: input validation/sanitization, HTTP headers/CORS, SVG sanitization, error handling, advanced-theme raw-code injection, upload limits, import/export path-traversal, preview isolation, the cross-tenant contract, and link/URL safety.

> **Architecture note.** The backend is the adapter-agnostic `@widgetizer/builder-server` package; shared primitives (URL safety, path security, the `Scope`/`LIMIT_KEYS` contract) live in `@widgetizer/core`; the React editor is `@widgetizer/editor-ui`. For the adapter / DI / `Scope` / `LIMIT_KEYS` model that §11 builds on, see [Packages & Adapter Architecture](core-packages.md).

---

## Implemented

### 1. Input Validation & Sanitization

All incoming data is validated and sanitized before reaching controllers.

- `express-validator` rules on every API route that accepts input
- `validateRequest` middleware (`packages/builder-server/src/middleware/validateRequest.js`) centralizes the validation-result check (one place, all routes)
- Plain-text fields (project/page/menu names, descriptions, SEO text, menu labels and canonical URLs) use `stripHtmlToText()` (`packages/builder-server/src/services/sanitizationService.js`) — DOMPurify with `RETURN_DOM_FRAGMENT` + `textContent`, so all HTML is stripped and `&`, `<`, `>`, `"`, `'` are kept exactly as typed. Sanitizing to a string instead re-serialises, which stored `&amp;` whenever the value also contained a tag (fixed 2026-09-16). Sanitizing runs to a fixed point, so a value survives the route validator, the controller and every later save unchanged — which also means rows saved BEFORE the fix keep their `&amp;` as literal text: re-saving cannot tell old encoding apart from an ampersand entity the user typed, so only retyping the text clears it
- Every value cleaned with DOMPurify is checked first, so a small crafted one can't hold up the process — see §5
- Widget/block settings and collection-item settings use schema-aware sanitization via `sanitizationService.js` (DOMPurify for richtext, protocol blocking for links, allowlists for image/gallery/table) — see §2
- Text/textarea fields rely on LiquidJS autoescape (`outputEscape: "escape"`) at render time

### 2. Schema-Aware Setting Sanitization

`sanitizationService.js` sanitizes each setting value by its declared schema type. The same per-type logic backs widget settings (`sanitizeWidgetData`), collection-item settings (`sanitizeCollectionItemData`), and theme settings (`sanitizeThemeSettingValue`, applied to each setting a save changes and each value a preview is sent), so a value is sanitized identically wherever it comes from.

**Theme settings that become CSS.** A setting with `outputAsCssVar` (and every `font_picker`) is written into the page's `:root` rule, so it holds one value and nothing that could end its declaration or run on into the next. The rule is in `@widgetizer/core/cssVariables` and is applied in four places:

- **On save:** a font is one from `fonts.json` at a weight it offers; `text`/`textarea` text with `outputAsCssVar` must not contain `;`, `{`, `}`, `<`, `>` or a control character, and must close everything it opens: a comment (`/*`), a quoted string, a bracket (`(`, `[`), an unquoted `url(` (read as CSS reads it: one address up to its `)`, broken if it holds a quote, `(`, space or backslash), with no stray `)` or `]` and no backslash outside a quoted string. CSS reads on past the `;` while one of those is open (or the `;` is escaped), so such a value takes the declarations after it; a backslash could also spell `url(` another way. A value that fails falls back to the setting's default (`VALUE_CORRECTED`), like any other invalid value. Colour, range, number, select and checkbox values are held to their own formats (a select to one of its options). A theme's own `default` is not checked on save; on render it is held to the same rule as any value.
- **On render:** `{% theme_settings %}` strips those characters from every value (`cssVariableValue`) and leaves out a value that still leaves something open, since a value stored before the checks, or carried across a theme update, is still written on every render. It leaves out a setting whose group or id is not `[A-Za-z0-9_-]+` (they form the variable's name) and any `code` setting. `collectThemeFonts` takes only a weight the font offers, because weights are written into the font stylesheet's URL.
- **In previews:** the settings' structure comes from the project's stored `theme.json`, never from the request (`previewThemeSettings`): the stored setting's type picks the check a posted value gets, posted settings the stored file lacks are ignored, and a posted value equal to the stored one (or to the stored default) is kept as it is, so a preview shows an untouched value the way the published site does. A missing `theme.json` answers `404 THEME_SETTINGS_MISSING` and an unparsable one `500 THEME_SETTINGS_UNREADABLE`.
- **In the live preview:** the editor sends each text value as the tag writes it (stripped, or left out), and `updateCssVariables` sets each variable with `setProperty` on the theme tag's own `:root` rule, never as CSS text, and only for keys that are custom-property names. So a value typed but not yet saved shows as the page would write it (stripped, or left out), while saving it resets it to the default.
- **Tested against the specification:** the check is written by hand, so `cssValueSecondOpinion.test.js` runs generated values through it and through `@csstools/css-tokenizer` (a dev dependency that reads CSS as the CSS Syntax specification says). For those values, every one the check keeps must be one the tokenizer reads as self-contained, and the check may refuse more only for a backslash or a `url(` straight after a non-ASCII character outside a string or comment (browsers read that `url(` differently). It is a second opinion on top of the focused tests, not a proof: it doesn't cover the stripping of `<` and `>`, which only matters to HTML.

Theme settings are saved through `PATCH /api/themes/project/:projectId` only, which takes each setting's type from the stored file. `custom_css`, `custom_head_scripts`, `custom_footer_scripts` and the embed widget stay raw on purpose: they are owner features, and none of the above lets another setting turn into one.

- **`text` / `textarea`** — left untouched; LiquidJS autoescape handles them at render. (Theme settings flagged `outputAsCssVar` are held to one CSS value, as described above.)
- **`richtext`** — stores Tiptap HTML; the editor controls are not the security boundary. `sanitizeRichText` runs DOMPurify with a fixed base tag allowlist (`p strong em a br span ul ol li`) at the server save/render boundary (theme settings on save; widget/page and collection values before render). Headings (`h2`–`h4`) and `<img>` are **opt-in per field** via `allow_headings` / `allow_images` — the flags are real render-boundary contracts, added to the DOMPurify `ALLOWED_TAGS`/`ALLOWED_ATTR` only when the field declares them. When `<img>` is allowed, an `afterSanitizeAttributes` hook drops any `<img>` whose `src` is not an exact in-project upload path (`/uploads/(images|files)/<safe-filename>`, regex `^\/uploads\/(?:images|files)\/[A-Za-z0-9._-]+$`), rejecting external/tracking-pixel sources and traversal. Output via `| raw`. Anchors may also carry stable internal-link references — `data-page-uuid` / `data-collection-item-uuid` — which are in the base `ALLOWED_ATTR` (only those two `data-*`; any other `data-*` is stripped), so richtext links follow page/item renames and clear on delete at parity with structured `link` fields (resolved at render via `resolveRichtextLinkRefs`, `packages/core/src/utils/richtextLinks.js`).
- **`link`** — `sanitizeLink` runs the href through `sanitizeHref` (§12); `link.text` is left for autoescape.
- **`image`** — `sanitizeImageSettingValue`: keeps any safe in-project absolute path (so a non-upload theme asset like `/default-logo.png` survives), blanks anything else.
- **`file`** — selected upload path string for `/uploads/files/...`; currently not schema-sanitized like `image`, so templates should use controlled upload paths and basename-derived labels. Static export rewrites referenced `/uploads/files/` paths into `assets/files/`.
- **`video`** — `sanitizeVideoPath`: keeps only an MP4 in the project's file uploads (`^/uploads/files/[A-Za-z0-9._-]+\.mp4$`, no `..`); external URLs, other file types and non-strings are blanked (theme settings fall back to the schema default), so templates can build the playable URL from the basename.
- **`gallery`** — `sanitizeGalleryValue`: an ordered array; each entry must pass the **strict** `sanitizeImagePath` (`/uploads/images/…` only); non-strings and bad paths are dropped, a fully-invalid gallery collapses to `[]`.
- **`table`** (collection items) — `sanitizeTableValue`: rows are rebuilt **only** from the schema's declared column ids, so stale/unknown keys (e.g. a smuggled `__proto__`) are never read or copied (no prototype pollution). Each cell is normalized by its column type (`text` → string-or-`""` in v1); fully-empty rows are dropped.
- **`date`** — `sanitizeDateValue`: coerces to a valid `YYYY-MM-DD` calendar date or `""` (rejects impossible dates like `2026-02-30`).
- **`code`** — intentionally not sanitized or transformed (embeds, custom CSS/JS). Normal `{{ value }}` Liquid output still autoescapes; code only becomes executable/markup when a template emits it through an explicit raw sink such as `| raw` or the custom CSS/head/footer script tags.
- Theme-setting scalars (`color`, `number`/`range`, `checkbox`, `select`/`radio`, `font_picker`) are type-validated and fall back to the schema default when invalid.
- **`number` / `range`** in widget, block and collection-item settings are clamped to the schema's `min`/`max` before render, so a value stored out of range renders inside it; `""` (a cleared number) and non-numeric values are left as they are. The editor's number input clamps on blur too, and `planPagination` clamps the per-page value the same way so the pager counts the pages the list renders.

The image-path allowlists are strict allowlists (not blocklists) because the value can reach an unescaped `<img src>` sink — see §12.

### 3. HTTP Security Headers

`helmet` in `applySharedMiddleware` (`packages/builder-server/src/createApp.js`) with intentional relaxations for preview compatibility:

| Directive | Value | Reason |
|-----------|-------|--------|
| `contentSecurityPolicy` | `false` | Preview iframe needs inline styles/scripts from widgets |
| `crossOriginEmbedderPolicy` | `false` | Widgets load cross-origin iframes (YouTube, Maps, etc.) |
| `crossOriginResourcePolicy` | `cross-origin` | Allow SVGs and assets in preview iframe |
| `frameguard` | `false` | Preview renders in iframe via `/render/:token` |
| `referrerPolicy` | `strict-origin-when-cross-origin` | YouTube/Vimeo need Referer to validate embeds |
| `crossOriginOpenerPolicy` | `false` | YouTube player needs cross-origin popup communication |

### 4. Cross-Origin Resource Sharing (CORS)

- Local origins only (`applySharedMiddleware` in `createApp.js`): `cors` is given an origin predicate that allows `http:`/`https:` origins on `localhost`, `127.0.0.1` and `[::1]` (any port), plus requests with no `Origin` header. That keeps the dev split-origin flow (Vite :3000 → API :3001) working; same-origin consumers (Electron, the packaged web build serving the SPA) need no CORS at all. Allowed origins may also read `Content-Disposition` (`exposedHeaders`), so the dev editor saves a backup under the server's timestamped file name. Any other origin gets no `Access-Control-Allow-Origin` header, so a foreign website open in the same browser cannot read the unauthenticated local API cross-origin. A configurable, environment-specific allowlist for embedding hosts is still [pending](#cors--csp-hardening).

### 5. Markup Too Complex to Clean, and SVG Sanitization

**The check before DOMPurify.** DOMPurify on jsdom builds the whole page before cleaning it, synchronously, and a few KB of crafted markup can take it seconds: the HTML rules reopen unclosed formatting tags in every later paragraph, and removing a tag copies everything inside it. `isMarkupTooComplex` (`packages/builder-server/src/utils/markupLimits.js`) runs the same parser (`parse5`) into a plain tree first and stops it at the first limit passed: 50 levels of nesting, 200 attributes on a tag, 500 HTML tags other than ordinary text tags (table tags count towards these; SVG tags don't), or a total amount of work relative to the size of the value, with a fixed ceiling. The children of a tag that will be removed count for more the more there are, because moving them out takes time that grows with their square; each sanitizer names the tags it keeps. The three sanitizers in `sanitizationService.js` call it themselves, so stored content, imports and backups are covered as well as saves:

- `stripHtmlToText` drops the angle brackets of such a value, or of one over 20,000 characters, and keeps every word, including those that were inside a tag.
- `sanitizeRichText` returns such a value, or one over **200,000 characters** (tags included; about 30,000 words), as unformatted words with everything left escaped, since the result is output with `| raw`. Page and collection rich text is cleaned when it is rendered, so the stored value isn't changed. Theme-setting rich text is cleaned when it is saved, so there the plain words are what is stored, and the save reports the setting as corrected.
- `sanitizeSvg` throws `MarkupTooComplexError`; the upload refuses that file with the code `SVG_TOO_COMPLEX` and stores the rest of the batch.

The check bounds one value: about a second for text, and a few seconds for an SVG of several MB that is mostly text. Many large values in one widget, listing or menu add up, so `sanitizeWidgetData`, `sanitizeCollectionItemData`, the menu save's `sanitizeMenuItems`, and `mergeThemeSettingChanges` and `previewThemeSettings` for theme settings are async: they let the event loop turn after about every 50,000 characters cleaned (`pauseIfDue`; the shortest value counts as 500, about what cleaning it costs), which keeps other requests served and lets jsdom's memory be freed. Always await them before using the data; a new loop that cleans many values must await `pauseIfDue` after each one. A theme settings save changes each setting at most once and holds at most 1,000 changes. The total time for one request or page isn't bounded, and some cleaning doesn't pause: fields a form has a fixed number of (names, SEO text, business details, whose length and number of locations `readSiteIdentity` checks first). New code that cleans author-supplied markup with DOMPurify must go through the same check. Formatting and validating exported pages (`utils/htmlProcessor.js`) parses the whole page without it, so a page with very large custom code can be slow to export; an embedding app can turn formatting off with `generateSite`'s `formatPages`.

**SVG uploads.**

All uploaded SVG files are sanitized twice:

1. Client-side with `DOMPurify` before upload (`packages/editor-ui/src/hooks/useMediaUpload.js`)
2. Server-side with `isomorphic-dompurify` (SVG profile) on receipt (`packages/builder-server/src/controllers/mediaController.js`)

Theme/project **icon** SVG bodies (`assets/icons.json`) get a third sink-side pass in the editor — see §11. For the upload pipeline detail, see [Media Library](core-media.md).

### 6. Two-Tier JSON Body Limits

JSON body parsing is applied **per-router**, not globally, so the page-content save route can carry a larger payload than the rest of the API (`packages/builder-server/src/middleware/jsonParser.js`):

- `standardJsonParser` — `express.json({ limit: "2mb" })`, the default for most routers
- `editorJsonParser` — `express.json({ limit: "10mb" })`, applied to the page-content save route (`routes/pages.js`) and the collections router (`routes/collections.js`)

Both refuse a body nested more than 100 levels deep with a `400` (`DATA_TOO_NESTED`): code that walks content calls itself once per level, and an indented file grows with every level. For the same reason `utils/contentJson.js`, which writes the content files, leaves out the indentation when a file would pass 1 MB.

A list in a body is checked as a whole (`segmentsToDelete`, `slugsToDelete` and `slugList` in `middleware/slugValidators.js`), never with express-validator's `field.*`, which compares every entry with all the others. One request may delete at most 10,000 pages or collection items.

This bounds request body size to mitigate memory-exhaustion DoS while leaving headroom for large page/collection documents.

### 7. Global Error Handling

Custom error-handling middleware (`packages/builder-server/src/middleware/errorHandler.js`) registered as the final middleware. It:

- Maps multer's `LIMIT_FILE_SIZE` (a streaming size cap hit mid-upload on a project or theme ZIP) to `413`
- Maps a `WidgetizerError`'s numeric `statusCode` (from `@widgetizer/core`, thrown by adapters/handlers) directly to that status, and surfaces its stable machine-readable `code` (e.g. `PROJECT_MISMATCH`) in the JSON body
- Prevents crashes from unhandled exceptions and **suppresses stack traces in production** (`stack: null` when `NODE_ENV === "production"`)

### 8. Advanced Theme Settings Security

`custom_css`, `custom_head_scripts`, and `custom_footer_scripts` are rendered through custom Liquid tags that output raw content **without sanitization**. This is intentional — it mirrors how CMS platforms like WordPress handle admin-level custom code injection.

**Security model assumptions:**

- Users have full control over their own projects
- Users understand the implications of injecting raw HTML/CSS/JS
- Theme authors control whether to include these tags in `layout.liquid`

**Known risks:** XSS via custom scripts, CSS injection, CSP bypass, third-party script supply-chain risk. These are accepted trade-offs documented for users and theme authors. See the [theming docs](theming.md) for user-facing guidance.

### 9. Upload Safety Limits

File-size and image-dimension safety limits are enforced inline in each upload handler:

- **Image dimensions** — Sharp `limitInputPixels` (100M pixels) in `mediaController` and `themeController`
- **File sizes** — media uploads are held to the limits adapter's `MAX_UPLOAD_SIZE_BYTES` per file (streamed to temp files, an oversized file refused on its own, the request aborted past 10 × that) and to its optional `reserveStorage` in total; ZIP imports and theme uploads use multer size limits from app settings in `themeController` and `projectController`. `MAX_UPLOAD_SIZE_BYTES` is the cross-tenant floor (§11)
- **Request body sizes** — the two-tier JSON body parser (§6)
- **Stored file names** — `normalizeUploadName` (`packages/builder-server/src/utils/uploadFileName.js`) keeps the uploaded name but reduces it to lower-case ASCII `[a-z0-9-]` (transliterated, at most 60 characters) plus a lower-case extension, falling back to `image`/`file`; the image-path allowlist in §12 relies on that charset. Collisions are numbered case-insensitively, counting a raster image's `-{size}` variant names too, so neither a legacy `photo.JPG` nor an existing `photo-small.jpg` is ever overwritten

See [Media Library](core-media.md) for the upload pipeline.

### 10. Project Import/Export & Theme Upload Security

Both project import and theme upload accept ZIP files from external sources. Implemented protections:

**Upload handling:**

- `multer` with **disk storage** (`data/temp/`) — no in-memory buffering
- Configurable size limit via `export.maxImportSizeMB` app setting (default 500MB), shared by both flows
- MIME type + extension validation (`.zip` only)
- ZIP bomb guard: both flows unpack through `utils/zipSafety.js`, which refuses a ZIP once the bytes it actually unpacks to pass 100 times its size on disk (`MAX_COMPRESSION_RATIO`); recorded entry sizes are only a first filter, since a ZIP can misstate them. Each entry is streamed to disk and checked against its recorded length and CRC; an entry name must be the plain path itself (no `.`/`..`/empty segments, `\` read as `/`) and no two entries may write the same file, so one name cannot stand in for another. Real backups and themes unpack to little more than their size.
- ZIP limits, in the same file. Opening a ZIP refuses one with more than 50,000 files and folders listed (165,000 in a project backup: room for 33,000 images of five files each, and already 1.5 GB of memory, because adm-zip takes about 9 KB for every entry), 20,000 folders in all, a path more than 20 folders deep, or a path longer than 1,024 bytes (the most macOS allows): adm-zip makes an entry for every folder on every path, so without these a small ZIP could use up the server's memory before anything is unpacked. The check runs inside adm-zip's own reading of the names (`limitedNameDecoder`), before it makes those entries. Unpacking refuses a JSON file over 16 MB (64 MB for the image list, `uploads/media.json`), because the app reads those whole. The app keeps its own files within that: a request is smaller, and a theme settings save, which adds to one file, is refused when it would take `theme.json` past 16 MB (`THEME_SETTINGS_TOO_LARGE`). Indentation isn't counted (up to 128 MB with it), so a large page of many small values, which grows several times when written, still restores. A name counts as JSON when it has `.json` anywhere in it once look-alike letters and invisible characters are reduced to plain ones, because the disk may read such a name as a `.json` file. In a project backup, the user's own files under `uploads/images`, `files`, `audios` and `videos` have no such limit. The two routes work on one ZIP at a time (`oneZipAtATime`), since an open ZIP stays in memory until its request ends. A real theme is up to 7 folders deep with about 850 folders.

**Path traversal protection:**

- All file/directory access validated with `isWithinDirectory()` (`packages/builder-server/src/utils/pathSecurity.js`, a thin wrapper over the single implementation in `packages/core/src/utils/pathSecurity.js`)
- Uses `path.resolve()` + `path.relative()` boundary checks
- Rejects paths where `relativePath.startsWith("..")` or `path.isAbsolute(relativePath)`
- Replaces the naive `startsWith(basePath)` pattern which could be bypassed by sibling-prefix directories

**Import isolation:**

- Extract to isolated temp directory first, validate before copying
- Generate new UUID and slugified `folderName` on every import
- Validate manifest (`project-export.json`), JSON structure, project details (theme/preset as single folder names, text fields as text), and theme existence
- Leave out top-level dot entries (theme-update working folders) and refuse media paths outside `uploads/images` or `uploads/files`, media translations for languages the project lacks, and collection item slugs that are not plain slugs — a backup made by the app never holds these
- Atomic behavior: full success or full cleanup on failure

**Temp file cleanup:**

- Project import: cleanup in both success path and outer catch
- Theme upload: cleanup via `finally` block on all code paths

See [Site Exporting](core-export.md) for the export/import flow detail.

### 11. Cross-Tenant Safety (Multi-Tenant Host Contract)

`@widgetizer/builder-server` is adapter-agnostic and can be embedded in a multi-tenant host (Widgetizer Hosted) that injects cloud adapters via `createEditorApp({ adapters })` (`packages/builder-server/src/createApp.js`); the OSS shell builds local adapters in `app/server-common.js`. The `Scope` shape (`{ actor, projectId, folderName }`), the `LimitsAdapter`/`LIMIT_KEYS` model, and the storage/asset adapter contracts are defined in [Packages & Adapter Architecture](core-packages.md) — this section only lists the security controls the OSS code must uphold so one tenant's data, paths, or limits can never reach another.

**Authz happens at the resolver, not bolted onto routes.** Tenant/actor ownership checks live in the injected `ScopeResolver` implementation. `resolveActiveProject` then sets `req.scope` / `req.activeProject`; controllers read those instead of resolving projects themselves. On write requests, the [write-guard](#project-switch-isolation) (`X-Project-Id` header or `:projectId` param vs `scope.projectId`) returns `409 PROJECT_MISMATCH`.

**Path/isolation guards** (each rejects path separators and `..`):

- **`serveAsset`** (`previewController.js`) allow-lists the folder segment to `{ assets, widgets }` — anything else is `400` (SA-01) — then `path.normalize`s the subpath, strips leading `..`, and re-checks `isWithinDirectory(filePath, baseDir)`.
- **Media-metadata save** takes the project from the resolved scope and looks the file up within it, so another project's file id is a 404 (TI-03).
- **Export serve** binds to `req.scope.folderName` via `exportDirBelongsToScope()` (`exportController.js`): it rejects `/`, `\`, and `..`, then anchors the directory to `<folderName>` or `<folderName>-v<digits>` (an anchored allowlist, not a prefix match) (TI-02/SA-13). See [Site Exporting](core-export.md).
- **Slugs and ids from a request** become storage keys or folders before they are used (`middleware/slugValidators.js`); Express decodes `%2F` in params, so `..%2Ftheme` would otherwise reach the project's `theme.json`. Collection slugs and types must match `^[a-z0-9-]+$`; page and menu slugs (route params, the page save's body `slug`, bulk-delete lists) and theme ids on every `/api/themes/:id` route must be a single name (`isSafePathSegment`, `utils/pathSecurity.js`: no separator, NUL, `.` or `..`), because a theme's own page files and uploaded theme folders keep names outside the strict form.
- **Theme and preset names on project creation** must each be a single name; `scaffoldProjectContent` and `resolvePresetPaths` re-check them for callers that skip the route.
- **Files the render engine opens** go through `resolveInside` (`packages/render-engine/src/safePath.js`): widget templates and schemas (a widget `type` comes straight from page JSON), `layout.liquid`, `assets/icons.json` and each menu file. It checks the lexical path, then the symlink-resolved path, against the roots the caller passed in `deps`; a refusal renders the usual "template not found" placeholder rather than throwing. Author-controlled values on the engine's error paths (widget type/id, error messages) go through `escapeHtml` from `@widgetizer/core`.
- **The export view routes** (`routes/export.js`) resolve an extensionless request to `<path>.html` then `<path>/index.html` for Clean URLs, and only inside the export directory (`isWithinDirectory`). The scope check runs before the export viewer is told anything: only an export that passes `exportDirBelongsToScope` reaches `exportViewer.show(...)` and the page that moves on to the viewer.
- **The export viewer's origin** (`services/exportSite.js`, see [Site Exporting](core-export.md#export-viewer)) serves only the export last shown, inside its site path, through the same `resolveExportFile` containment; decoded `..`, `.`, backslashes and NUL get a plain 404, and the nearest-`404.html` walk never leaves the export. `GET`/`HEAD` only, `Cache-Control: no-store` on every response (one origin serves different exports over time), no CORS headers. The start page (`/__widgetizer/view-start`) accepts `to` only when it parses as same-origin with no control characters (`//host`, `/\host` and absolute URLs fall back to the site path, itself assigned as a path so a `//host`-shaped Site URL path stays on the viewer), and emits the parsed path only, HTML-escaped in the meta refresh and JSON-encoded (with `<`, `>`, `&`, U+2028/2029 escaped) in the script. It sends `Clear-Site-Data: "storage"`, which clears localStorage, sessionStorage and IndexedDB only in a secure context (loopback or HTTPS; nothing over plain HTTP on a LAN address) and never cookies, since that directive would clear them for the whole registrable domain. On loopback the viewer origin passes the API's CORS check (`isLocalOrigin`), so scripts in a viewed export can call the editor API, as the live preview's can.
- **Paths read from theme and project files** are kept inside their folder: a theme template's stored `slug` that is not a single name gives way to the template's file name (creation and theme update), a theme-update recovery plan only removes paths inside the project, export copies media only from the project's `uploads/images` or `uploads/files`, and the collection reader skips an item whose stored slug is not a plain slug, so no item page is written outside its collection folder. These checks compare resolved paths; they do not follow symlinks, which project import does not create.

**DoS limit keys** (enforced via the `LimitsAdapter` over `scope`; OSS `LocalLimitsAdapter` returns the App Settings upload cap for `MAX_UPLOAD_SIZE_BYTES` and `Infinity` for the count/quota keys, while hosted `CloudLimitsAdapter` returns finite tenant ceilings — see [Packages & Adapter Architecture](core-packages.md)):

- `MAX_WIDGETS_PER_PAGE` — `savePageContent` returns `422` over-cap. A widget order that names an id more than once is stored and rendered once per id (`uniqueWidgetOrder`, `@widgetizer/core/widgetOrder`), so repeats can't multiply render work past the cap: every render loop goes through it, and so do page and shared-area saves, page/area copies and the editor's load, so stored repeats clean themselves up. A widget's `blocksOrder` follows the same rule (`uniqueBlockOrder`, applied in `renderWidget` for every render); the server does not enforce a schema's `maxBlocks` — only the editor's add-block control does.
- **Render limits** (fixed, not adapter keys; `packages/render-engine/src/renderEngine.js`). Rendering is synchronous, so one slow template holds up every other request. `renderWidget` refuses a widget with more than 500 blocks (`MAX_BLOCKS_PER_WIDGET` in `@widgetizer/core/blockLimits`, where the editor's add-block control also stops), and one widget, layout or item template is stopped after 3 seconds of work (`WorkLimit`, checked between template steps and between the filters of one step). Waiting for a snippet file or a collection's items barely counts (at most 10 ms for each wait), so another slow request doesn't make a widget fail; the `collection` filter checks the limit when its items arrive, so work after that in the same step counts. `MemoryLimit` refuses a step that would fill the memory at once, such as a range up to a very large number: single filter or range steps over 200,000 characters or list entries may come to 2 million in one render, and smaller ones don't count, so long lists of ordinary texts are fine. A template or snippet file longer than 200,000 characters isn't parsed (`parseLimit`), since parsing comes before the time limit. A stopped widget shows an error in the preview, and an export is refused with the reason. For scale: the slowest widget in real sites takes about 25 ms, or 250 ms on a very busy computer, and the most blocks in one is 26.
- `MAX_MENU_ITEMS` + `MAX_MENU_DEPTH` (`= 32`, a hard structural cap exported from `@widgetizer/core/adapters`) — `menuController.validateMenuTree` walks the item tree **iteratively** (explicit stack, O(maxItems)) before any recursive sanitize/label/clone, bailing on either ceiling (`422`); the render engine's `resolveMenuItemLinks` is independently depth-capped at `MAX_MENU_DEPTH`.
- `MAX_UPLOAD_SIZE_BYTES` — `mediaController.uploadWithLimit` (`middleware/parseMediaUpload.js`) stops writing a part once it passes the limit and refuses that file alone; a request whose file bytes pass 10 × the limit is aborted with `413`. See [Media Library](core-media.md#upload-limits).

**Tenant SVG icon sanitization.** `IconInput.jsx`'s `sanitizeIconBody()` (`packages/editor-ui/src/components/settings/inputs/IconInput.jsx`) runs the DOMPurify SVG profile, applied at both `dangerouslySetInnerHTML` sinks. Icon bodies come verbatim from the project's tenant-authored `assets/icons.json` (notably via ZIP import, which copies it unvalidated), so injecting them in the editor origin would be stored XSS. It wraps the body in `<svg>` first so the SVG profile does not blank the bare inner fragment.

**PostMessage origin scoping.** The preview bridge uses `getPreviewTargetOrigin()` (the resolved peer origin) instead of `"*"` (`packages/editor-ui/src/lib/previewBase.js`, consumed by `PreviewPanel.jsx`), so editor↔preview messages cannot leak across origins when isolation is enabled. Inbound, `readPreviewMessage()` (`packages/editor-ui/src/lib/previewMessages.js`) accepts a message only from the preview's origin (and, where the listener owns the iframe, from that iframe's window) and only when its payload matches its type's shape; an origin of `"*"` (an unparsable render base) accepts nothing.

**LiquidJS floor.** `liquidjs` is pinned to `^10.26.0` in `@widgetizer/core` + `@widgetizer/render-engine`, which fixes the GHSA RCE/SSTI and the `strip_html` ReDoS.

### 12. Link & URL Safety

Author-entered URLs and image paths are constrained so widget / menu / collection content can't smuggle a dangerous scheme or an out-of-project path into the rendered HTML. The helpers live in `@widgetizer/core` (shared with the render engine's filters) and `@widgetizer/builder-server` (server-side sanitization).

**`sanitizeHref` (core)** — `packages/core/src/utils/urlSafety.js` blocks the `javascript:`, `data:`, and `vbscript:` schemes. It first runs `normalize()`, which reproduces a browser's pre-scheme preprocessing — strips embedded tab/LF/CR and trims leading/trailing C0-control-or-space — so obfuscated schemes (an embedded tab inside `javascript`, a leading control char) cannot bypass the contiguous-scheme test. Returns the href unchanged when safe, `""` when dangerous.

**`safe_url` Liquid filter (core)** — `packages/core/src/filters/safeUrlFilter.js` applies `sanitizeHref` to an author-controlled URL a theme emits directly into an attribute (coercing non-strings to `""`). Use it for plain text/URL values; the `link` setting type and menu links are already sanitized server-side:

```liquid
<a href="{{ social.facebook_url | safe_url }}">…</a>
```

**`rte_text` / `rte_blank` Liquid filters (core)** — `packages/core/src/filters/rteFilter.js`. Richtext fields are never truly empty when "blank" (the editor leaves `<p></p>`, `<p><br></p>`, `<p>&nbsp;</p>`), so the usual `{% if x == blank %}` guard always sees content. `rte_text` collapses an RTE value to its plain text and `rte_blank` reports whether it is visually empty — for presence/visibility tests only. Always render the **raw original** (`| raw`); these filters never replace it.

**Image-path allowlist (builder-server)** — `packages/builder-server/src/services/sanitizationService.js` blanks any image path that isn't a safe in-project path, rejecting schemes, external / protocol-relative (`//…`) URLs, traversal (`..`), and characters that could break out of an unescaped `<img src>` (quotes, `<`, `>`, whitespace):

- `sanitizeImagePath` — strict: requires `/uploads/images/…`. Used for every **gallery** entry and for collection required-field validation.
- `sanitizeImageSettingValue` — broader: allows any safe in-project absolute path, so a non-upload theme asset like `/default-logo.png` survives. Used for plain `image` settings.

Both share one `isSafeImagePath` allowlist so "safe path" means exactly one thing. The strict variant matters because the `{% image %}` tag falls back to a raw `<img src="…">` with the value's basename unescaped, so a value like `/uploads/images/x" onerror="alert(1).jpg` must never survive.

**Stable link references** — `link` settings and menu items may target a page (`pageUuid`) or a collection item (`collectionItemUuid` + `collectionType`) instead of a literal href, so renames follow the reference. The render engine's `resolveLinkValue` (`packages/render-engine/src/renderEngine.js`) resolves these to a depth-correct href at render time and drops dead refs; `linkEnrichment.js` (`packages/builder-server/src/utils`) maintains them on project create/duplicate/delete and preset seeding (regenerating uuids and clearing references to deleted pages/items). Because resolution emits an internal slug-derived href (never raw author input), these references cannot inject a scheme.

**Default button type** — the shared `Button` component (`packages/editor-ui/src/components/ui/Button.jsx`) defaults to `type="button"`, so a button inside a `<form>` never submits it by accident; callers opt into `type="submit"` explicitly.

These complement §1–§2: autoescape on every `{{ }}`, DOMPurify on richtext before `| raw`, and these URL / image guards on the few author-controlled values that reach an attribute.

### 13. Preview Isolation

Optional security boundary that runs the preview iframe on a separate origin from the builder.

**Token-based rendering:** Builder POSTs page data to the preview-token route, which renders HTML server-side and stores it in an in-memory token store (`packages/builder-server/src/services/previewTokenStore.js`). The iframe loads `/render/:token` (on the preview origin when isolation is enabled). Tokens expire after 5 minutes (`TOKEN_TTL_MS`), capped at 1000 concurrent (`MAX_TOKENS`, oldest evicted), with a 1-minute periodic sweep.

**PostMessage origin verification:** All `postMessage` calls use explicit target origins (not `"*"`) when isolation is enabled (`getPreviewTargetOrigin()` in `previewBase.js`). The editor validates every inbound message's origin, sender and payload (§11). The preview runtime obeys only the origin passed as `?parentOrigin=`; an editor-mode runtime loaded without one obeys no control message, and a message without object data is ignored.

**Editor frame sandbox:** the editor's preview iframe is sandboxed without `allow-top-navigation*` and without pop-ups (`PreviewPanel.jsx`), so a site script cannot navigate the editor's tab, directly or through an opened window. Like any sandbox it binds only once the preview is cross-origin.

**Inline overlay rendering:** Selection/hover overlays are rendered inside the iframe by `previewRuntime.js` (`packages/core/src/runtime/previewRuntime.js`, served raw to the iframe via `express.static(/runtime)`), eliminating cross-origin `contentDocument` access. The editor reads nothing from the frame directly: the runtime reports what the editor needs (selection, scroll position) by `postMessage`.

### Project-Switch Isolation

Prevents data from one project being shown, saved, previewed, or exported against another project when the user switches projects. This is the OSS-shell expression of the write-guard referenced in §11.

**Server-side (middleware):**

- `resolveActiveProject` middleware covers all project-scoped routes (pages, menus, media, export, preview globally; theme project endpoints per-route)
- For write requests (POST/PUT/PATCH/DELETE), validates both the `X-Project-Id` header and `req.params.projectId` against the resolved scope — either mismatch returns `409 PROJECT_MISMATCH`
- Controllers use `req.scope` / `req.activeProject` from middleware instead of resolving the project themselves

**Client-side (header injection):**

- `apiFetch` auto-injects `X-Project-Id` from the Zustand project store on every request
- `saveStore` does a proactive check comparing `loadedProjectId` against the active project before initiating any save
- `RequireActiveProject` is the route boundary for site-workspace routes: it redirects without an active project and remounts the workspace subtree with a project-keyed outlet when the active project changes. The OSS shell resets project-scoped singleton stores from `app/src/App.jsx` via `projectSwitchCoordinator`.

**Client-side (stale-response guards):**

- `pageStore` uses an `activeLoadId` counter to discard late async responses from superseded loads
- `themeStore` owns theme-settings load protection via `activeLoadId`; its `resetForProjectChange()` action is triggered centrally by `projectSwitchCoordinator`, and its `invalidate()` after a theme update is applied, while `Settings.jsx` still guards save completion against project switches
- `widgetStore` and `saveStore` are also reset centrally by `projectSwitchCoordinator` so singleton store state cannot leak across project switches
- `useExportState` and `ExportCreator` guard `loadExportHistory` and export completion against project changes mid-flight

---

## Configuration

### Environment Variables (`.env`)

| Variable | Description |
|----------|-------------|
| `NODE_ENV` | `development` or `production` |
| `PORT` | Server port (default 3001) |
| `VITE_API_URL` | Backend API base URL for the frontend |
| `SERVER_URL` | Server's own base URL, printed at startup (defaults to `http://127.0.0.1:<port>`); preview URLs don't use it |
| `AUTH_PASSWORD` | Turns the optional login on (see below); empty or unset means no login |
| `AUTH_USERNAME` | Optional username for the login |
| `AUTH_SECRET` | Optional base signing secret for login sessions |
| `AUTH_SESSION_TTL_HOURS` | Login lifetime in hours (default 168) |

Preview isolation variables are described in §13 above.

### Optional Login (`AUTH_PASSWORD`)

A single-user login for the self-hosted web/Docker server (`middleware/envAuth.js`, built by `createEnvAuth()` in `app/server-common.js` and passed to `createEditorApp({ auth })`). Off by default; the desktop app never enables it (`electron/server-bootstrap.js` passes `login: false`), and an embedding host brings its own authentication instead.

- **Where it sits**: the first middleware after CORS and Helmet, so the API, theme assets, previews and the editor itself all need a session. `GET /health` stays open for the container health check. API requests without a session get `401` JSON; page requests are redirected to `/login?next=…`, and `next` only accepts a path on the same origin.
- **Session**: a signed, stateless cookie (`widgetizer_session`, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS). The signing key mixes a base secret (`AUTH_SECRET`, else random bytes kept in `<DATA_ROOT>/auth-secret`) with the credentials, so changing the username or password ends every session and a cookie gives nothing to test password guesses against. Signing out removes the cookies from that browser only (the viewer's too; with a viewer on another host, signing out ends on the viewer's own sign-out page, `VIEWER_SIGN_OUT_PATH`, which clears its cookie).
- **Guess limit**: 10 failed sign-ins per client address and 100 across all addresses, per 15 minutes. The per-address limit holds only behind a proxy that sets `X-Forwarded-For` (`trust proxy` reads the last address in it; the nginx example in `DOCKER.md` sets it). Without one a client can make the address up and only the second limit holds, so the startup log warns when `AUTH_PASSWORD` is shorter than 12 characters.
- **Known browsers**: a successful sign-in also sets `widgetizer_device` (`Path=/login`, a year, renewed by each sign-in, signed with the same key, so a password change forgets every browser), which signing out keeps. A browser that sends it has a limit of its own (10 failures per 15 minutes) instead of the per-address and global ones, so strangers who use up the global limit cannot lock the owner out of the browsers they already use.
- **Repeated cookie names**: a script on the same host (an exported site on the viewer's port) can add a cookie with one of these names on another path, so each check accepts the name when any of its values verifies, whatever the order.
- **Signing out**: `POST /logout` acts only on a request with a valid session. The session cookie is `SameSite=Lax`, so a form another site submits arrives without it and signs nobody out.
- **Export viewer**: the viewer accepts the session cookie (same host, other port) or its own `widgetizer_viewer` cookie, which the editor does not accept and which ends with the editor session that opened it. The view route hands a viewer on another host a 60-second, single-use token (tracked in memory, so a restart ends it; it carries the session's end) on the start page, which answers with `Referrer-Policy: no-referrer` so the exported site's scripts never see it. With login on and no usable viewer, the view route answers `503` instead of serving the export from the editor's origin.
- **Editor**: `GET /api/auth/session` tells the OSS shell that login is on (it then shows **Sign out** in the Manage menu). A `401` from any API call shows a banner with a sign-in link that opens in a new tab, so unsaved work stays in the editor; the banner goes once the session check succeeds again (it runs when the tab regains focus).
- **Not covered**: the Vite dev editor on another port (it calls the API cross-origin, without the cookie). Use the built editor to work with login on.

### Health Check

`GET /health` returns `{ "status": "ok", "timestamp": "..." }` for monitoring and load balancer checks (`createApp.js`).

### Deployment

> The current project is designed for local-only use by default.

- **Production build**: `npm run build` creates an optimized frontend in `dist/`
- **Static serving**: `express.static` serves `dist/` in production; a catch-all route serves `index.html` for client-side routing (`mountEditorUiRoutes` in `createApp.js`)
- **Trust proxy**: `app.set("trust proxy", 1)` is enabled in production behind reverse proxies

---

**See also:**

- [Packages & Adapter Architecture](core-packages.md) — adapters, `Scope`, `LIMIT_KEYS`, the cross-tenant contract
- [Media Library](core-media.md) — SVG sanitization and upload limits in media uploads
- [Site Exporting](core-export.md) — export/import storage and serve binding
- [Custom Hooks](core-hooks.md) — client-side sanitization in `useMediaUpload`

---

## Pending

### CORS & CSP Hardening

- [ ] Environment-specific CORS allowlist configurable by an embedding host (the shipped policy is a fixed local-origin predicate)
- [ ] Implement Content Security Policy with nonce or hash-based validation for inline scripts
- [ ] Provide a whitelist of allowed external script sources

### Future Security Enhancements

- [ ] Digital signatures for verified project exports
- [ ] Content scanning for known malicious patterns in imported projects/themes
- [ ] Sandboxed import environment for untrusted sources
