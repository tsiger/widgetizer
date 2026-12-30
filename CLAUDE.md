# Widgetizer

Visual website builder with theme support. Runs as an Electron desktop app or as a web app (Express backend + React frontend).

> **Architecture note.** The codebase has been refactored from the old monolith (`src/` frontend + `server/` backend) into **npm-workspace packages behind adapter contracts**, so the backend can be embedded in a multi-tenant host (Widgetizer Hosted) without forking. The authoritative maps are `docs-llms/core-architecture.md` (orientation) and `docs-llms/core-packages.md` (adapters / DI / `Scope` / `LIMIT_KEYS`).

## Quick Reference

```bash
npm run dev:all                    # Start backend + frontend together
npm run server                     # Backend only (port 3001, nodemon server.js)
npm run dev                        # Frontend only (port 3000, Vite)
npm run build                      # Production frontend build
npm test                           # Backend tests — builder-server (Node test runner)
npm run test:frontend              # Frontend/package tests (Vitest)
npm run lint:all                   # Lint everything (eslint .)
npm run electron:dev               # Full Electron dev mode
npm run electron:build:mac         # Build Mac installer (signed)
npm run electron:build:win         # Build Windows installer (signed, run on Windows)
npm run theme:sync                 # Mirror themes/ → runtime copy (one-shot); -- --project <folder> also syncs a project + watches
npm run preset:sync                # Sync theme presets
npm run validate:theme -- themes/arch   # App-owned static theme checks (LiquidJS + Widgetizer rules)
```

## Architecture

- **Workspace packages** (`"workspaces": ["packages/*"]`): `@widgetizer/core` (shared FE/BE primitives + adapter contracts + error types + conformance suites), `@widgetizer/render-engine` (scope-free LiquidJS rendering over a `deps` bag — no project resolution/SQLite; reads templates/schemas from paths supplied in `deps`), `@widgetizer/builder-server` (Express 5 backend — routes/controllers/services/SQLite, **adapter-agnostic**), `@widgetizer/editor-ui` (mountable React editor), `@widgetizer/adapters-local` (OSS local-FS + SQLite adapter implementations).
- **Shells**: `app/` (OSS frontend + server assembly — `app/server-common.js` builds the local adapters and calls `createEditorApp({ adapters })`; `app/src/` is the FE entry/composition), `server.js` (repo-root web entry → `startOssServer`), `electron/` (desktop wrapper → `electron/main.js`).
- **Adapter contract**: the backend receives adapters by injection and is scope-first — every storage/asset/limits call takes a `scope` (`{ actor, projectId, folderName }`). `adapters-local` is consumed **only** by the OSS shells, never by `builder-server`; hosted swaps in cloud adapters. The `local/require-scope-arg` ESLint rule (in `eslint-rules/`) enforces the scope-first call shape.
- **Hybrid storage** — SQLite (`data/widgetizer.db`) for metadata (projects, media metadata/usage, app settings, export history); filesystem content is split between the `StorageAdapter` (page/menu/global JSON, theme files) and `AssetStorageAdapter` (uploaded binaries).
- **Frontend**: React 19, Zustand (state), Tailwind CSS 4, Vite 7.
- **Backend**: Express 5 (ES modules), LiquidJS templates, Sharp for images.
- **Node**: Requires >=24.22.1.

### Directory Layout

```
packages/               # npm-workspace packages (the app's code)
  core/                 # @widgetizer/core — shared primitives, adapter contracts, errors, conformance suites
  render-engine/        # @widgetizer/render-engine — scope-free LiquidJS render over a deps bag
  builder-server/       # @widgetizer/builder-server — Express backend (controllers/services/routes/db/tests)
    src/tests/          # Node test runner test files (*.test.js)
  editor-ui/            # @widgetizer/editor-ui — mountable React editor (components/pages/stores/hooks/queries)
  adapters-local/       # @widgetizer/adapters-local — OSS local-FS + SQLite adapters
app/                    # OSS shell: server-common.js (adapter assembly) + app/src/ (FE entry & route composition)
server.js               # Repo-root web-mode entry → startOssServer
src/                    # Residual pre-refactor assets still consumed at runtime (e.g. src/utils/previewRuntime.js)
electron/               # Electron main process + preload
themes/                 # Theme definitions (templates, widgets, assets, collection-types, presets, preset media)
scripts/                # theme/preset sync, preset-media packing, locale validation, electron build
eslint-rules/           # local ESLint rules (e.g. require-scope-arg)
data/                   # Runtime data (gitignored)
  widgetizer.db         # SQLite database (metadata)
  projects/<folder>/    # Per-project content
    pages/*.json        # Page content (default language)
    pages/global/       # header.json, footer.json (global widgets)
    pages/<lang>/       # Another language's pages + its own global/ (languages are folders, never a stored field)
    menus/              # Menus; menus/<lang>/ for another language
    collections/<type>/ # Collection item data (one JSON per item); <type>/<lang>/ for another language
    uploads/            # Media binaries (images/, files/)
```

