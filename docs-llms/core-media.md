# Media Library

Canonical reference for the Media Library: per-project file storage and image resizing, the SQLite metadata model, usage tracking (pages, global widgets, theme settings, collection items), audio/range streaming, the Media page + hooks, and the media controller/routes/usage service.

The library is a single **asset system** spanning two categories — `image` and `file` (PDFs, audio, video) — managed together and scoped per project. There is no separate "Files" page or parallel storage model; file assets are first-class media records that share usage tracking, deletion protection, and export participation with images. See [Export System](core-export.md) for how used file assets are copied into static exports.

## 1. Architecture & Data Storage

### Physical File Storage

Uploaded binaries are stored through the **`AssetStorageAdapter`** (local FS in OSS, cloud object storage in hosted), scoped per project. The OSS adapter maps adapter keys to on-disk paths:

- **Images**: `data/projects/{folderName}/uploads/images/`
- **Files** (PDFs, audio, video): `data/projects/{folderName}/uploads/files/`

The controller chooses the subdir inline from `getMediaCategory(file.mimetype)` (`packages/builder-server/src/utils/mimeTypes.js`): `"image"` MIME types go to `images/`, everything else (PDF, audio, video) to `files/`. The adapter key is `${subdir}/${filename}` (originals) or `images/${variantFilename}` (generated sizes) — the historical disk layout minus the `/uploads/` URL prefix. There is no `getMediaDir` path-builder; the backend never constructs absolute paths from user input — all binary I/O routes through the adapter over `req.scope`. See [Packages & Adapter Architecture](core-packages.md).

- **File naming** (`utils/uploadFileName.js`, `normalizeUploadName`): every non-letter, non-digit becomes a single hyphen, so words survive instead of being glued together (`filename_like_that.jpg` → `filename-like-that.jpg`, `logo (final)_v2.svg` → `logo-final-v2.svg`). The name and the extension are lower-cased, accents and other scripts are transliterated by `slugify` (`Café déjà vu.png` → `cafe-deja-vu.png`, `Привет.png` → `privet.png`), and a name left empty by a script `slugify` cannot transliterate (CJK) falls back to `image` / `file` by subdir. The base name (without the extension, which is kept on top) is limited to 60 characters, backing up to the last hyphen when it falls past 60% of the limit; otherwise a long word is cut mid-word. The resulting `[a-z0-9-]` + lower-case extension charset is a contract: `sanitizationService`'s image-path allowlist blanks anything outside it, so a non-ASCII stored name would render as a placeholder and never reach an export. Collisions are deduped **case-insensitively** against the adapter's existing keys (plus names assigned earlier in the same request) by appending a counter (`my-awesome-picture-1.jpg`) — older uploads kept their own case (`photo.JPG`), and on Windows and macOS that IS `photo.jpg`, so a case-sensitive check would hand out a name that overwrites the existing file. The uploaded name itself is stored as `originalName`, decoded from the multipart parser's latin1 bytes.
- **Automatic resizing**: For each uploaded raster image (not SVG), the system generates multiple sizes whose widths/quality come from App Settings or a theme override (§ Image Sizes). Variants are stored alongside the original with `-{size}` suffixes (`photo-thumb.jpg`). A name is chosen only when the original's name and every variant's name are free, so `photo.jpg` uploaded next to an existing `photo-small.jpg` is stored as `photo-1.jpg`: no variant ever overwrites an existing asset, and a failed upload's cleanup (which removes every key the upload wrote) never touches one.
- **Smart size generation**: Only sizes meaningfully smaller than the original are generated (`sizeConfig.width >= metadata.width` is skipped). If an 800px image has `large` configured at 1920px, no `large` variant is produced.
- **Original compression**: When the original is no larger than the largest enabled size (so the original is the effective top delivery asset), it is recompressed in place at the configured quality — dimensions preserved, only file size reduced. GIFs are excluded to preserve animation frames. When the original exceeds the largest enabled size, it is stored untouched (the `large` variant becomes the public delivery ceiling).

### Filename compatibility and future changes

The ASCII filename restriction is also a security boundary: the image-path allowlist protects image output that writes `src` without escaping. Supporting non-ASCII stored names requires reviewing and escaping every affected output, not merely relaxing the upload normalizer. Successful upload or thumbnail generation alone does not establish safe widget rendering or export.

Renaming a stored file after upload is not supported; any future rename must update every reference and generated variant. Automatically stripping camera or tool prefixes from uploaded names remains an undecided enhancement.

### Developer tool: converting a project's images to WebP

