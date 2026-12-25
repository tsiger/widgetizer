# Arch Theme Preset File Format Reference

Structural reference for the JSON files that make up an Arch preset. This document covers file shapes, field requirements, and naming conventions — not design strategy. For design decisions, see [theme-preset-generator.md](theme-preset-generator.md). For the end-to-end authoring process, see [theme-preset-process.md](theme-preset-process.md).

---

## 1. Directory Structure

The preset system supports partial presets through fallback to the theme root.
A preset may technically override only settings, only templates, or only menus.

However, **Arch presets are authored as full presets by convention**.

For Arch preset generation, every non-default preset should include:

```
themes/arch/presets/{preset-id}/
  preset.json                  # Theme settings overrides
  screenshot.webp               # Preset preview image, 720x900
  templates/
    index.json                 # Homepage
    about.json                 # One file per page
    contact.json
    ...
    global/
      header.json              # Header configuration
      footer.json              # Footer configuration
  menus/
    main-menu.json             # Primary navigation
    footer-menu.json           # Footer navigation
  collections/                 # Optional — seeded collection items
    <type>/
      <item-slug>.json         # One file per collection item
  media/                       # Optional — per-preset starter media (generic layout;
    images/                    #   Arch instead uses theme-root preset-media/, below)
      <preset-id>-...-.webp    # Original + responsive derivatives
    manifest.json              # Media metadata for the seeded binaries
```

Arch keeps starter media OUT of the preset folders, in a theme-root pool keyed
by preset id (same inner layout — `images/` + `manifest.json`):

```
themes/arch/preset-media/
  <preset-id>/
    images/
    manifest.json
```

Why the full-preset convention exists:

- it keeps each preset self-contained
- it avoids hidden inheritance from root demo content
- it makes review and maintenance easier
- it better matches Arch's goal of each preset being a complete industry-specific site

### `collections/` and starter media

`collections/` is present only when a preset seeds collection content (e.g. a blog/news list, a services grid, a projects portfolio). Starter media is standard for every non-blank preset since 0.9.9 — presets ship their imagery as packed media, and template/collection image fields reference those files directly (see [theme-preset-generator.md](theme-preset-generator.md) §11):