For the detailed file-by-file map (and the admin-shell vs site-workspace routing split), see `docs-llms/core-architecture.md`.

## Key Concepts

### Content Model

- **SQLite metadata**: projects, media metadata/usage, app settings, export history (`data/widgetizer.db`).
- **Filesystem content**: pages (`data/projects/<folder>/pages/<slug>.json`), global widgets (`pages/global/header.json`, `footer.json`), menus, collection items (`collections/<type>/<slug>.json`), and theme files through the storage adapter; uploaded binaries through the asset storage adapter. Content in a non-default language lives in a folder named by its code (`pages/el/`, `pages/el/global/`, `menus/el/`, `collections/<type>/el/`); every key is built by `packages/core/src/utils/contentAddress.js`, and a request picks the language with `?language=` or `body.language`.
- Repository layer in `packages/builder-server/src/db/repositories/` (project, media, settings, export).

### Rendering Pipeline

- `@widgetizer/render-engine` is a scope-free LiquidJS renderer: it imports no backend services and receives capability (collection loaders, schemas, link prefixing, filesystem paths for templates/schemas) through a `deps` bag supplied by the shell (`renderingService.buildRenderDeps` in OSS, `buildCloudRenderDeps` in hosted).
- LiquidJS runs with `outputEscape: "escape"` (autoescape enabled globally). `| raw` is required for richtext output, SVG icons, embed code, and layout variables (`{{ header | raw }}`, `{{ main_content | raw }}`, `{{ footer | raw }}`).
- Widget/field types: `text`/`textarea` (auto-escaped), `richtext` (DOMPurify + `| raw`), `code` (not sanitized; ordinary `{{ }}` output still autoescapes, so emit only through explicit raw/custom CSS/script sinks when intended). Item pages render at `slugPrefix/itemSlug/` depth via `outputPathPrefix` + `prefixInternalHref`.

### Sanitization & Safety

1. LiquidJS autoescape on all `{{ }}` output by default.
2. DOMPurify sanitizes richtext before `| raw` rendering.
3. URL/image hardening: `sanitizeHref` / `safe_url` filter + the `/uploads/images/…` image-path allowlist (see `docs-llms/core-security.md`).
4. Helmet security headers; the multi-tenant isolation contract (resolver authz, write-guard, `LIMIT_KEYS`) is the cross-tenant floor.

### Save Flow

- `saveStore` (editor-ui) orchestrates parallel saves of page content, global widgets, and theme settings.
- Media metadata updates go through SQLite transactions (via `mediaRepository`); `mediaUsageService` updates usage tracking.

## Testing

Backend tests use Node's built-in test runner with a custom reporter (`packages/builder-server/src/tests/reporter.js`); test files live at `packages/builder-server/src/tests/*.test.js`. Frontend/package tests use Vitest.

```bash
npm test                # Backend (builder-server) tests
npm run test:verbose    # Backend tests, full output
npm run test:frontend   # Vitest (editor-ui / core / render-engine)
```

## Linting

ESLint 10 flat config covering the packages, the shells, and electron, plus the local `require-scope-arg` rule.

```bash
npm run lint            # eslint src packages app server.js
npm run lint:electron   # electron/ only
npm run lint:all        # Everything (eslint .)
```

## Environment

Copy `.env.example` to `.env`. Key variables:

- `PORT` — Backend port (default 3001)
- `VITE_API_URL` — Frontend API base URL
- `SERVER_URL` — Server's self-referencing URL
- `NODE_ENV` — development/production
- `AUTH_PASSWORD` — Turns on the optional single-user login for the web/Docker server (with `AUTH_USERNAME`, `AUTH_SECRET`, `AUTH_SESSION_TTL_HOURS`; see `docs-llms/core-security.md`)

## Electron Desktop App

### Development

```bash
npm run electron:dev   # Starts Vite + Express + Electron together
```

Note: the `preelectron:dev` npm lifecycle hook runs automatically before `electron:dev` and validates locales. `better-sqlite3` ships Node-API binaries for every supported platform, so the same binary loads in Node and in Electron: nothing needs rebuilding when switching between the web app, tests and Electron.