`scripts/optimize-project-media.mjs` is a maintenance script run from the repo, not a product feature; there is no in-app optimization UI (see [Image Optimization](future-image-optimization.md) for that plan). `node scripts/optimize-project-media.mjs --project <folder>` is a dry run that estimates savings; `--apply` converts the project's PNG and JPEG uploads to WebP and rewrites every reference (page, collection and global JSON, `theme.json`, and the `media_files` / `media_sizes` rows). SVG, GIF and existing WebP are left alone, favicons only with `--include-favicons`, and `--quality` / `--sample` tune the encode and the estimate. Replaced originals are parked in `uploads/images/.pre-webp/` unless `--delete-originals` is passed. Stop the backend before `--apply`: it holds the SQLite handle and caches media rows.

### Decompression-Bomb Guards

Image processing through `sharp` is bounded so a small malicious file cannot exhaust memory:

- `sharp(buffer, { limitInputPixels: 100_000_000 })` caps decoded pixels.
- After reading metadata, images with `width > 10_000` or `height > 10_000` are rejected with a descriptive `reason` (never processed).

### Upload Limits

- **Per-file limit** — the limits adapter's `LIMIT_KEYS.MAX_UPLOAD_SIZE_BYTES` (`getMaxUploadBytes` in `utils/uploadLimits.js`) is the only per-file limit. `Infinity` means no per-file check; with no limits adapter wired the `DEFAULT_MAX_UPLOAD_BYTES` (10 MB) applies. OSS's `LocalLimitsAdapter` derives it from `media.maxFileSizeMB` (App Settings, default 50). The editor reads it from `GET /limits` (`{ maxUploadBytes }`, `null` = no limit) through `useProjectLimits`: the Media page, the media picker drawer and the image/file setting inputs size their drop zone and their client-side check from it (the drop zone names it, e.g. "50MB max"); with no limit, or until it has loaded, the browser checks nothing and the server's refusal is the answer. Upload refusals (`rejectedFiles` entries carry `code`, `limitBytes`, `sizeBytes`, `reason`) are shown with the `reason`, or with the shell's `formatUploadRefusal` wording when one is given.
- **Streamed, refused per file** — `uploadWithLimit` (`middleware/parseMediaUpload.js`, on busboy) writes each file part to a temp file under the OS temp dir as it arrives. A part over the per-file limit stops being written and is drained; it reaches the controller marked `refused`, and only that file is reported. A request whose bytes (every file part and field value) pass 10 × the per-file limit is aborted as a whole (`413`, `UPLOAD_TOO_LARGE`). Whatever the per-file limit, a body is held to 10 file parts (`LIMIT_FILE_COUNT`), 10 form fields of at most 64 KB (`LIMIT_FIELD_COUNT`, `LIMIT_FIELD_VALUE`) and 20 parts (`LIMIT_PART_COUNT`); a file under a field name other than `files` (`LIMIT_UNEXPECTED_FILE`) and a malformed form (`MALFORMED_UPLOAD`) are `400`s. Every failure — those, a client that disconnects mid-upload, a temp file that can't be written — goes through one teardown that stops parsing, closes every open temp file and removes the temp directory; it is otherwise removed when the response closes.
- **SVGs** are sanitized as one in-memory string, so they are capped at 5 MB (`MAX_SVG_UPLOAD_BYTES`) whatever the per-file limit. One with too many shapes, or groups nested too deeply, to clean safely is refused as `SVG_TOO_COMPLEX`, with no `limitBytes` (see [Security](core-security.md) §5).
- **Total storage** — the limits adapter's optional `reserveStorage(scope, bytes)`. Each file's outputs (the stored original plus its generated sizes) are written to temp files first, and their total is reserved before anything is moved into the asset store; the media record is written, and then the reservation is committed with the bytes actually stored. Any failure removes every key whose upload was started (a failed upload can leave partial bytes) and the record, and releases the reservation unless the commit itself was attempted. An adapter without `reserveStorage` means unlimited storage — OSS's case.

A refused file comes back in `rejectedFiles` as `{ originalName, code, limitBytes, sizeBytes, reason }`, `code` being `FILE_TOO_LARGE`, `SVG_TOO_LARGE`, `SVG_TOO_COMPLEX` or `STORAGE_FULL` (for which `limitBytes` is the room left); the rest of the batch is stored.

File-type acceptance is enforced by the parser's `fileFilter` (`mediaUploadFileFilter`): the declared MIME must be in `ALLOWED_MIME_TYPES`, the extension in `ALLOWED_UPLOAD_EXTENSIONS`, **and the two must agree** (the MIME must be the extension's canonical content type; `audio/mp3` alias accepted for `.mp3`; `.mp4` only as `video/mp4`). A part that fails it fails the request. The declared MIME is client-controlled while the stored extension drives the served `Content-Type` and processing branches on MIME — so allowlisting each independently isn't enough (e.g. an SVG declared `image/jpeg` would skip SVG sanitization).