- **`collections/<type>/<item-slug>.json`** — one JSON file per collection item, seeded into the new project's `collections/<type>/` directory at project creation. An item file named `index.json` is skipped with a warning (and pruned from `_order.json`) — `index` is a reserved item slug, the same rule the item API applies; preset refs to it resolve like refs to a deleted item. The `<type>` directory name must match a collection type defined in `themes/arch/collection-types/<type>/` (see [core-collections.md](core-collections.md)). Item shape is documented in §11.
- **`images/`** — the starter image binaries the preset references (originals plus their `-medium` / `-small` responsive derivatives and the media library's `-thumb`), copied into the project's `uploads/images/` on seed.
- **`manifest.json`** — the media metadata (`filename`, `path`, `width`, `height`, `alt`, `sizes`, …) that seeds the per-project media records so the seeded binaries are tracked, usage-counted, and exportable. See [core-media.md](core-media.md).

**Where starter media lives — two layouts, one lookup.** At project creation, `resolvePresetPaths` looks for media in this order (first hit wins):

1. `presets/<id>/media/` in the runtime theme — the per-preset layout, right default for uploaded/community themes (typically one preset).
2. `preset-media/<id>/` in the app's seed copy (`themes/`) — the theme-root pool bundled themes use. Kept out of update deltas, runtime theme copies, and per-project copies, so ~180 MB of Arch imagery ships exactly once. The preset-name match is the opt-in; there is no flag.
3. `preset-media/<id>/` in the runtime theme — a ZIP-installed theme using the theme-root layout (its installed copy is its distribution copy).

No media in any location → nothing is seeded; that's a valid preset (the `blank` preset has no media and no image references). **Filenames in `preset-media/` are append-only across theme versions** — add files freely, never rename or delete, because older preset templates reference them by name.

If a preset has no collections, omit `collections/`. During initial generation — before images are produced and packed — media may not exist yet; it is created by the production pass (`npm run preset:media`, see [theme-preset-process.md](theme-preset-process.md)), which writes to `themes/arch/preset-media/<id>/`.

### Screenshot exception

During generation, agents may reuse the root blank screenshot (`themes/arch/screenshot.webp`) as a temporary placeholder.

If no custom screenshot is being created yet:

- copy `themes/arch/screenshot.webp` into the preset as `screenshot.webp`
- do not block preset creation on final screenshot production
- do not omit `screenshot.webp`; use the blank placeholder until a real preview is created

The screenshot can be replaced later with a real preset preview.

The `preset-id` is a lowercase, hyphenated slug (e.g., `saffron`, `hue-and-co`).

---

## 2. preset.json

Flat map of setting overrides applied to `theme.json` defaults at project creation time.

```json
{
  "settings": {
    "standard_bg_primary": "#fafaf8",
    "standard_bg_secondary": "#f0ede6",
    "standard_text_heading": "#1a1c2b",
    "standard_text_content": "#3a3c4a",
    "standard_text_muted": "#7a7c88",
    "standard_border_color": "#dddbe0",
    "standard_accent": "#b8860b",
    "standard_accent_text": "#ffffff",
    "standard_rating_star": "#d4a017",
    "highlight_bg_primary": "#1a1c2b",
    "highlight_bg_secondary": "#111220",
    "highlight_text_heading": "#ffffff",
    "highlight_text_content": "#c8c6d0",
    "highlight_text_muted": "#8a889a",
    "highlight_border_color": "#3a3c4a",
    "highlight_accent": "#d4a843",
    "highlight_accent_text": "#1a1c2b",
    "highlight_rating_star": "#d4a017",
    "heading_font": {
      "stack": "\"Playfair Display\", serif",
      "weight": 700
    },
    "body_font": {
      "stack": "\"Source Sans 3\", sans-serif",
      "weight": 400
    },
    "corner_style": "slightly-rounded",
    "spacing_density": "default",
    "button_shape": "auto",
    "facebook_url": "#",
    "instagram_url": "#",
    "twitter_url": "#",
    "linkedin_url": "#",
    "youtube_url": "#",
    "tiktok_url": "#"
  }
}
```

### Required fields

All 18 color tokens must be present. Typography and style fields:

| Field | Type | Source of valid values |
|-------|------|-----------------------|
| `standard_bg_primary` through `highlight_rating_star` | Hex color string (e.g., `"#1a1c2b"`) | Any valid hex |
| `heading_font` | `{ "stack": "...", "weight": number }` | [arch-fonts-list.csv](arch-fonts-list.csv) — exact stack string and available weight |
| `body_font` | `{ "stack": "...", "weight": number }` | Same as above |
| `corner_style` | `"sharp"`, `"slightly-rounded"`, `"rounded"` | `theme.json` schema |
| `spacing_density` | `"compact"`, `"default"`, `"airy"` | `theme.json` schema |
| `button_shape` | `"auto"`, `"pill"`, `"sharp"` | `theme.json` schema |

Every Arch preset also sets the six sample social links above (`facebook_url`, `instagram_url`, `twitter_url`, `linkedin_url`, `youtube_url`, `tiktok_url`, each `"#"`), so a new project's footer `social_block` shows icons instead of the "add your social profiles" hint.

---

## 3. Page Template JSON

Each page is a single JSON file in `templates/`. The filename is the page slug with `.json` extension.

### Structure

```json
{
  "name": "Contact",
  "slug": "contact",
  "widgets": {
    "widget_id_1": {
      "type": "map",
      "settings": { ... },
      "blocks": {
        "block_id_1": {
          "type": "info",
          "settings": { ... }
        },
        "block_id_2": {
          "type": "info",
          "settings": { ... }
        }
      },
      "blocksOrder": ["block_id_1", "block_id_2"]
    },
    "widget_id_2": {
      "type": "accordion",
      "settings": { ... },
      "blocks": { ... },
      "blocksOrder": [...]
    }
  },
  "widgetsOrder": ["widget_id_1", "widget_id_2"],
  "id": "contact",
  "created": "2026-04-03T10:00:00.000Z",
  "updated": "2026-04-03T10:00:00.000Z"
}
```

### Field reference

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Display name (e.g., `"Our Menu"`, `"About Us"`) |
| `slug` | Yes | URL slug — must match the filename without `.json` (e.g., `"contact"`, `"about"`) |
| `id` | Yes | Same as `slug` |
| `created` | Yes | ISO 8601 timestamp |
| `updated` | Yes | ISO 8601 timestamp |
| `widgets` | Yes | Object keyed by widget instance IDs (see §3.1) |
| `widgetsOrder` | Yes | Array of widget instance IDs defining render order |

**Do not include `uuid`** in preset templates. UUIDs are generated automatically when a project is created from the preset. **Do not include `seo`** either — see §10.

### 3.1 Widget instance IDs

Widget instance IDs are the keys in the `widgets` object. They:

- Must start with a letter or digit and use only letters, digits, `_` and `-`, at most 128 characters
- Must not be `header` or `footer` (the site's header and footer) or a built-in JavaScript property name (`constructor`, `toString`, …)
- Must be unique within the page, and not used by any shared-area template of the theme or preset (an area renders on every page)
- Must appear in `widgetsOrder` to be rendered (a page with no `widgetsOrder` renders its widgets in the order written; give every page one)
- By convention use `snake_case` and describe the widget's role on the page

The theme checker refuses an id that breaks the first three rules.

Examples: `"hero_banner"`, `"menu_starters"`, `"team_section"`, `"contact_map"`, `"faq"`

### 3.2 Widget object shape

```json
{
  "type": "banner",
  "settings": {
    "height": "large",
    "color_scheme": "highlight-primary"
  },
  "blocks": {
    "hero-heading": {
      "type": "heading",
      "settings": {
        "text": "Welcome",
        "size": "6xl"
      }
    }
  },
  "blocksOrder": ["hero-heading"]
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `type` | Yes | Widget type — must match a widget directory name in `themes/arch/widgets/` |
| `settings` | Yes | Object of setting values. Only include settings you want to set — omitted settings use the schema default. Keys must exist in the widget's `schema.json`. |
| `blocks` | Conditional | Object keyed by block IDs. Required if the widget has block types. Omit entirely for blockless widgets (e.g., `image`, `scrolling-text`). |
| `blocksOrder` | Conditional | Array of block IDs defining render order. Required when `blocks` is present. |

### 3.3 Block IDs

Block IDs are the keys in the `blocks` object. They:

- Follow the same character, length and built-in-name rules as widget IDs (`header`/`footer` are allowed)
- Must be unique within the widget
- Must appear in `blocksOrder` to be rendered
- By convention use `kebab-case` and describe the block's content

Examples: `"hero-heading"`, `"hero-text"`, `"starter-1"`, `"quote-2"`, `"info-hours"`

Footer blocks conventionally use `snake_case` IDs that mirror the block type pattern (for example `logo_text_1`, `menu_block_1`). See §5.

### 3.4 Block object shape

```json
{
  "type": "heading",
  "settings": {
    "text": "Our Story",
    "size": "3xl"
  }
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `type` | Yes | Block type — must match a block type in the parent widget's `schema.json` |
| `settings` | Yes | Object of setting values. Keys must exist in the block's settings definition in the widget schema. |

### 3.5 Widgets without blocks

Some widgets have no block types (e.g., `image`, `scrolling-text`). For these, omit `blocks` and `blocksOrder` entirely:

```json
{
  "type": "image",
  "settings": {
    "fullwidth": true
  }
}
```

### 3.6 Settings: only include what you set

Widget and block settings that are omitted fall back to the default defined in `schema.json`. Omit settings that match the default unless they are structural settings whose explicit presence improves readability.

In practice, keep key structural settings such as `color_scheme`, `layout`, and alignment-related settings explicit when they define how the preset is composed, even if they match the default.

### 3.7 Setting value types

Every value in a `settings` object is keyed by a setting defined in the widget/block `schema.json`, and each setting has a `type` that dictates the value shape. The authoritative reference is [theming-setting-types.md](theming-setting-types.md) (input behavior) and [core-form-widget.md](core-form-widget.md) (the form renderer). The types you will encounter in preset content:

| Setting type | Value shape in JSON |
|--------------|---------------------|
| `text` / `textarea` | Plain string (auto-escaped at render) |
| `richtext` | Tiptap HTML string — emit with `\| raw`; sanitized server-side at save/render boundaries |
| `code` | Raw string — not sanitized or transformed; ordinary `{{ }}` output still autoescapes, so emit only through explicit raw/custom sinks when intended |
| `select` / `radio` | One of the option `value` strings |
| `checkbox` | Boolean |
| `number` / `range` | Number |
| `color` | Hex color string |
| `image` | Upload-path string (`"/uploads/images/…"`) |
| `link` | Link object (see §7) |
| `menu` | Menu ID/UUID string (see §6) |
| `icon` | Icon name string (see [arch-icons-list.txt](arch-icons-list.txt)) |

Notes:

- **No `gallery` or `table` field in preset page/widget content.** Image collections in widgets are built from repeated `image`-typed blocks (e.g. the `gallery` widget), not a single gallery field. The `gallery` and `table` setting types do exist, but in Arch they are used in **collection-type** schemas (`themes/arch/collection-types/<type>/schema.json`), not in page widget settings — see [core-collections.md](core-collections.md).
- **Richtext "emptiness".** A richtext value is never truly blank when cleared — the editor leaves markup like `<p></p>` or `<p>&nbsp;</p>`. Theme templates that key visibility off richtext content use the `rte_text` / `rte_blank` Liquid filters rather than `== blank`. This affects template authoring, not the preset JSON shape; presets simply store the HTML string.

---

## 4. Header Template

Located at `templates/global/header.json`. The header is a global widget with settings but no blocks.

```json
{
  "type": "header",
  "settings": {
    "logoText": "Saffron",
    "contactDetailsLine1": "(555) 234-5678",
    "contactDetailsLine2": "247 Elm Street, Brooklyn",
    "contact_position": "logo",
    "ctaButtonLink": {
      "href": "reservations.html",
      "text": "Reserve a Table",
      "target": "_self"
    },
    "ctaButtonStyle": "primary",
    "full_width": true,
    "sticky": true,
    "transparent_on_hero": true,
    "color_scheme": "standard-primary"
  }
}
```

### Available settings

| Setting | Type | Notes |
|---------|------|-------|
| `logoImage` | Image path | Logo image — leave empty to use `logoText` |
| `logoMaxWidth` | Number (50–300) | Max width in px for logo image. Default: 150 |
| `logoText` | String | Text logo — shown when no `logoImage` is set. Default: `"Arch"` |
| `contactDetailsLine1` | String | First line of contact info (phone, email, etc.) |
| `contactDetailsLine2` | String | Second line (address, service area, etc.) |
| `contact_position` | `"logo"` or `"menu"` | Where contact details display. Default: `"logo"` |
| `headerNavigation` | Menu ID string | Which menu to use. Default: `"main-menu"` |
| `center_nav` | Boolean | Center the navigation. Default: `false` |
| `ctaButtonLink` | Link object (see §7) | CTA button in header |
| `ctaButtonStyle` | `"primary"` or `"secondary"` | CTA button style. Default: `"secondary"` |
| `full_width` | Boolean | Full-width header. Default: `true` |
| `sticky` | Boolean | Sticky on scroll. Default: `false` |
| `transparent_on_hero` | Boolean | Transparent overlay on hero widgets. Default: `false` |
| `transparent_logo` | Image path | Alternate logo for transparent state |
| `color_scheme` | Color scheme string | Header background scheme. Default: `"standard-primary"` |

---

## 5. Footer Template

Located at `templates/global/footer.json`. The footer is a global widget with settings and blocks (max 4 blocks).

```json
{
  "type": "footer",
  "settings": {
    "copyright": "© 2026 Saffron Restaurant. All rights reserved.",
    "color_scheme": "highlight-primary"
  },
  "blocks": {
    "logo_text_1": {
      "type": "logo_text",
      "settings": {
        "text": "<p>A short description of the business.</p>"
      }
    },
    "text_block_1": {
      "type": "text_block",
      "settings": {
        "title": "Opening Hours",
        "text": "<p>Mon–Fri: 9 AM – 5 PM</p>"
      }
    },
    "menu_block_1": {
      "type": "menu_block",
      "settings": {
        "title": "Quick Links"
      }
    },
    "social_block_1": {
      "type": "social_block",
      "settings": {
        "title": "Follow Us"
      }
    }
  },
  "blocksOrder": ["logo_text_1", "text_block_1", "menu_block_1", "social_block_1"]
}
```

### Footer settings

| Setting | Type | Notes |
|---------|------|-------|
| `copyright` | String | Copyright text in the bottom bar |
| `layout` | `"first-featured"`, `"last-featured"`, `"equal"` | Column layout. Default: `"first-featured"` |
| `color_scheme` | Color scheme string | Footer background. Default: `"highlight-primary"` |

### Footer block types

| Block type | Settings | Notes |
|------------|----------|-------|
| `logo_text` | `logo_text` (text — overrides header logo text), `logo` (image), `logo_width` (range 50–300), `text` (richtext) | Brand column — logo/name + description. The `logo_text` setting defaults to the header's `logoText` if omitted. |
| `text_block` | `title` (text), `text` (richtext) | Freeform text column — hours, address, tagline, anything |
| `menu_block` | `title` (text), `menu` (menu ID, default: `"footer-menu"`) | Navigation links column |
| `social_block` | `title` (text) | Social media icons from global theme settings |

---

## 6. Menu JSON

Located in `menus/`. Each menu is a separate JSON file.

```json
{
  "id": "main-menu",
  "name": "Main Menu",
  "items": [
    { "label": "Home", "link": "index.html", "items": [] },
    { "label": "Menu", "link": "menu.html", "items": [] },
    { "label": "About", "link": "about.html", "items": [] },
    {
      "label": "More",
      "link": "",
      "items": [
        { "label": "Gallery", "link": "gallery.html", "items": [] },
        { "label": "FAQ", "link": "faq.html", "items": [] }
      ]
    }
  ]
}
```

### Field reference

| Field | Required | Description |
|-------|----------|-------------|
| `id` | Yes | Menu slug — must match the filename without `.json` (e.g., `"main-menu"`) |
| `name` | Yes | Display name (e.g., `"Main Menu"`, `"Footer Menu"`) |
| `items` | Yes | Array of menu item objects |

### Menu item object

| Field | Required | Description |
|-------|----------|-------------|
| `label` | Yes | Display text in the navigation |
| `link` | Yes | URL — use `"{slug}.html"` for internal pages (e.g., `"about.html"`, `"index.html"`) |
| `items` | Yes | Array of child menu items (empty array `[]` for leaf items). The core menu snippet renders up to three item levels. |

> The three-level limit is what the core menu snippet renders, distinct from the backend's hard caps (`MAX_MENU_DEPTH`, `MAX_MENU_ITEMS`). See [core-menus.md](core-menus.md).

**Do not include `pageUuid`** in preset menu templates. UUIDs and `pageUuid` references are generated and enriched automatically at project creation time based on matching page slugs.

**Do not include `uuid`, `created`, or `updated`** in preset menu files. These are added at project creation.

### Naming convention

- Primary navigation: `main-menu.json` (id: `"main-menu"`)
- Footer navigation: `footer-menu.json` (id: `"footer-menu"`)

The header defaults to `"main-menu"` and the footer's `menu_block` defaults to `"footer-menu"`. These can be overridden in the header/footer settings if needed.

---

## 7. Link Objects

Link objects appear in button blocks, menu items, and the header CTA. The format:

```json
{
  "href": "about.html",
  "text": "Learn More",
  "target": "_self"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `href` | Yes | URL — use `"{slug}.html"` for internal pages, full URL for external |
| `text` | Yes | Button/link display text |
| `target` | Yes | `"_self"` for same tab, `"_blank"` for new tab |

**Do not include `pageUuid`** in link objects in preset templates. For internal-page links written as `"{slug}.html"`, the enrichment step adds the matching page's `pageUuid` automatically at project creation, so the link survives later page renames.

### Suppressing optional links/buttons

Many block-level link settings (`button_link` on cards/steps, `link` on numbered-service-list rows, widget-level `view_all_link`) have a **non-empty schema default** such as `{ "text": "Learn More", "href": "#" }`. Omitting the setting does not remove the button — it falls back to that default and renders a dead `#` link. To ship a block without a button, set the empty-link object explicitly:

```json
"button_link": { "href": "", "text": "", "target": "_self" }
```

This is the established convention across existing presets (see e.g. greystone). Only wire a real link when a genuine destination page exists.

### Collection-item link targets

Links (and menu items) can also point at a **collection item** rather than a page. At runtime these carry two extra fields alongside `href`:

```json
{
  "collectionType": "news",
  "collectionItemUuid": "…",
  "href": "blog/first-impressions-sell.html",
  "text": "Read more",
  "target": "_self"
}
```

| Field | Description |
|-------|-------------|
| `collectionType` | The collection type slug the item belongs to (e.g. `"news"`, `"services"`) |
| `collectionItemUuid` | The item's stable UUID — resolved to the item's current slug at render time |

These behave exactly like `pageUuid` for stability: the system stores the stable UUID and re-derives the live `href` from the target's current slug. When a project is created from a preset, or a project is duplicated, `collectionItemUuid` values are **auto-remapped** to the freshly seeded/regenerated item UUIDs (the same mechanism that remaps `pageUuid`).

In **preset source** you normally do not hand-author `collectionItemUuid` — write the internal `href` and let seeding wire up the references, just as with page links. (Seeded item UUIDs are generated on seed, so any hand-written UUID would be stale.) This holds for link fields in pages, globals and collection items, for menu items, and for richtext links. The address may end with a `#part` (`furniture.html#living`, `projects/industrial-group.html#photos`): it is kept, and the rest of the address gets the reference.

### Button blocks with two links

Some button blocks support a second link (`link_2`, `style_2`):

```json
{
  "type": "button",
  "settings": {
    "link": {
      "href": "menu.html",
      "text": "View Menu",
      "target": "_self"
    },
    "style": "primary",
    "link_2": {
      "href": "reservations.html",
      "text": "Reserve a Table",
      "target": "_self"
    },
    "style_2": "secondary",
    "size": "large"
  }
}
```

---

## 8. Color Scheme Strings

Used in widget `color_scheme` settings, the header, and the footer:

| Value | Role |
|-------|------|
| `"standard-primary"` | Default page surface |
| `"standard-secondary"` | Soft alternate surface for visual banding |
| `"highlight-primary"` | High-emphasis dark/colored surface |
| `"highlight-secondary"` | Alternate emphasis surface |

---

## 9. Preset Registry (`presets.json`)

`themes/arch/presets/presets.json` is the registry of all selectable presets. It is a single object with a `default` key (the preset chosen when none is specified) and a `presets` array:

```json
{
  "default": "blank",
  "presets": [
    {
      "id": "blank",
      "name": "Blank",
      "description": "Empty slate"
    },
    {
      "id": "saffron",
      "name": "Saffron",
      "description": "Restaurant",
      "liveDemo": "https://demos.widgetizer.org/saffron/"
    }
  ]
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `id` | Yes | The `preset-id` — must match the preset directory name under `themes/arch/presets/` |
| `name` | Yes | Display name shown in the project-creation picker |
| `description` | Yes | Short industry label (e.g., `"Restaurant"`, `"Law firm"`) |
| `liveDemo` | No | Public demo URL for the preset (omit for `blank`) |

After creating a preset directory, add a matching entry to the `presets` array. The `default` value (`"blank"`) is the empty starter and should not normally change.

---

## 10. What Preset Templates Do Not Include

Preset templates are **simpler** than project files. The following fields are added/derived automatically and must **not** be present in preset templates:

| Field | Where | Added by |
|-------|-------|----------|
| `uuid` | Pages, menus, collection items | Generated at project creation / seed |
| `pageUuid` | Menu items, link objects | Enriched at project creation by matching internal-page slugs |
| `collectionItemUuid` / `collectionType` | Menu items, link objects | Wired/remapped from internal `href` at seed (see §7) |
| `created` / `updated` | Menus | Added at project creation |
| `seo` | Pages | **Per-page**, authored later in the page editor |

On `seo`: it is **not** bulk-injected at project creation. SEO is a per-page concern — a page only gains an `seo` object once it is saved with SEO fields filled in via the page editor (`pageController` sanitizes and persists whatever the editor submits). Presets therefore omit `seo` entirely; it represents authored state, not starting content.

Keep preset templates minimal — they represent the starting content, not the full runtime state.

---

## 11. Collection Item JSON

When a preset seeds collections (§1), each item is a JSON file at `collections/<type>/<item-slug>.json`. The filename (without `.json`) is the item slug.

```json
{
  "slug": "first-impressions-sell",
  "schemaVersion": 1,
  "settings": {
    "title": "Three Cheap Fixes That Help a House Sell",
    "date": "2026-02-27",
    "excerpt": "A focused weekend of small jobs.",
    "body": "<p>Buyers decide how they feel about a home within seconds…</p>",
    "featured_image": "/uploads/images/keystoned-news-first-impressions-sell.webp"
  }
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `slug` | Yes | Item slug — must match the filename without `.json` |
| `schemaVersion` | Yes | Collection-item schema version (currently `1`) |
| `settings` | Yes | Flat object of field values, keyed by settings defined in the collection type's `schema.json` (see [core-collections.md](core-collections.md)) |

Notes:

- `settings` is **flat** (v1 has no repeaters inside items). Each key must exist in `themes/arch/collection-types/<type>/schema.json`; value shapes follow the same setting types as §3.7.
- Image fields (e.g. `featured_image`) reference `/uploads/images/…` paths that must exist in `media/images/` and be described in `media/manifest.json` (§1).
- **Do not include `uuid`** in preset items — a stable UUID is assigned at seed. Internal links inside item settings follow the same slug-format-`href` rule as §7 and are enriched/remapped at seed.