### Server port (production)

The packaged app's bundled Express server asks the OS for an ephemeral port at bind time (`PORT=0`) and reports the actual port back to the Electron main process via a `{ type: "server-ready", port }` message on the `utilityProcess` IPC channel. The renderer URL is built from that reported port, so two packaged apps (or a packaged app alongside a dev server) never collide. Set the `PORT` env var to force a specific port when needed.

### Building Installers

Mac (run on Mac):
```bash
npm run electron:build:mac            # Signed + notarized (requires certs)
npm run electron:build:mac:unsigned   # Unsigned (local testing only)
```

Windows (run on Windows):
```bash
npm run electron:build:win            # Signed
npm run electron:build:win:unsigned   # Unsigned (local testing only)
```

Output goes to `dist-electron/`.

### Releasing a New Version

1. Bump `version` in `package.json`
2. Commit, tag, and push
3. Build Mac artifacts on Mac (`npm run electron:build:mac`)
4. Build Windows artifacts on Windows (`npm run electron:build:win`)
5. Create a GitHub release manually at `github.com/tsiger/widgetizer/releases`
6. Attach **all** of these files from `dist-electron/`:
   - Mac: `.dmg`, `.dmg.blockmap`, `.zip`, `.zip.blockmap`, `latest-mac.yml`
   - Windows: `.exe`, `.exe.blockmap`, `latest.yml`
7. The `latest-mac.yml` and `latest.yml` files are critical — electron-updater reads them to detect new versions. The `.blockmap` files enable delta updates. `latest-mac.yml` must carry `minimumSystemVersion` (the signed Mac build adds it; see `docs-llms/core-electron.md`), or Macs below the app's macOS minimum are offered an update they can't open.

### AI assistant relay (part of every Mac/Windows release)

The installer builds run `scripts/build-relay.mjs` first, so the relay (`resources/relay/widgetizer-mcp.mjs`), its Node runtime (`node` / `node.exe`) and the Claude extension (`widgetizer.mcpb`) are inside the app before it is signed.

1. If the relay changed, bump `RELAY_VERSION` in `packages/assistant/src/protocol.js` **and** `version` in `packages/mcp/package.json` (a test keeps them equal). The Connect screen offers "Update Connection" to anyone whose extension reports an older version.
2. If the bridge protocol changed incompatibly, move `BRIDGE_PROTOCOL` in the same file; a relay outside the range is refused with a message naming which side to update.
3. After the build, verify what shipped: `npx -y @anthropic-ai/mcpb@2.1.2 info build/mcpb/widgetizer.mcpb` shows the new version; on Mac `codesign --verify --deep --strict --verbose=2 dist-electron/mac*/Widgetizer.app` passes (covers `Contents/Resources/relay/node`); on Windows `Get-AuthenticodeSignature dist-electron\win-unpacked\resources\relay\node.exe` is Valid.
4. The `.mcpb` itself is not publisher-signed yet (Claude shows an unverified-publisher note on install). Once a signing certificate is chosen: `mcpb sign <file> --cert … --key …`, then `mcpb verify <file>`, before the app is signed.
5. Test the installed builds on macOS arm64, macOS x64 and Windows x64: Connect Claude, the Codex values, a real edit, and updating Widgetizer while an assistant is connected (the relay must reconnect on its own after the restart and never replay an interrupted change).

### Auto-Updates

- electron-updater checks GitHub releases 5 seconds after app start
- Compares the running app version against `latest-mac.yml` / `latest.yml`
- If a newer version exists, the in-app update banner appears
- Update flow: detect → user clicks Update → download with progress → user clicks Restart Now → install
- Config in `electron/builder.config.mjs` under `publish` (provider: github, owner: tsiger, repo: widgetizer)

## Issues, Branches and Pull Requests

Work on a GitHub issue follows one path, and the issue's row on the [OSS - Roadmap](https://github.com/users/tsiger/projects/7) board must show it. Commit, push and open a pull request only when asked; once asked, do every step below yourself.

1. **One issue, one branch, one pull request.** Start the branch from the release branch as it is on GitHub (`origin/1.0.0` today) and put the issue number in its name (`export-partial-folder-220`). Keep unrelated local commits out of it.
2. **Open the pull request against the release branch,** in its milestone, with `Closes #<issue>` in the body:

   ```bash
   gh pr create --base 1.0.0 --milestone "OSS - 1.0.0" --title "..." --body-file <file>
   ```