### Image Sizes (App Settings + Theme Overrides)

Resizing is configured through **App Settings** (`media.imageProcessing.quality`, `media.imageProcessing.sizes`) — see [App Settings](core-appSettings.md) for the full config UI and defaults. Default sizes: `thumb` 150px, `small` 480px, `medium` 1024px, `large` 1920px; a single quality value (1–100) applies to all sizes unless a size overrides it.

Themes can override the app-level sizes by defining `settings.imageSizes` in `theme.json`. The sizes come from the **project's own copy** of `theme.json`, never the installed theme: they belong with the CSS beside them, and the project may be here without its theme installed. When present, the theme sizes **replace** app settings for that project, except `thumb` which is **always generated** (the media UI needs it). Each size may carry its own `quality`, falling back to the global quality. Sizes are disabled with `enabled: false`, which needs no width. A theme update replaces the project's sizes with the new theme's (`mergeThemeSettings`).

`readThemeImageSizes` (`packages/core/src/utils/themeManifest.js`) decides which sizes are usable, for uploads, the App Settings note and `validate:theme` alike. A size name can hold only letters, numbers, dashes and underscores; it cannot differ only in capitals from an earlier size or from `thumb`, since on Mac and Windows their files would be the same one; `width` is a whole number from 1 to 10,000; `quality` a whole number from 1 to 100; a theme can define at most 20 sizes. A size with an unusable name or width is skipped and the rest are kept; an unusable quality alone falls back to the global one. When none are usable, the app-level sizes apply.

```json
{
  "settings": {
    "imageSizes": {
      "thumb": { "width": 150, "enabled": true },
      "small": { "width": 480, "enabled": true },
      "hero": { "width": 1600, "enabled": true, "quality": 90 },
      "large": { "enabled": false }
    }
  }
}
```

The Image Sizes controls in App Settings always stay editable; a note under their heading says whether the active project uses them or its theme's (see [App Settings](core-appSettings.md#theme-override-behavior)). Resolution lives in `getImageProcessingSettings(storage, scope)` in `packages/builder-server/src/controllers/mediaController.js`.

### Metadata Storage

Media metadata lives in SQLite (`data/widgetizer.db`); binaries live behind the asset adapter. Repository: `packages/builder-server/src/db/repositories/mediaRepository.js`.

- `media_files` — core records (id, project_id, filename, original_name, type, size, uploaded, path, alt, title, caption, width, height).
- `media_sizes` — generated image variants (size_name, path, width, height), keyed by `media_file_id`.
- `media_usage` — usage relationships: one `used_in` source string per (file, source), keyed by `media_file_id`.
- `media_file_translations` — per-language alt/title/caption overrides, one row per (`media_file_id`, `language`). A NULL field inherits the default language; `""` is a deliberate blank.

API responses assemble a `files` array from these rows:

```json
{
  "files": [
    {
      "id": "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      "filename": "my-awesome-picture.jpg",
      "originalName": "My Awesome Picture.jpg",
      "type": "image/jpeg",
      "size": 123456,
      "uploaded": "2023-10-29T10:00:00.000Z",
      "path": "/uploads/images/my-awesome-picture.jpg",
      "metadata": { "alt": "An awesome sunset", "title": "Sunset", "caption": "Summit at dawn" },
      "width": 1920,
      "height": 1080,
      "usedIn": ["page:7f1c…", "page:2b90…"],
      "sizes": {
        "thumb":  { "path": "/uploads/images/my-awesome-picture-thumb.jpg",  "width": 150,  "height": 113 },
        "small":  { "path": "/uploads/images/my-awesome-picture-small.jpg",  "width": 480,  "height": 360 },
        "medium": { "path": "/uploads/images/my-awesome-picture-medium.jpg", "width": 1024, "height": 768 }
      }
    },
    {
      "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f6a",
      "filename": "brochure.pdf",
      "originalName": "Company Brochure.pdf",
      "type": "application/pdf",
      "size": 245760,
      "uploaded": "2024-03-15T14:30:00.000Z",
      "path": "/uploads/files/brochure.pdf",
      "metadata": { "alt": "", "title": "", "caption": "" },
      "width": null,
      "height": null,
      "usedIn": ["page:2b90…"],
      "sizes": {}
    }
  ]
}
```