3. **Link the pull request to the issue.** `Closes #<issue>` links only a pull request that targets the default branch (`master`), so the board's **Linked pull requests** column stays empty. Point the pull request at `master`, wait until GitHub has made the link, then point it back; the link stays.

   ```bash
   gh pr edit <pr> --base master
   # Repeat until it lists the issue. GitHub makes the link a few seconds after the base changes.
   gh api graphql -f query='query { repository(owner:"tsiger", name:"widgetizer") { pullRequest(number: <pr>) { closingIssuesReferences(first: 5) { nodes { number } } } } }'
   gh pr edit <pr> --base 1.0.0
   ```

   Do not switch straight back: that works most times and then, without an error, leaves a pull request unlinked. Afterwards check both: the pull request is back on `1.0.0`, and the issue names it.

   ```bash
   gh pr view <pr> --json baseRefName --jq .baseRefName
   gh api graphql -f query='query { repository(owner:"tsiger", name:"widgetizer") { issue(number: <issue>) { closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number } } } } }'
   ```

4. **Set the issue's Status to "To Be Reviewed" on the board,** after the link is made: linking moves the issue to "In progress" on its own, which would undo a status set earlier.

   ```bash
   gh project item-list 7 --owner tsiger --limit 500 --format json --jq '.items[] | select(.content.number == <issue>) | .id'
   gh project item-edit --project-id PVT_kwHOAA1fn84BfXNr --id <item id> \
     --field-id PVTSSF_lAHOAA1fn84BfXNrzhZqoi8 --single-select-option-id 0aee8614
   ```

   If the ids have changed, `gh project view 7 --owner tsiger --format json` gives the project's and `gh project field-list 7 --owner tsiger --format json` the Status field's and its options'.

**Two rules for every pull request:**

- **Do not touch `CHANGELOG.md`.** It is written once, at release.
- **Write each pull request as if it were the only change on the release branch.** Put code where it belongs. Never move it, restructure it or pick a position in a file to avoid a conflict with another open pull request. When two open pull requests do conflict, say so in the description and resolve it when one of them merges.

## Important Patterns

- ES modules throughout (`"type": "module"` in package.json)
- The backend is adapter-agnostic and scope-first — never build absolute paths from user input; go through the storage adapter with `scope`
- Vite dev server on port 3000, Express API on port 3001
- `data/` directory is gitignored except for the `projects/` directory structure
- Theme widgets define their schema in `schema.json` and template in `widget.liquid`; collection types in `themes/<theme>/collection-types/<type>/`
- **Premium themes:** their design rules and process live in the private premium themes repository (`docs/` there), not in this repository.
- **Theme tooling must match the app.** The app-owned checker is `scripts/validate-theme.js`; the authoring skill is `skills/widgetizer-theme/`. When Liquid tags/filters, setting types, core widgets/snippets, fonts or collection rules change, update the corresponding skill reference and regenerate its catalog with `node scripts/build-theme-skill-contract.js`. `npm test` checks catalog freshness and the starter's import/export. See `skills/README.md`.
- **Comments must earn their place** — document non-obvious logic, caveats, gotchas, and important relationships; don't restate the code or comment for its own sake. Never cite ephemeral planning docs from code (no task-register IDs or plan-file citations in comments) — put the reason inline instead.
- **The task register — `docs-llms/TODO-agents.md` + `docs-llms/TODO-humans.md` — is ephemeral: write *to* it, never point *at* it.** The two files are one register in two views (technical / plain English); update IDs, status and scope in both together, and read the "Working rules" at the top of `TODO-agents.md` before editing. Actionable work (bugs, improvements, decisions) lives as GitHub issues, scheduled or not. GitHub issues, milestones included, are never mirrored in the register; it holds only internal notes that are not issue-worthy yet (unconfirmed checks, needs-triggered later work, embedding requirements), and a note that proves real becomes a GitHub issue and leaves it. A task may cite code, docs and commits freely, and the two files may link to each other; **nothing else may cite them** — no path reference, no task-ID citation, in code comments or docs — because entries get rewritten, closed and deleted and nothing catches the dangling pointer. **Reference scope: this repo only** — a task here must never cite `widgetizer-hosted/` or the umbrella repo, since the OSS builder ships standalone and must not document anything downstream of it; describe embedding requirements generically. Completed tasks are removed from both files and recorded in `docs-llms/history/completed-tasks.md` with the fix commit plus a commit where the full write-up is still readable. The retired single-file `docs-llms/TODO.md` is readable at `git show f10e20ce:docs-llms/TODO.md`.