Non-image records (PDFs, audio, video) carry `width: null`, `height: null`, and `sizes: {}` — no resizing, no dimension extraction.

Every record also carries `translations: { <lang>: { alt, title, caption } }` from `media_file_translations`; `metadata` is the default language. Rendering resolves one language with `resolveMediaMetadata(file, language)` (`packages/core/src/utils/mediaMetadata.js`), where a `null` field falls back to `metadata`.

### Media Type Configuration

MIME/accept definitions are centralized:

- **Backend** (`packages/builder-server/src/utils/mimeTypes.js`):
  - `ALLOWED_MIME_TYPES` — upload allowlist: `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/svg+xml`, `application/pdf`, `audio/mpeg`, `audio/mp3`, `video/mp4`.
  - `ALLOWED_UPLOAD_EXTENSIONS` — the extension half of upload acceptance (`.jpg .jpeg .png .gif .webp .svg .pdf .mp3 .mp4`), mirroring `ALLOWED_MIME_TYPES`. Both must pass: the declared MIME alone is client-controlled, and serving derives the response `Content-Type` from the stored extension — a MIME-only check would let a crafted `x.html` upload in and back out as executable `text/html`.
  - `ZIP_MIME_TYPES` — ZIP archive validation (project import / theme upload).
  - `getMediaCategory(mimeType)` — `"image"` for image MIME types, `"file"` for everything else (PDF, audio, video); decides the upload subdir inline in the controller.
  - `getContentType(ext)` / `CONTENT_TYPES` — re-exported from `@widgetizer/core/mimeTypes` (single source of truth shared with the local asset adapter); resolves an extension to a MIME type for `Content-Type` headers.
- **Frontend** (`packages/editor-ui/src/utils/uploadValidation.js`): a family of accept objects drives the upload UIs —
  - `IMAGE_ACCEPT` (jpeg/jpg, png, gif, webp, svg), `FILE_ACCEPT` (pdf), `AUDIO_ACCEPT` (mp3), `VIDEO_ACCEPT` (mp4).
  - `NON_IMAGE_ACCEPT` = `{ ...FILE_ACCEPT, ...AUDIO_ACCEPT, ...VIDEO_ACCEPT }` — what the `file` category covers; shared by every `filterType="file"` surface (the media drawer uploader, `FileInput`).
  - `MEDIA_ACCEPT` = `{ ...IMAGE_ACCEPT, ...AUDIO_ACCEPT, ...VIDEO_ACCEPT, ...FILE_ACCEPT }` — the main Media Library uploader.
  - Client-side helpers: `validateFileSizes`, `mapDropzoneRejections`, ZIP validation.

### Audio Files & Range Requests

`.mp3` audio is an accepted upload type but **not** a separate storage category: `getMediaCategory` returns `"file"` for any non-image MIME, so audio binaries live under `uploads/files/` alongside PDFs, with `width/height: null` and `sizes: {}`. In the media UI the type filter offers `all` / `image` / `audio` / `video` / `file`; `audio` and `video` are views by MIME, and `file` stays everything non-image.

- Accepted MIME: `audio/mpeg` and `audio/mp3` are in `ALLOWED_MIME_TYPES`; the extension map resolves `.mp3 → audio/mpeg`. Front-end validation accepts `.mp3` via `AUDIO_ACCEPT`/`NON_IMAGE_ACCEPT`.
- The Arch theme's `audio-player` widget points each `track` block's `file` setting at an uploaded `.mp3` (with an `image` cover); audio playback is theme-rendered — there is no core audio widget.

### Video Files (MP4)

`.mp4` uploads follow the same path as audio: a `file` record under `uploads/files/`, original bytes kept, served as `video/mp4`, no processing, no poster generation and no transcoding. The upload cap is the shared `media.maxFileSizeMB`; there is no separate video limit. Old backups' `/uploads/videos/` paths are still accepted on import but nothing writes there.

- The `video` setting type stores an `/uploads/files/<name>.mp4` path or `""` (see [Setting Types](theming-setting-types.md#video)). `sanitizeVideoPath` blanks anything else — external URLs, other file types, resolved preview URLs — for widget, block, collection and theme values alike; collections count an invalid value on a required field as missing, and `scripts/validate-theme.js` applies the same rule to defaults.
- Usage tracking, deletion protection and export need nothing video-specific: the path is an ordinary `/uploads/files/` string.
- Playback is the visitor's browser decoding the file. H.264/AAC MP4 plays everywhere; other codecs inside an `.mp4` (HEVC, for one) may not, and a corrupt file uploads fine. The Arch `video-embed` widget shows a translated message when the `<video>` element reports an error.
- In the editor preview a click on a `<video>`/`<audio>` keeps its default action (the native controls) while still selecting the widget, and a widget's enqueued scripts are de-duplicated by resolved URL when it is re-rendered.

**Byte-range streaming (HTTP 206).** `serveProjectMedia` honours `Range` requests so an `<audio>`/`<video>` element can seek without downloading the whole file:

- Always sends `Accept-Ranges: bytes`.
- Parses a single `bytes=start-end` range (including the suffix form `bytes=-N` for the final N bytes); an unsatisfiable range returns `416` with `Content-Range: bytes */<size>`.
- A valid range streams the slice as `206 Partial Content` with `Content-Range: bytes start-end/<size>`; a missing/malformed range streams the full file (`200`).
- The slice is read through the adapter — `assetStorage.download(scope, key, { start, end })` — so the same handler serves local files (OSS) and ranged object-storage GETs (hosted).

## 2. Usage Tracking

The library tracks which content references each media file so in-use assets are protected from deletion and included in export. Each file's `usedIn` array holds source identifiers; a file with a non-empty `usedIn` cannot be deleted. Service: `packages/builder-server/src/services/mediaUsageService.js`.

### Sources Tracked

Usage is keyed by a **source string** per `media_usage` row, built by `usageSource` in the service. The identity in a source is stable, never a slug: a rename must not orphan a row or hand one page's media to another, and multilang puts the same slug in two language folders.

- **Pages** — source = `page:{uuid}`. Scans every widget/block setting plus the SEO social image (`seo.og_image`).
- **Global widgets** (header/footer) — source = `global:root:{type}` for the default language's globals, `global:{lang}:{type}` for another language's (`usageId.global` in `@widgetizer/core/contentAddress`; `root` names the position, so a single-language default switch keeps its rows). Scans settings + blocks. The full rescan walks every language folder of pages, globals and collection items.
- **Theme settings** — source = `global:theme-settings`. Scans `settings.global` items (live `value`, falling back to schema `default`), e.g. favicon and any image/gallery setting.
- **Site identity** — source = `global:site-identity`. The project's identity logo (`siteIdentity.logo`), which lives on the project row, not in a project file. It is updated when a project save changes the identity (`updateSiteIdentityMediaUsage`) and included in the full rescan, so exports ship the logo. The Media page labels it "Business Details (Global)".
- **Collection items** — source = `collection:{uuid}`. Scans item settings plus the item's `seo.og_image`. See [Collections](core-collections.md).

Rows written by an older build (bare slugs, `collection:{type}/{slug}`, `global:{type}`) are rebuilt from content the first time a project's media is listed (`ensureUsageSourceFormat`, once per project per process). Usage is derived data, so rebuilding beats a migration that would have to guess which uuid an old row meant. Both that check and `refreshMediaUsage` read content from the caller's working dir (`storage.getProjectBase(scope)`), never an OSS-global path — under a shell that namespaces content per actor, the global path is the wrong (empty) directory and a rescan there would wipe every row.

A page or item file written before uuids existed is **stamped with one during the rebuild**, so its identity is the same before and after its next save. The stamp goes through a temp file and a rename, so a failed write (a full disk) cannot truncate the content file.

If the stamp fails anyway (a read-only working dir), the scan records a **pending** id instead — `page:slug:{slug}` or `collection:slug:{type}/{slug}`, the collection type included so two collections holding the same slug stay apart. A pending id counts as not-yet-migrated: the project is left unmarked so the next rebuild retries it, and saving the content once it has a uuid clears the pending row (`updatePageMediaUsage` / `updateCollectionItemMediaUsage`, which takes the collection type for exactly this).

### Path Matching

- A regex (`/\/uploads\/(?:images|files)\/[A-Za-z0-9._-]+/g`) extracts upload paths embedded **anywhere** in a string — including a richtext `<img src="/uploads/images/foo-large.jpg">` inside saved HTML, and `href` values inside link settings.
- Extraction recurses into nested objects and arrays (`collectMediaPaths`), so media paths inside link/gallery/object fields are tracked.
- A record matches on its original `path` **or any of its size-variant paths** (`recordMediaPaths`) — a richtext `<img>` typically embeds a variant (`-large`), which only resolves to its record via the size paths. Both `/uploads/images/` and `/uploads/files/` prefixes are recognised (`UPLOAD_PREFIXES`); relative forms without a leading slash are normalised.

Over-matching only ever marks an asset "used" (the safe direction for deletion protection and export).

### Integration & Refresh

Targeted updates run automatically on the corresponding write/delete/rename:

- `syncPageMediaUsageOnWrite` / `syncPageMediaUsageOnDelete` — page save/rename/delete (called from `pageController`).
- `updateGlobalWidgetMediaUsage` — header/footer save.
- `updateThemeSettingsMediaUsage` — theme settings save (`themeController`).
- `syncCollectionItemMediaUsageOnWrite` / `removeCollectionItemFromMediaUsage` — collection item save/rename/delete (`collectionController`).

`refreshAllMediaUsage(projectId)` is the full rescan (also exposed via the manual "refresh usage" UI action and `refreshMediaUsageAfterStructuralChange` for imports/duplication/theme updates). It rebuilds `media_usage` from scratch by scanning all pages, global widgets, theme settings, and collection items, then writing the map in one transaction (`replaceMediaUsage`). The page scan is gated on `pages/` existing; globals/theme/collections still run for collections-only or freshly-imported projects.

`getMediaUsage(projectId, fileId)` returns `{ fileId, filename, usedIn, isInUse }` for a single file.

## 3. Backend Implementation

Express 5 + `busboy` (uploads streamed to temp files) + `sharp`. Controller: `packages/builder-server/src/controllers/mediaController.js`. The backend is adapter-agnostic and scope-first — every storage/limits call takes `req.scope` (`{ actor, projectId, folderName }`). See [Packages & Adapter Architecture](core-packages.md) and [Platform Security](core-security.md#11-cross-tenant-safety-multi-tenant-host-contract).

### API Routes (`packages/builder-server/src/routes/media.js`, `routes/mediaFiles.js`)

**Management** (`routes/media.js`, in the project-scoped router). The router applies `resolveActiveProject`, so these calls carry the `X-Project-Id` header and read `req.scope` — the project id stays out of the path. The editor reaches them through its API base (`editorFetch`): `/api/media/…` in the OSS shell, `/api/projects/:projectId/media/…` in a host that mounts the project-scoped router there.

| Method | Endpoint (under the media router) | Middleware | Controller | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/` | | `getProjectMedia` | List media metadata (from SQLite) for the active project. |
| `POST` | `/` | `uploadWithLimit` | `uploadProjectMedia` | Upload up to 10 files (field `files`), each streamed to a temp file and refused on its own when over a limit. |
| `POST` | `/bulk-delete` | `body.fileIds isArray` | `bulkDeleteProjectMedia` | Delete multiple files; skips in-use files. |
| `POST` | `/refresh-usage` | | `refreshMediaUsage` | Full usage rescan for the project. |
| `GET` | `/:fileId/usage` | | `getMediaFileUsage` | Usage info for one file. |
| `DELETE` | `/:fileId` | | `deleteProjectMedia` | Delete one file; blocked if in use. |
| `PUT` | `/:fileId/metadata` | `metadataValidators` | `updateMediaMetadata` | Update alt/title/caption (HTML stripped). The default language updates the `media_files` row; `?language=` for another language writes its `media_file_translations` override (an omitted field inherits). |

**Files** (`routes/mediaFiles.js`, its own `mediaFileRouter`). Browser-native loads (`<img src>`, audio/video, downloads, "open in a new tab") cannot carry the `X-Project-Id` header, so these keep the project id in the path and `serveProjectMedia` reads `req.params.projectId`. Each route runs `standardJsonParser` and `resolveActiveProject` itself. The OSS shell mounts the router at `/api/media` (before the project-scoped router), giving `/api/media/projects/:projectId/…` — the URLs the editor and preview renders build. A host that serves those URLs itself doesn't mount it. A `HEAD` request gets the headers (`Content-Type`, `Content-Length`, and for a range `206` with `Content-Range`) without the file being opened.

| Method | Endpoint (under `mediaFileRouter`) | Controller | Description |
| --- | --- | --- | --- |
| `GET` | `/projects/:projectId/media/:fileId` | `serveProjectMedia` | Serve a file by metadata ID. |
| `GET` | `/projects/:projectId/uploads/images/:filename` | `serveProjectMedia` | Serve an image by filename. |
| `GET` | `/projects/:projectId/uploads/files/:filename` | `serveProjectMedia` | Serve a file asset / audio by filename. |

**Identifier contract:** `:projectId` is always the project UUID; the backend resolves it to `folderName` for storage keys. If it cannot be resolved the request fails with a standardized code (`PROJECT_NOT_FOUND`, `PROJECT_DIR_MISSING`) — no fallback directories are created.

**Cross-tenant safety of metadata saves (TI-03).** `updateMediaMetadata` takes the project from `req.scope` — the one `resolveActiveProject` resolved, and in a multi-tenant host authorized — and looks the file up within it, so another project's file id is a 404. No project id comes from the path.

### Upload Flow (`uploadProjectMedia`)

1. `uploadWithLimit` streams each file part to a temp file (see [Upload Limits](#upload-limits)); `fileFilter` (`mediaUploadFileFilter`) rejects files whose declared MIME is outside `ALLOWED_MIME_TYPES`, whose extension is outside `ALLOWED_UPLOAD_EXTENSIONS`, or whose MIME doesn't match the extension's canonical content type.
2. A sequential pre-pass decodes each uploaded name and assigns a collision-free stored name per file via `normalizeUploadName`. It runs one request at a time per project (`serializeUploadNames`) and a name is free only when it is in neither the adapter's listing of the folder nor `uploadNamesInFlight`, the names (originals and their size copies) that uploads still being processed hold; a request gives its names back, inside the same serialized section, once every file is stored or refused. So two overlapping uploads of `photo.jpg` get `photo.jpg` and `photo-1.jpg`. A listing that fails, or takes longer than 60 seconds (the requests behind it are waiting), is not read as an empty folder: the request answers 500 before anything is stored. Both are in-process only: a host running several server processes over one asset store needs its own guard.
3. Per file, at most two at a time, each with its own temp work dir (removed afterwards):
   - Refuse a part the parser marked over the per-file limit, or whose size passes it, and an SVG over 5 MB → `rejectedFiles`.
   - Mint a UUID media id; build the `fileInfo` record (`path: /uploads/{subdir}/{filename}`).
   - **Raster images** (`image/*` except SVG): `sharp` reads the temp file (decompression-bomb guards apply), generates each enabled size smaller than the original (preserving format at the size's quality) into the work dir, then recompresses the original there when it is no larger than the largest enabled size (GIFs excluded).
   - **SVG**: re-sanitize server-side with `DOMPurify` (`USE_PROFILES: { svg: true }`) before storing — defense-in-depth atop the client-side sanitize.
   - **Non-image** (PDF, audio, video): skip all image processing; store as-is with `width/height: null`, `sizes: {}`.
   - Reserve the original's and the sizes' total through `limits.reserveStorage` when the adapter has it (refused → `STORAGE_FULL`), stream each into the store with `assetStorage.upload(scope, key, stream)`, insert the record (`mediaRepo.addMediaFile`), then commit the stored bytes; any failure deletes what was stored and the record and releases the reservation.
4. Respond `201` (or `400` when all files were rejected) with `processedFiles` / `rejectedFiles`.

### Metadata Update (`updateMediaMetadata`)

Strips HTML from `alt`/`title`/`caption` (`stripHtmlToText`, also applied as an express-validator sanitizer on the route). **Caption is image-only**: a caption sent for a non-image (e.g. a PDF via the direct API) is stored as `""`, not text (`file.type` must start with `image/`). For the default language it persists to the `alt`/`title`/`caption` columns, and `alt` is required. For another language (`?language=`) it writes that language's `media_file_translations` row instead: an omitted field is stored as `NULL` (inherit) and `""` is a deliberate blank.

### Deletion (`deleteProjectMedia` / `bulkDeleteProjectMedia`)

Stored usage rows are best-effort (a failed sync after a save is only logged), so deletion does not trust them alone. Everything below runs inside the project's content-write section (`withContentWriteLock` in `services/contentCoordination.js`), which page, global, menu, collection, theme-settings and site-identity writes also take, so no save can add a reference between the check and the delete.

1. Load the target record(s) from SQLite.
2. **Verify** — `verifyFileUnused` re-runs the Refresh Usage traversal (`refreshAllMediaUsageFromDir`) and unions the fresh result with the rows as recorded: a file is deletable only when both say unused. A scan that could not run, or skipped content it could not read, refuses the whole request with `409` / `MEDIA_USAGE_UNVERIFIED` (with `skipped`); nothing is deleted.
3. **Usage check** — if the file is used, single delete returns `400`; bulk delete skips the in-use file and reports it under `filesInUse` (still `200`).
4. `deleteMediaAssets` removes the original key plus every generated size key through the adapter, and records every path the file could be referenced by (`recordDeletedMediaPaths`).
5. Delete the `media_files` row(s); SQLite cascades to `media_sizes` and `media_usage`.

A save queued behind the delete that would newly introduce one of those recorded paths is refused with `409` / `MEDIA_REFERENCE_MISSING` (`assertIntroducedMediaExists`), unless the file has been re-uploaded under the same name; content that already carried the path keeps saving. The records last for the life of the process. A save whose usage sync fails still succeeds and returns a `MEDIA_USAGE_STALE` warning, which the editor shows as a warning, not a failed save.

## 4. Frontend Implementation

The Media page (`packages/editor-ui/src/pages/Media.jsx`) orchestrates specialized hooks and UI components; all user-facing text is localized via `react-i18next`.

### Hooks (`packages/editor-ui/src/hooks/`)

- `useMediaState` — files list, loading/view-mode (persisted to localStorage), search + type filter (`all`/`image`/`audio`/`video`/`file`), manual usage refresh; loads media on mount.
- `useMediaUpload` — XHR progress tracking, batched (chunks of 5) multi-file uploads, client-side SVG sanitization via `DOMPurify` (server re-sanitizes — see § Upload Flow), per-file error reporting and toasts.
- `useMediaSelection` — multi-select, select-all/none with filtering, usage-aware single/bulk deletion, confirmation-modal state.
- `useMediaMetadata` — metadata drawer state, saving alt/title/caption via the API.
- `useMediaUsageTitles` — the page and item names the "Used in" labels show. If the page list can't be loaded, the labels show raw references and the page shows a toast saying so.

See [Custom Hooks](core-hooks.md) for hook-by-hook detail.

### Components (`packages/editor-ui/src/components/media/`)

- `MediaToolbar` — view toggle, search, type-filter dropdown, bulk actions, usage refresh.
- `MediaGrid` / `MediaGridItem` — thumbnail cards with usage badges; non-images show a `FileText` icon + extension badge.
- `MediaList` / `MediaListItem` — table view with select-all and per-row detail.
- `MediaDrawer` — slide-out metadata editor (alt, title, caption). On a multilingual project a language dropdown switches which language's fields are edited; it reopens on the default language for a different file.
- `MediaSelectorDrawer` — media browser used inside setting inputs to pick existing files. Supports an "Upload" button (OS file dialog), search, and a `filterType` (`image` / `audio` / `video` / `file` / `all`) that adjusts upload accept types; images show thumbnails, files show an icon + extension badge. With `showTypeFilter`, it also renders a type dropdown next to search (All / Images / Audio / Videos / Files) so the user can switch type in-drawer — used by the richtext "Link to file" picker, which opens on `all`.

The thumbnail/preview path falls back to the original image when a `thumb` variant is unavailable. Copy-URL is available on media items (copies the relative storage path) so a file URL can be pasted into generic link fields.

### Setting Inputs (`packages/editor-ui/src/components/settings/inputs/`)

- `ImageInput` — image picker with **default** mode (wide preview, Upload + Browse below) and **compact** mode (`compact: true` — square preview with stacked actions and hover Edit/Remove; used for small assets like the Arch `favicon`). Opens `MediaSelectorDrawer` with `filterType="image"`.
- `FileInput` — filename-oriented picker for file assets (`type: "file"` in `SettingsRenderer`; also `type: "video"` with `filterType="video"`). In file mode upload accepts `NON_IMAGE_ACCEPT` and Browse opens `MediaSelectorDrawer` with `filterType="file"`; in video mode both are MP4-only and a non-MP4 selection is refused. Shows filename + extension badge + clear; no thumbnail. `value` is the file path string (e.g. `/uploads/files/brochure.pdf`). A stored file is always shown, by its library name when the library has it and by the path's filename otherwise: a path the library doesn't list (checked again with a fresh read first, since the cached list may predate an upload) gets "Not in the media library", and a library that can't be read gets "This file's details couldn't be loaded" with **Try again**. The empty upload box means no file is stored. See [Setting Types](theming-setting-types.md) for the `file` type.

`MediaSelectorDrawer` is also used by `PageForm` (featured image). The Arch theme's `resource-list` widget uses the `file` setting type for download lists.

## 5. Security

Upload validation (MIME allowlist, per-file and storage limits, decompression-bomb guards, SVG sanitization), the project-scoped metadata save (TI-03), and per-scope asset isolation are summarized above. For the platform-wide contract see [Platform Security](core-security.md).

---

**See also:**

- [App Settings](core-appSettings.md) — image-processing quality/sizes and the upload size limit.
- [Export System](core-export.md) — used image and file assets copied into static exports with path rewriting.
- [Setting Types](theming-setting-types.md) — the `image`, `file` and `video` setting types.
- [Collections](core-collections.md) — collection-item media usage tracking.
- [Custom Hooks](core-hooks.md) — Media hook deep-dives.
- [Packages & Adapter Architecture](core-packages.md) — `AssetStorageAdapter`, `LimitsAdapter`, `Scope`, `LIMIT_KEYS`.
