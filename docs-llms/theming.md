# Theming Guide

This document provides a comprehensive guide to creating and customizing themes in Widgetizer. A theme is a complete package that defines the visual appearance, layout structure, and functionality of a website.

This is the canonical theme-authoring entry point. It covers theme structure, the `theme.json` manifest, `layout.liquid`, the Liquid tag set, and the widgets/blocks/templates/menus/assets/locales/presets model. Deep references are split out: see [Setting Types Reference](theming-setting-types.md), the [Widget Authoring Guide](theming-widgets.md), [Theme Presets](theme-presets.md), and [Export](core-export.md).

For a task-oriented authoring workflow with explicit distinctions between enforced checks, runtime contracts, and design conventions, see the draft [Widgetizer Theme skill](../skills/widgetizer-theme/SKILL.md).

From a source checkout with dependencies installed, validate a theme folder with:

```bash
npm run validate:theme -- themes/my-theme
```

The app-owned checker uses the runtime's LiquidJS configuration and current app definitions to check syntax, schemas, references, starter content and presets. Add `--json` for structured findings or `--strict` to fail on warnings too. It does not start the app or modify the theme. A clean result still needs editor, browser and export checks for the particular theme; see the skill's [validation reference](../skills/widgetizer-theme/references/validation.md) for coverage and limits.

## 1. Introduction & Core Concepts

### What is a Theme?

A theme in Widgetizer is a self-contained package that defines:

- **Visual Design**: Colors, typography, spacing, and layout
- **Structure**: HTML templates and page organization
- **Functionality**: Interactive components and dynamic content
- **Content Management**: Configurable settings and flexible blocks

### Key Components

- **Layout Template**: The main HTML structure that wraps all content
- **Widgets**: Reusable content components (text, images, forms, etc.)
- **Blocks**: Sub-components within widgets for flexible content management
- **Global Settings**: Theme-wide customization options
- **Templates**: Pre-defined page structures and widget arrangements
- **Assets**: CSS, JavaScript, and media files

## 2. Theme Structure & File Organization

A theme is organized as a directory with the following structure:

```
/themes/my-theme/
├── theme.json              # Theme manifest and global settings schema
├── layout.liquid           # Main HTML layout template
├── screenshot.webp          # 720x900 preview image for the theme
├── widgets/                # Widget templates
│   ├── basic-text/         # Each widget in its own folder
│   │   ├── schema.json     # Widget configuration schema
│   │   └── widget.liquid   # Widget template (HTML, CSS, JS)
│   ├── hero-banner/
│   │   ├── schema.json
│   │   └── widget.liquid
│   └── global/             # Global widgets
│       ├── header/
│       │   ├── schema.json
│       │   └── widget.liquid
│       └── footer/
│           ├── schema.json
│           └── widget.liquid
├── snippets/               # Reusable Liquid partials
│   ├── icon.liquid         # Icon rendering snippet
│   └── social-icons.liquid # Social media icon links snippet
├── templates/              # Page and global templates
│   ├── index.json          # Homepage template
│   ├── about.json          # About page template
│   └── global/             # Global template instances
│       ├── header.json     # Global header configuration
│       └── footer.json     # Global footer configuration
├── locales/                # Theme locale translations
│   ├── en.json             # English locale (editor labels + visitor `site` block)
│   └── el.json             # Another language: the `site` block only
├── menus/                  # Navigation menu definitions
│   └── main-nav.json       # Menu structure and items
├── collection-types/       # Optional collection schemas + item templates (see core-collections.md)
├── updates/                # Optional per-version update folders (see theme-updates.md)
├── preset-media/           # Optional starter images per preset (see theme-preset-file-format.md)
├── presets/                # Optional preset variants
│   ├── presets.json        # Preset registry (names, descriptions, default)
│   ├── financial/
│   │   ├── preset.json     # Settings overrides (colors, fonts, etc.)
│   │   ├── screenshot.webp  # Preset preview image (720x900, 4:5 portrait)
│   │   ├── templates/      # Custom page templates
│   │   │   ├── index.json
│   │   │   └── global/
│   │   │       ├── header.json
│   │   │       └── footer.json
│   │   └── menus/          # Custom navigation
│   │       ├── main-menu.json
│   │       └── footer-menu.json
│   ├── coaching/
│   ├── accounting/
│   └── legal/
└── assets/                 # Static assets
    ├── base.css            # Theme base styles (design tokens, utilities)
    ├── carousel.js         # Carousel layout logic for card-based widgets
    ├── lightbox.js         # Lightbox overlay for gallery image viewing
    ├── masonry.js          # Masonry layout for gallery widgets
    ├── video-modal.js      # Video popup modal (YouTube/Vimeo embed)
    ├── scripts.js          # Theme scripts (header, navigation, sticky scroll)
    └── icons.json          # Icon definitions (optional)
```

> [!IMPORTANT] **Package acceptance and authoring requirements are different.** ZIP upload requires:
>
> - `theme.json`: Parseable manifest with `name`, `version`, and `author`. The current version parser accepts three numeric components (`1.0.0`), not prerelease/build suffixes.
> - `layout.liquid`: The main layout wrapper.
> - `screenshot.webp`: Present in the archive; the importer does not check its dimensions. A `screenshot.png` from an older theme is accepted too.
> - Entries under `widgets/`, `templates/`, and `assets/`. These prefix checks do not prove the entries contain valid widgets, pages, or assets.
> - Text for every name and label the app shows: the theme's `name`, `author` and `description`; a widget's, block's or collection's `displayName` (and `displayNamePlural`); widget `aliases`; a setting's `label`, `description` and `unit`; option and table column `label`s; a preset's `name` and `description`. For words in several languages use a `tTheme:` key, never an object such as `{ "en": "…", "el": "…" }`. The upload is refused, naming the file and the field, and `npm run validate:theme` reports each as an error (`theme-text`). In a theme that is already installed, or came with a backup, such a value counts as missing, and the app shows the folder name, id or type instead.
>
> Supply a functioning widget, starter pages, referenced assets, and a real 720x900 screenshot as the authoring baseline. Include `locales/en.json` for labels/visitor words and repository locale validation; ZIP upload itself does not require locales. Global setting groups need `global.<group>.name` locale entries for that validator, even when control labels are direct strings. Successful import is not a complete render/editor/export check.

> **Note:** Each widget lives in its own subdirectory containing a `schema.json` (widget configuration) and `widget.liquid` (template). For comprehensive widget authoring guidance, see the [Widget Authoring Guide](theming-widgets.md).

## 3. Theme Manifest (theme.json)

The `theme.json` file serves as the theme's manifest and defines global settings that can be customized by users.

### Basic Metadata

```json
{
  "name": "My Theme",
  "version": "1.0.0",
  "description": "A beautiful, responsive theme",
  "author": "Your Name",
  "useCoreWidgets": true
}
```

> [!NOTE] The `widgets` count is calculated programmatically by the system based on the contents of the `/widgets/` directory. You do not need to specify it in `theme.json`.

### Image Size Configuration (Optional)

Themes can define custom image sizes that override the app-level settings. This is useful when your theme requires specific image dimensions for hero sections, galleries, or other components.

```json
{
  "settings": {
    "imageSizes": {
      "small": { "width": 480, "enabled": true },
      "medium": { "width": 1024, "enabled": true },
      "hero": { "width": 1600, "enabled": true, "quality": 90 },
      "large": { "enabled": false }
    }
  }
}
```

**Properties for each size:**

- `width` (number): Maximum width in pixels, a whole number from 1 to 10,000. A size with `enabled: false` needs none
- `enabled` (boolean): Whether to generate this size (default: `true`)
- `quality` (number, optional): JPEG/WebP quality, a whole number from 1 to 100 (falls back to app setting)

A size name can hold only letters, numbers, dashes and underscores, two names (or a name and `thumb`) cannot differ only in capitals, and a theme can define at most 20 sizes. The app skips a size that breaks these rules and keeps the rest; an unusable `quality` alone falls back to the app setting. `npm run validate:theme` warns about both.

**Key behaviors:**

- When defined, theme sizes **replace** app settings entirely (not merged)
- The app makes its own `thumb` size for the media library, whatever the theme defines. It is not for themes: never use it in a template, and leave it out of `imageSizes`
- Users can reference these sizes in templates via the `image` tag: `{% image src: image, size: 'hero' %}`
- An upload reads them from the project's own copy of `theme.json`, so an installed theme's newer sizes reach a project when it applies the theme update
- A theme update replaces a project's sizes with the new theme's (they are not owner settings); images already uploaded keep the copies they have
- App Settings keeps its Image Sizes controls editable for the other projects, with a note that this project uses the theme's

### Global Settings Schema

The `settings.global` object defines customizable options organized into logical groups. **You can create any groups you want** — each key in the `global` object becomes a group in the theme settings UI. Common groups include `colors`, `typography`, `layout`, and `privacy`, but you can add custom groups like `social`, `advanced`, or anything relevant to your theme.

A few setting ids mean something to the app, which finds them by id in any group: `favicon` (site icons), `date_format` (the `format_date` default), `custom_css`, `custom_head_scripts`, `custom_footer_scripts`, `use_bunny_fonts`, and every `font_picker` (loaded by `{% fonts %}`, with `body_font` getting a matching bold). The editor's live preview also reads `corner_style`, `spacing_density` and `button_shape`. Give each setting id one group: when an id is repeated, the app reads the copy in that setting's usual group (`general`, `advanced` or `style`) or none, and `validate:theme` warns.


```json
{
  "settings": {
    "global": {
      "colors": [
        {
          "id": "bg_primary",
          "label": "tTheme:global.colors.settings.bg_primary.label",
          "default": "#ffffff",
          "type": "color",
          "outputAsCssVar": true
        },
        {
          "id": "bg_secondary",
          "label": "tTheme:global.colors.settings.bg_secondary.label",
          "default": "#f9f9f9",
          "type": "color",
          "outputAsCssVar": true
        },
        {
          "id": "text_content",
          "label": "tTheme:global.colors.settings.text_content.label",
          "default": "#333333",
          "type": "color",
          "outputAsCssVar": true
        },
        {
          "id": "text_heading",
          "label": "tTheme:global.colors.settings.text_heading.label",
          "default": "#000000",
          "type": "color",
          "outputAsCssVar": true
        },
        {
          "id": "accent",
          "label": "tTheme:global.colors.settings.accent.label",
          "default": "#0d47b7",
          "type": "color",
          "outputAsCssVar": true
        }
      ],
      "typography": [
        {
          "id": "typography_header",
          "type": "header",
          "label": "tTheme:global.typography.settings.typography_header.label"
        },
        {
          "id": "heading_font",
          "label": "tTheme:global.typography.settings.heading_font.label",
          "type": "font_picker",
          "default": {
            "stack": "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif",
            "weight": 700
          }
        },
        {
          "id": "body_font",
          "label": "tTheme:global.typography.settings.body_font.label",
          "type": "font_picker",
          "default": {
            "stack": "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif",
            "weight": 400
          }
        }
      ],
      "privacy": [
        {
          "id": "privacy_header",
          "type": "header",
          "label": "tTheme:global.privacy.settings.privacy_header.label"
        },
        {
          "id": "use_bunny_fonts",
          "type": "checkbox",
          "label": "tTheme:global.privacy.settings.use_bunny_fonts.label",
          "default": false,
          "description": "tTheme:global.privacy.settings.use_bunny_fonts.description"
        }
      ]
    }
  }
}
```

### Available Setting Types

Each setting in a group (and each widget/block setting) declares a `type`. The full catalog, with every property and JSON example, lives in the [Setting Types Reference](theming-setting-types.md). Quick index:

- `header` — visual divider that groups related settings into a labeled section
- `text` — single-line text input _(can use `outputAsCssVar` when the value is a valid CSS value)_
- `textarea` — multi-line text input _(can use `outputAsCssVar`)_
- `number` — numeric input with optional min/max/step; the editor snaps a value outside min/max to the nearest limit when the field is left, and render clamps stored values the same way
- `richtext` — Tiptap HTML editor (bold/italic/link/lists). The server sanitizes stored HTML with DOMPurify at the save/render boundary; the editor is not the security boundary. Optional flags: `allow_source` (HTML source toggle), `allow_headings`, `allow_images`, `min_height`. Internal page/collection-item links authored in richtext (in widget, block, global, collection-item and theme-settings fields) are **stable refs** — stored as `data-*-uuid` anchor attributes that follow renames and clear on delete, like the structured `link` field; no schema flag needed. Output requires `| raw` — see [Liquid filters](#liquid-filters)
- `code` — raw, intentionally **unsanitized** code editor (`language`, `rows`); used for CSS/HTML/JS injection
- `color` — color picker with hex input and swatch _(ideal for `outputAsCssVar`)_
- `checkbox` — boolean toggle switch
- `range` — numeric slider with min/max/step (optional `unit`) _(ideal for `outputAsCssVar`)_
- `select` — dropdown of predefined options _(value can be `outputAsCssVar` if it is a valid CSS value)_
- `radio` — radio buttons for single selection _(value can be `outputAsCssVar`)_
- `font_picker` — font family + weight selector; always emits CSS variables (`--group-id-family`, `--group-id-weight`)
- `icon` — icon picker (resolves against the theme icon set / `icons.json`)
- `image` — single-image uploader with preview/browse/metadata _(can `outputAsCssVar` the URL for `background-image`)_
- `gallery` — ordered array of upload-path strings (the empty value is `[]`)
- `youtube` — YouTube video data, consumed by the `{% youtube %}` tag
- `date` — date value (in collection-type schemas can be the sort key via `usedAsDate`)
- `file` — file uploader returning a download path
- `video` — uploaded MP4 picker returning an `/uploads/files/…mp4` path, for a native `<video>`
- `table` — repeatable rows of typed columns (designed for collection-type schemas)
- `menu` — dropdown of available navigation menus; value is a menu ID
- `link` — link builder for internal pages, collection items, or custom URLs; value is an **object** (see [Link settings](#link-settings))

For complete details on all available setting types and their properties, see the [Setting Types Reference](theming-setting-types.md).

### CSS Variables & Theme Object Access

**CSS Variable Output:** When `outputAsCssVar: true` is set, the setting automatically generates CSS custom properties accessible in your styles. For this to be effective, the setting's value must be a valid CSS value (e.g., a color, a size like `16px`, or a font stack). The variable is generated by the `{% theme_settings %}` tag and its name is constructed as `--groupName-settingId` (e.g., `var(--colors-background)`).

**Special Cases:**

- **Font Picker**: Always generates CSS variables (no `outputAsCssVar` needed). Creates `--groupName-settingId-family` and `--groupName-settingId-weight` variables. For `body_font` with weight 400, also generates `--groupName-body_font_bold-weight` for smart bold loading.
- **Range Inputs**: When a `unit` is specified (e.g., `"px"`), the unit is automatically appended to the CSS variable value.

**Direct Access via Theme Object:** All theme settings are also available as a `theme` object in Liquid templates:

```liquid
<!-- Access theme settings directly in templates -->
{% if theme.layout.show_header %}
  <header>Site header content here</header>
{% endif %}

<!-- Use theme settings for conditional logic -->
<div class="container-{{ theme.layout.site_width }}">
  {{ theme.content.footer_text }}
</div>

<!-- Access nested settings -->
{{ theme.colors.background }}
{{ theme.typography.base_font_size }}px
```

The `theme` object structure follows your `theme.json` groups and setting IDs: `theme.{group}.{setting_id}`.

### Style Settings (Body Class Pattern)

Some global settings don't output CSS variables — instead they add **classes to `<body>`** that activate CSS rulesets. This is used for the `style` settings group:

| Setting ID | Body class pattern | Options |
|---|---|---|
| `corner_style` | `corner-{value}` | `sharp`, `slightly-rounded`, `rounded` |
| `spacing_density` | `spacing-{value}` | `compact`, `default`, `airy` |
| `button_shape` | `buttons-{value}` | `auto`, `pill`, `sharp` |

These classes set CSS custom properties (e.g., `--radius-sm`, `--card-border`, `--spacing-scale`) which are consumed by component selectors in `base.css`. In the page editor, changes are reflected live via the `UPDATE_STYLE_CLASSES` postMessage to the preview iframe.

For complete details on all available setting types and their properties, see the [Setting Types Reference](theming-setting-types.md).

## 4. Layout Template (layout.liquid)

The `layout.liquid` file defines the main HTML structure that wraps all page content. It's the foundation of every page.

### Essential Structure

```liquid
<!DOCTYPE html>
<html lang="{{ page.language | default: 'en' }}" dir="{{ page.dir | default: 'ltr' }}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">

    {% seo %}                    <!-- SEO meta tags -->
    {% fonts %}                  <!-- Font preconnect links and stylesheet (recommended) -->
    {% theme_settings %}        <!-- Output CSS variables from global settings -->
    {% asset src: "base.css" %} <!-- Load theme CSS (after theme_settings so variables are available) -->
    {% custom_css %}            <!-- Custom CSS from theme settings (optional) -->
    {% custom_head_scripts %}   <!-- Custom scripts for head (e.g., Google Analytics) (optional) -->
    {% header_assets %}         <!-- Render enqueued header styles and scripts (sorted by priority) -->
</head>
<body class="{{ body_class }} corner-{{ theme.style.corner_style | default: 'sharp' }} spacing-{{ theme.style.spacing_density | default: 'default' }} buttons-{{ theme.style.button_shape | default: 'auto' }}">
    {{ header | raw }}          <!-- Global header widget -->

    <main id="main-content">
        {{ main_content | raw }} <!-- Page content insertion point -->
    </main>

    {{ footer | raw }}          <!-- Global footer widget -->

    {% asset src: "scripts.js", defer: true %}
    {% footer_assets %}         <!-- Render enqueued footer styles and scripts (sorted by priority) -->
    {% custom_footer_scripts %} <!-- Custom scripts before closing body tag (optional) -->
</body>
</html>
```

### Key Liquid Tags

- `{% seo %}`: Automatically generates SEO meta tags (title, description, Open Graph, etc.)
- `{% fonts %}`: Outputs both font preconnect links and stylesheet in one tag. Automatically handles Google Fonts and Bunny Fonts based on theme settings.
- `{% asset src: "filename" %}`: Loads and includes assets from the `/assets/` directory
- `{% header_assets %}`: Renders all enqueued CSS and JS files marked for header, sorted by priority
- `{% footer_assets %}`: Renders all enqueued CSS and JS files marked for footer, sorted by priority
- `{% theme_settings %}`: Outputs CSS custom properties from global settings as `<style>` tags in the document head
- `{% custom_css %}`: Outputs custom CSS from theme settings wrapped in a `<style>` tag. Should be placed in the `<head>` section.
- `{% custom_head_scripts %}`: Outputs custom scripts from theme settings as raw HTML. Should be placed in the `<head>` section (e.g., for Google Analytics).
- `{% custom_footer_scripts %}`: Outputs custom scripts from theme settings as raw HTML. Should be placed before the closing `</body>` tag.
- `{{ header }}`: Renders the global header widget
- `{{ main_content }}`: The insertion point for page content (widgets)
- `{{ footer }}`: Renders the global footer widget
- `{{ body_class }}`: Dynamic CSS classes for the body element (page slugs are prefixed with `page-`, e.g., `page-about`)

> **Note:** `header`, `main_content`, and `footer` are pre-rendered HTML, so they require `| raw` (autoescape is enabled globally — see [Liquid filters](#liquid-filters)).

### Available Template Variables (Layout Only)

The `layout.liquid` template has access to additional objects that individual widgets cannot access:

- `{{ header }}`: Rendered header content
- `{{ main_content }}`: Rendered main page content
- `{{ footer }}`: Rendered footer content
- `{{ shared_areas.<id> }}`: Rendered content of a shared area the theme declares (see [Shared Areas](#shared-areas)); empty when the area is
- `{{ body_class }}`: Dynamic CSS classes for the body element (page slugs are prefixed with `page-`, e.g., `page-about`)

The layout also gets these, which every widget (header and footer included) and every collection item template see too:

- `{{ page.* }}`: Current page data
- `{{ project.* }}`: Project information
- `{{ theme.* }}`: Global theme settings

A widget's `page` is the same object the layout gets, breadcrumbs and pagination included. It comes from `sharedGlobals.currentPageData`, which preview, export, item pages and the editor's single-widget re-render set once per render. A re-render request that sends no page gives the widget no `page`.

#### Page Object (`{{ page.* }}`)

Contains data from the current page's JSON file:

```liquid
{{ page.id }}          <!-- Page slug/filename -->
{{ page.name }}        <!-- Display name (e.g., "About Us") -->
{{ page.slug }}        <!-- URL slug (e.g., "about-us") -->
{{ page.created }}     <!-- Creation timestamp -->
{{ page.updated }}     <!-- Last updated timestamp -->

<!-- SEO data -->
{{ page.seo.description }}    <!-- Meta description -->
{{ page.seo.og_title }}      <!-- Open Graph title -->
{{ page.seo.og_image }}      <!-- Social media image path -->
{{ page.seo.robots }}        <!-- Robots directive -->
{{ page.seo.canonical_url }} <!-- Canonical URL -->

<!-- Added by core at render time -->
{{ page.breadcrumbs }}       <!-- Breadcrumb trail (see §Breadcrumbs) -->
{{ page.pagination }}        <!-- Only on a page split into pages: current, total, prevHref, nextHref, pages -->
```

#### Project Object (`{{ project.* }}`)

Contains project metadata resolved from the SQLite-backed project store:

```liquid
{{ project.id }}          <!-- Project ID -->
{{ project.name }}        <!-- Project name -->
{{ project.description }} <!-- Project description -->
{{ project.siteTitle }}   <!-- Site Title from Project details -->
{{ project.defaultLanguage }} <!-- Default language code (e.g. "en") -->
{{ project.theme }}       <!-- Active theme ID -->
{{ project.siteUrl }}     <!-- Full site URL -->
{{ project.cleanUrls }}   <!-- Clean URLs setting (boolean); {% seo %} reads it for the canonical -->
{{ project.created }}     <!-- Project creation timestamp -->
{{ project.updated }}     <!-- Project last updated timestamp -->
{{ project.identity }}    <!-- Site identity and business details from Project details (below) -->
```

#### Site identity (`{{ project.identity }}`)

The project's site identity and business details, resolved for display by `identityForTheme` (`packages/core/src/utils/siteIdentity.js`). Every field is always present; empty values are `""`.

| field | meaning |
|---|---|
| `kind` | `organization`, `person` or `localBusiness`, derived from the category (no category = organization) |
| `category` | category id, e.g. `restaurant` |
| `name` | public name, else the Site Title |
| `description` | short description |
| `logo` | stored `/uploads/images/…` path — pass it to `{% image %}`, it is not an absolute URL |
| `email`, `telephone`, `priceRange` | as entered |
| `telephoneHref` | `tel:` link with only digits and `+` kept |
| `profiles` | set profiles only, keyed by network (`facebook`, `instagram`, …) |
| `hasProfiles` | `true` when any profile is set |
| `address` | primary location `{ streetAddress, addressLocality, addressRegion, postalCode, addressCountry, label }`, or `null` when it has no address field |
| `openingHours` | primary location's week as runs of consecutive days with the same hours: `{ firstDay, lastDay, days, closed, ranges: [{ opens, closes }] }`; days left "not stated" are skipped and break a run |

```liquid
{% if project.identity.address %}
  <address>{{ project.identity.address.streetAddress }}, {{ project.identity.address.addressLocality }}</address>
{% endif %}
{% for run in project.identity.openingHours %}
  {{ run.firstDay }}{% if run.lastDay != run.firstDay %}–{{ run.lastDay }}{% endif %}:
  {% if run.closed %}Closed{% else %}{% for r in run.ranges %}{{ r.opens }}–{{ r.closes }} {% endfor %}{% endif %}
{% endfor %}
```

Core never reads theme settings for identity, so a theme that also has its own social settings decides the fallback itself. Arch's `snippets/social-icons.liquid` uses `project.identity.profiles` when `hasProfiles` is true and its Social Media settings otherwise. Its `snippets/business-details.liquid` draws address, contact and hours for the `business_details` block in the footer and Contact Details.

The same setting is on the render globals as `globals.cleanUrls`, next to `globals.outputPathPrefix`. Menu, link and richtext links are resolved for you in the right shape; a theme that hand-writes an internal href uses the `page_url` / `item_url` filters, which read both globals and emit the correct shape at the current depth — see §Link filters below. Reading the globals directly is the escape hatch for a link neither filter can build.

**Example usage in `layout.liquid`:**

```liquid
<!-- Dynamic page title -->
<title>{{ page.name }} - {{ project.name }}</title>

<!-- SEO meta tags -->
{% if page.seo.description %}
  <meta name="description" content="{{ page.seo.description }}">
{% endif %}

<!-- Canonical URL -->
<link rel="canonical" href="{{ project.siteUrl }}{{ page.slug }}">
```

## 5. Liquid Tags & Filters

Widgetizer provides powerful Liquid tags to simplify common tasks in your templates.

### Snippets and reserved names

A snippet pulled in with `{% render 'card', item: item %}` sees two things only: the arguments you pass and the render globals. It does not see the calling template's `page`, `widget`, `theme`, `project` or `item`, so pass it what it needs. Liquid's older `{% include %}` shares the caller's variables in both directions; the bundled themes use `render` only.

The following tags and filters work the same inside a snippet as at the top level, because what they read is on the globals: `{% image %}` and `media_meta` (the media library, the image base path and the page's language — alt, title and caption resolve per page language), `page_url` / `item_url`, `collection`, `format_date` and `t`. Other core tags depend on the calling template. `{% seo %}` reads `page` and `project`, so a snippet needs both passed in. The asset and enqueue tags (`{% asset %}`, `{% enqueue_style %}`, `{% enqueue_script %}`, `{% enqueue_preload %}`) work in a snippet but load from the theme `assets/` folder, never from a widget's own folder (see [Widget Styles & Scripts](#widget-styles--scripts)).

**Globals a theme may read**, by name, in any template or snippet. A widget, layout or item template can also reach them as `globals.<name>`; a snippet cannot.

| Name | What it holds |
| :--- | :--- |
| `breadcrumbs` | The current page's trail, as drawn by the core `breadcrumbs` snippet |
| `cleanUrls` | The project's Clean URLs setting |
| `outputPathPrefix` | The current page's depth: `""` at the root, `../` one level deep |
| `renderMode` | `"preview"` in the editor, `"publish"` on export |
| `icons` | The theme's icon set, by name (Arch's `icon` snippet) |

**Engine internals.** The globals also carry the engine's own working data. Liquid can see it, but it is not a contract and can change without notice, so don't build on it: `mediaFiles`, `imagePath`, `currentPageData`, `getCollectionItems`, `collectionCache`, `collectionSlice`, `paginationPlan`, `pagesByUuid`, `collectionItemsByUuid`, `listingPages`, `menuMaps`, `siteStrings`, `translations`, `languageSettings`, `defaultLanguage`, `dateFormat`, `iconPrefix`, `siteIcons`, `enqueuedStyles`, `enqueuedScripts`, `enqueuedPreloads`, `themeSettingsRaw`, `assetVersion`, `currentCanonicalPath`, `apiUrl`, `projectId`, `formSubmitUrl`, `turnstileSiteKey`. What a theme needs about the page comes through `page` (for example `page.translations` for a language switcher), not through these.

**Names not to reuse.** Core's tags and filters look up these names through Liquid while they render: `page`, `project`, `widget`, `globals`, `currentPageData`, `mediaFiles` and `imagePath`. Core snippets read some globals by name too: `menu` reads `currentCanonicalPath` to mark the active page, and `breadcrumbs` reads `breadcrumbs`. A variable you create, or a snippet argument you pass, under one of these names hides the engine's value for the rest of that template or snippet: `{% assign imagePath = block.settings.image %}` breaks every `{% image %}` after it, and passing `currentCanonicalPath` to the `menu` snippet removes its active-page marking. Passing the engine's own value under its own name, as in `{% render 'x', page: page %}`, is fine. An internal name that nothing reads through Liquid, such as `translations` as a language-switcher argument, is safe to reuse; before reusing any other global's name, check that no tag, filter or snippet you rely on reads it.

Adding a name to the render globals means adding it to the table or the internals list above, and to the names not to reuse when a tag, filter or core snippet looks it up through Liquid.

### Liquid filters

LiquidJS runs with autoescape enabled globally (`outputEscape: "escape"`), so every `{{ ... }}` is HTML-escaped by default. Append `| raw` when the value is already trusted HTML: layout variables (`{{ header | raw }}`, `{{ main_content | raw }}`, `{{ footer | raw }}`), SVG icons, embed code, and **richtext** output.

Core filters besides LiquidJS's built-ins (`packages/core/src/filters/`):

| Filter | Use |
| :--- | :--- |
| `page_url`, `item_url` | Internal hrefs — see [Link filters](#link-filters) |
| `collection` | `{% assign posts = 'news' \| collection: limit: 6, sort: 'date_desc' %}` — items of a collection type; see [Collections §5](core-collections.md) |
| `format_date` | A `date` value in the theme's Date format setting, or `format_date: 'D MMM YYYY'`; month names follow the page's language |
| `media_meta` | `{{ path \| media_meta: 'caption' }}` — one field (`alt`, `title`, `caption`, …) of a media-library file, in the page's language; without an argument the whole metadata object. `""` for a file not in the library |
| `t` | A visitor-facing site string — see [Visitor-facing text](#visitor-facing-text) |
| `safe_url` | Returns `""` for an author-typed URL with an unsafe scheme (`javascript:`, `data:`, `vbscript:`) |
| `handleize` | Kebab-case handle, transliterating non-Latin letters (`"Το όνομα"` → `"to-onoma"`) |
| `rte_text`, `rte_blank` | Richtext emptiness tests (below) |

Two helper filters exist for richtext (`registerRteFilters` in `packages/core/src/filters/rteFilter.js`):

- `rte_text` — collapses a richtext value to its plain text (strips tags, `&nbsp;`, and whitespace). Use for an emptiness test only.
- `rte_blank` — boolean: `true` when the richtext value is visually empty (`<p></p>`, `<p><br></p>`, `&nbsp;`, …).

Richtext fields are never truly `blank` when "empty" — the editor leaves markup like `<p></p>` behind, so the usual `{% if x == blank %}` guard (which works for `text`/`textarea`) always thinks the field has content. Gate visibility with the filters, but always render the **raw original** with `| raw` after DOMPurify has sanitized it:

```liquid
{% unless block.settings.text | rte_blank %}
  <div class="rte">{{ block.settings.text | raw }}</div>
{% endunless %}
```

### Link filters

`page_url` and `item_url` are the supported way for a theme to link to a page or a collection item it knows the slug of (`packages/core/src/filters/pageUrlFilter.js`). Both read the project's Clean URLs setting and the current render depth off the globals, so the template never branches on either:

```liquid
<a href="{{ 'index' | page_url }}">Home</a>
<a href="{{ 'contact' | page_url }}">Contact</a>
<a href="{{ item.slug | item_url: 'news' }}">{{ item.settings.title }}</a>
```

| Clean URLs | depth | `{{ 'index' \| page_url }}` | `{{ 'contact' \| page_url }}` |
|---|---|---|---|
| off | root | `index.html` | `contact.html` |
| off | item page | `../index.html` | `../contact.html` |
| on | root | `./` | `contact` |
| on | item page | `../` | `../contact` |

The home link is the case worth using the filter for: with Clean URLs on it is `./` at the root and `../` one level deep, which plain prefixing cannot produce. Both filters return `""` for a missing slug (and `item_url` for a missing prefix), and work identically inside a `{% render %}`'d snippet.

Both link within the rendered page's language: on a Greek page `{{ 'index' | page_url }}` is the Greek homepage. A deliberate cross-language link passes `lang:` — `{{ 'index' | page_url: lang: 'en' }}`, `{{ item.slug | item_url: 'news', lang: 'en' }}`.

These are for hrefs the theme builds itself. Menu items, `link` settings and richtext links are already resolved into the right shape before the template sees them, and an author-typed URL is emitted as written — pass those through `| safe_url` instead.

### Breadcrumbs

Core builds one breadcrumb trail per rendered page and hands it to the layout as `page.breadcrumbs` and to every widget (header and footer included) as `globals.breadcrumbs`. The theme decides whether and where to draw it:

```liquid
{% render 'breadcrumbs', class_nav: 'site-breadcrumbs', class_link: 'crumb', home_label: 'Home' %}
```

Params: `class_nav`, `class_list`, `class_item`, `class_link`, `class_current`, `separator` (text between crumbs; most themes draw one in CSS instead), `home_label`, `page_label` (the word before the number on page 2+ of a paginated page; default the core site string `site.breadcrumbs.page`, "Page" in English), `aria_label` (default `site.breadcrumbs.label`, "Breadcrumb"), `show_home` (default true). It emits `<nav aria-label><ol><li>` with `aria-current="page"` on the last crumb, and **nothing at all** when the trail is empty — which is the case on the homepage's first page (its page 2 and later show `Home › Page 2`).

Each entry carries:

| field | meaning |
|---|---|
| `label` | text to show |
| `href` | internal link, already depth- and Clean-URLs-aware |
| `canonicalPath` | un-prefixed `.html` path of the target (`about.html`, `news/story.html`) |
| `current` | `true` on the last entry |
| `home` | `true` on the first entry |
| `pageNumber` | only on page 2+ of a paginated page, on the extra last crumb; its `label` is the number |

Loop it directly if you want your own markup:

```liquid
{% for crumb in page.breadcrumbs %}
  <a href="{{ crumb.href }}">{{ crumb.label }}</a>
{% endfor %}
```

**Where the hierarchy comes from.** A page's trail follows the parent page the user set in Page settings, and is `Home › page` when none is set — that is the normal shape, not a fallback to apologise for. A collection item hangs under the page whose listing widget is marked as that collection's main page, or under the single page that lists it. Nothing is inferred from menus or from the URL, so reordering navigation never changes a trail. On page 2 and later of a page split into pages, the page's own crumb links back to page 1 and the trail ends with a numbered crumb (`Home › Blog › Page 2`).

For an item trail to work at all, the listing widget's schema must declare what it lists — see [Widget Schema](theming-widgets.md).

### Image tag

The `{% image %}` tag is the recommended way to render images in your theme. It automatically handles generating the correct `src` for different image sizes, adds important attributes like `width`, `height`, and `alt`, and enables lazy loading by default.

The tag works the same inside a `{% render %}`'d snippet; pass the image path as an argument (see [Snippets and reserved names](#snippets-and-reserved-names)).

A path that is not in the media library still renders, as a plain `<img>` with the given `alt` (empty when none) and no size variants.

**Missing sizes:** a picture may not have the size you ask for: it was turned off in the settings, it is wider than the picture, or the theme added it after the upload. The tag then uses the `large` copy, or the original when there is no `large` one, in path-only mode too.

**SVG behavior:** SVGs always render from the original file (no size variants). The `size` parameter is ignored for SVGs, and `width`/`height` attributes are omitted. In path-only mode, SVGs always return the original file path.

#### Basic Usage

```liquid
{% image src: widget.settings.myImage %}
```

#### Advanced Usage with Parameters

```liquid
{% image src: widget.settings.myImage, size: 'large', class: 'hero-image', lazy: false, alt: 'Custom alt text' %}
```

#### Path-only output

For cases where you need just the image URL (e.g., CSS background images), use the `output` parameter with `'path'` or `'url'`:

```liquid
<!-- Get image path for CSS backgrounds -->
{% image src: widget.settings.backgroundImage, size: 'medium', output: 'path' %}
{% image src: widget.settings.heroImage, size: 'large', output: 'path' %}

<!-- Use in inline CSS -->
<div style="background-image: url('{% image src: widget.settings.bgImage, size: 'large', output: 'path' %}');">
  Content here
</div>

<!-- Use in CSS blocks -->
<style>
  #{{ widget.id }} {
    background-image: url('{% image src: widget.settings.backgroundImage, output: 'path' %}');
    background-size: cover;
    background-position: center;
  }
</style>
```

#### Parameters (named; order does not matter)

**For HTML `<img>` output:**

| Parameter | Type    | Default      | Description                                             |
| :-------- | :------ | :----------- | :------------------------------------------------------ |
| `size`    | String  | `'medium'`   | Image size: `'small'`, `'medium'`, `'large'`, or a size the theme defines. Never `'thumb'` (see below) |
| `class`   | String  | `''`         | CSS class to add to the `<img>` tag                     |
| `lazy`    | Boolean | `true`       | Whether to add `loading="lazy"` attribute               |
| `alt`     | String  | (from media) | Override alt text from media library                    |
| `title`   | String  | (from media) | Override title text from media library                  |
| `srcset`  | Boolean | `false`      | When `true`, adds a `srcset` attribute with all available size variants (except thumb) |
| `sizes`   | String  | `''`         | HTML `sizes` attribute value; only emitted when `srcset` is also emitted |
| `fetchpriority` | String | — | Sets `fetchpriority` attribute (`'high'`, `'low'`, `'auto'`) |
| `decoding` | String | — | Sets `decoding` attribute (`'async'`, `'sync'`, `'auto'`) |
| `loading` | String | — | Overrides loading strategy (takes precedence over `lazy` boolean) |

**For path-only output:** use `output: 'path'` or `output: 'url'`. Optional: `size` (default `'medium'`). `srcset` and `sizes` are ignored in path-only mode.

**Never use `size: 'thumb'`.** It is only for the media library's previews and an export leaves it out, so the picture shows in the editor and is missing from the published site. Use `'small'` for avatars, logos and other small pictures. `npm run validate:theme` reports it as an error.

#### Usage Examples

```liquid
<!-- Different sizes -->
{% image src: widget.settings.heroImage, size: 'large' %}
{% image src: widget.settings.avatar, size: 'small' %}

<!-- With CSS class -->
{% image src: widget.settings.productImage, size: 'medium', class: 'product-photo' %}

<!-- Disable lazy loading -->
{% image src: widget.settings.heroImage, size: 'large', class: 'hero-image', lazy: false %}

<!-- Custom alt text -->
{% image src: widget.settings.photo, size: 'medium', lazy: true, alt: 'Custom description' %}

<!-- Responsive image with srcset (browser picks optimal size) -->
{% image src: widget.settings.heroImage, size: 'medium', srcset: true, sizes: '(max-width: 768px) 100vw, 50vw' %}

<!-- srcset for card grid (3-col layout, ~400px per card) -->
{% image src: block.settings.image, size: 'medium', srcset: true, sizes: '(max-width: 768px) 100vw, 400px', class: 'widget-card-image' %}

<!-- Path-only for CSS backgrounds (srcset not applicable) -->
{% image src: widget.settings.backgroundImage, output: 'path' %}
{% image src: widget.settings.backgroundImage, size: 'large', output: 'path' %}
{% image src: widget.settings.backgroundImage, size: 'medium', output: 'url' %}
```

**How `srcset` works:** When `srcset: true`, the tag collects all available size variants (excluding `thumb`), sorts them by width ascending, and emits a `srcset` attribute with `w` descriptors. If a `large` variant exists, it becomes the maximum public candidate and the original upload is not included in `srcset`. If no `large` variant exists, the original may still be included as the top fallback candidate. The browser uses the `sizes` attribute and its own device pixel ratio to pick the best asset. If fewer than 2 candidates are available, `srcset` is omitted. SVGs and path-only output modes are unaffected. The same public-delivery rule also applies to SEO/social image URLs so published metadata does not reference an omitted original file.

### YouTube tag

The `{% youtube %}` tag renders an embed from a `youtube` setting (the stored embed object) or from a URL / video ID string (`packages/core/src/tags/youtubeTag.js`).

#### Basic Usage

```liquid
{% youtube src: widget.settings.myYoutubeVideo %}
{% youtube src: widget.settings.heroVideo, class: 'hero-youtube', title: 'Product tour' %}
```

#### Parameters

`width` (`'560'`), `height` (`'315'`), `class` (`'youtube-embed'`), `loading` (`'lazy'`), `title` (default "YouTube video player"); player options `autoplay` (false), `controls` (true), `mute` (false), `loop` (false), `modestbranding` (false), `rel` (true), and optional `start` / `end` in seconds. The tag's player options override those stored in the setting's embed object.

#### Other outputs

```liquid
{% youtube src: widget.settings.introVideo, output: 'url' %}        <!-- embed URL only -->
{% youtube src: widget.settings.introVideo, output: 'thumbnail' %}  <!-- https://img.youtube.com/vi/<id>/hqdefault.jpg; pass quality: to change -->
```

#### Output Structure

By default the tag outputs a bare `<iframe>` (no wrapper), so size it in CSS — for example `aspect-ratio: 16 / 9; width: 100%; height: auto;` on its class:

```html
<iframe src="https://www.youtube.com/embed/[videoId]?[options]" width="560" height="315"
  title="YouTube video player" frameborder="0" loading="lazy" allowfullscreen class="youtube-embed"
  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"></iframe>
```

A blank `src` outputs nothing; an invalid URL or ID outputs an HTML comment.

### Asset Management Tags

These tags allow for efficient, deduplicated loading of assets (CSS and JS) in your theme with fine-grained control over placement and loading order. They are particularly useful when multiple widgets might require the same library (e.g., a slider plugin), ensuring it is only loaded once.

**Asset Resolution:**

- **Inside widget templates**: `enqueue_*` loads assets from the widget's folder (`widgets/{widget-name}/`). If the file is not found in the widget folder, it falls back to the theme `assets/` folder.
- **Inside `layout.liquid` or snippets**: `enqueue_*` loads assets from the theme `assets/` folder
- **`theme: true` option**: When a widget needs to enqueue a shared theme-level asset (e.g., `carousel.js` in `assets/`), pass `theme: true` to force resolution from the theme `assets/` folder, bypassing the widget folder lookup entirely. This generates the correct URL and avoids relying on fallback resolution.

> [!IMPORTANT] **Flat Widget Assets and Unique Filenames**
>
> Widget CSS/JS files must live directly in the widget folder; nested widget asset folders are not supported. Export intentionally places enqueued widget CSS/JS files directly in one `assets/` folder. Use widget-prefixed filenames (e.g., `slideshow.css`, `accordion.js`) that are unique across widgets and shared theme assets, since later copies overwrite earlier files.
>
> Shared libraries or dependencies requiring subfolders belong in the theme's `assets/` directory and must be enqueued from widgets with `theme: true`. Theme asset subfolders are preserved. See [Widget asset rules](theming-widgets.md#enqueuing-external-css--js) for the authoring contract and validation policy.

#### Enqueue Script

Registers a JavaScript file for loading. By default, scripts are output in the footer, but you can specify header placement.

**Usage:**

```liquid
{% enqueue_script src: "filename.js" %}
{% enqueue_script src: "vendor.js", defer: true, async: false, location: "footer", priority: 30 %}
{% enqueue_script src: "analytics.js", location: "header", priority: 10 %}
```

**Options:**

- `location`: (String, default: `"footer"`) Where to render the script: `"header"` or `"footer"`
- `priority`: (Number, default: `50`) Loading order priority. Lower numbers load first (10 → 20 → 30 → 50 → 100)
- `defer`: (Boolean, default: `false`) Whether to add the `defer` attribute (opt-in)
- `async`: (Boolean, default: `false`) Whether to add the `async` attribute (opt-in)
- `theme`: (Boolean, default: `false`) Force resolution from theme `assets/` folder even when called from a widget template. Use for shared theme-level assets like `carousel.js`.

**Priority Examples:**

```liquid
{# High priority - loads early #}
{% enqueue_script src: "analytics.js", location: "header", priority: 10 %}

{# Medium priority - default #}
{% enqueue_script src: "widgets.js", priority: 50 %}

{# Low priority - loads late #}
{% enqueue_script src: "non-critical.js", priority: 100 %}
```

#### Enqueue Preload

Registers a resource preload directive for the `<head>`. This is critical for optimizing LCP (Largest Contentful Paint) by preloading high-priority images, fonts, or scripts before they are discovered by the browser.

**Usage:**

```liquid
{% capture lcp_image_url %}{% image src: block.settings.image, size: 'large', output: 'path' %}{% endcapture %}
{% enqueue_preload src: lcp_image_url, as: "image", fetchpriority: "high" %}
{% enqueue_preload src: "fonts/Inter.woff2", as: "font", type: "font/woff2", crossorigin: true %}
{% enqueue_preload src: "main.js", as: "script" %}
```

A preload only helps when its href is byte-identical to the request it warms — a preload whose URL differs from the real request is downloaded twice and ignored (with a console warning). The tag therefore resolves `src` the same way the real request will be resolved:

- **`as: "script"` / `"style"`** — a path relative to the theme's `assets/` folder (`main.js`, `vendor/lib.js`) resolves exactly like `enqueue_script` / `enqueue_style`: same `assets/` path, depth prefix and `?v=` cache-busting token in exports, same preview route in the editor (a widget's own route inside a widget; add `theme: true` for a theme-level file, as with `enqueue_script`).
- **`as: "font"`** — a path relative to `assets/` (`fonts/Inter.woff2`) resolves against the theme's `assets/` folder in both modes, matching the `url("fonts/Inter.woff2")` in the stylesheet that declares the `@font-face` (CSS `url()`s resolve relative to the stylesheet, so the same relative path works in preview and export). Fonts carry no `?v=` token, and always resolve to the theme folder even inside a widget, because the export ships widget-folder CSS/JS only. Remember `crossorigin: true` — browsers require it for font preloads.
- **Everything else** — image preloads, or any `src` that is already a URL (a scheme, a leading `/`, or an explicit `assets/` prefix) — is used as given. A plain relative path is depth-prefixed on nested pages; a path that already carries the depth prefix is left alone. For images pass the output of `{% image … output: 'path' %}`: it is mode-correct, already depth-prefixed, and picks the right size variant.

Preloads are worth it for resources the browser cannot see in the HTML — fonts and CSS background images above all, the first-viewport image, or a footer script on a very long page. Preloading a file that already has its own `<link>`/`<script>` tag in `<head>` gains nothing: the browser's lookahead parser finds that tag just as early.

**Options:**

- `src`: (String, required) The URL of the resource to preload, or — for scripts, styles and fonts — a path relative to the theme's `assets/` folder, resolved as described above.
- `as`: (String, required) The type of content (e.g., `"image"`, `"script"`, `"font"`, `"style"`).
- `type`: (String, optional) The MIME type (e.g., `"image/jpeg"`, `"font/woff2"`).
- `fetchpriority`: (String, optional) Priority hint: `"high"`, `"low"`, or `"auto"`.
- `media`: (String, optional) Media query for responsive preloading.
- `imagesrcset`: (String, optional) Srcset for responsive images.
- `imagesizes`: (String, optional) Sizes attribute for responsive images.
- `crossorigin`: (Boolean, optional) Whether to use CORS (required for fonts).

#### Enqueue Style

Registers a CSS file for loading. By default, styles are output in the header, but you can specify footer placement.

**Usage:**

```liquid
{% enqueue_style src: "filename.css" %}
{% enqueue_style src: "print.css", media: "print", location: "footer", priority: 90 %}
{% enqueue_style src: "critical.css", location: "header", priority: 10 %}
```

**Options:**

- `location`: (String, default: `"header"`) Where to render the stylesheet: `"header"` or `"footer"`
- `priority`: (Number, default: `50`) Loading order priority. Lower numbers load first (10 → 20 → 30 → 50 → 100)
- `media`: (String, default: `null`) The value for the `media` attribute (e.g., `"screen"`, `"print"`)
- `id`: (String, default: `null`) The value for the `id` attribute
- `theme`: (Boolean, default: `false`) Force resolution from theme `assets/` folder even when called from a widget template. Use for shared theme-level assets.

**Priority Examples:**

```liquid
{# Critical CSS - loads first #}
{% enqueue_style src: "critical.css", priority: 10 %}

{# Base styles #}
{% enqueue_style src: "base.css", priority: 20 %}

{# Widget styles - default priority #}
{% enqueue_style src: "slideshow.css", priority: 50 %}

{# Print styles - loads last #}
{% enqueue_style src: "print.css", location: "footer", priority: 90, media: "print" %}
```

#### Header Assets

Outputs all CSS and JS files marked for header, sorted by priority. Styles render first, then scripts, both sorted by priority.

**Usage:** Place this tag in your `layout.liquid` file, inside the `<head>` section.

```liquid
<head>
  {% seo %}
  {% fonts %}
  {% theme_settings %}
  {% asset src: "base.css" %}
  {% header_assets %}
</head>
```

**Rendering Order:**

1. Header styles sorted by priority (ascending)
2. Header scripts sorted by priority (ascending)

#### Footer Assets

Outputs all CSS and JS files marked for footer, sorted by priority. Styles render first, then scripts, both sorted by priority.

**Usage:** Place this tag in your `layout.liquid` file, traditionally just before the closing `</body>` tag.

```liquid
<body>
  <!-- content -->
  {% asset src: "scripts.js" %}
  {% footer_assets %}
</body>
```

**Rendering Order:**

1. Footer styles sorted by priority (ascending)
2. Footer scripts sorted by priority (ascending)

#### Priority System

The priority system allows you to control the exact loading order of assets:

- **Lower numbers = earlier loading** (10 loads before 20, which loads before 50)
- **Default priority: 50** (middle priority)
- **Common pattern:** Use increments of 10 (10, 20, 30, 40, 50, 60, 70, 80, 90, 100) to leave room for future insertions
- **Within same priority:** Assets maintain insertion order (stable sort)

**Example Priority Strategy:**

```liquid
{# Foundation/Critical - Priority 10 #}
{% enqueue_style src: "reset.css", priority: 10 %}
{% enqueue_script src: "analytics.js", location: "header", priority: 10 %}

{# Base Styles - Priority 20 #}
{% enqueue_style src: "base.css", priority: 20 %}

{# Components - Priority 30 #}
{% enqueue_style src: "components.css", priority: 30 %}
{% enqueue_script src: "components.js", priority: 30 %}

{# Widgets - Priority 40-50 #}
{% enqueue_style src: "slideshow.css", priority: 40 %}
{% enqueue_script src: "slideshow.js", priority: 40 %}

{# Theme Overrides - Priority 50 (default) #}
{% enqueue_style src: "overrides.css", priority: 50 %}

{# Non-critical/Print - Priority 90+ #}
{% enqueue_style src: "print.css", location: "footer", priority: 90, media: "print" %}
```

#### Asset Tag

Directly includes CSS, JavaScript, or image assets in your templates. Unlike `enqueue_*` tags, this tag outputs the asset immediately where it's placed.

**Usage:**

```liquid
{# Basic usage - CSS files #}
{% asset src: "base.css" %}
{% asset src: "overrides.css" %}

{# Basic usage - JavaScript files #}
{% asset src: "scripts.js" %}

{# Basic usage - Images #}
{% asset src: "logo.svg" %}
```

**Advanced Usage with Options:**

```liquid
{# JavaScript with defer attribute (opt-in) #}
{% asset src: "scripts.js", defer: true %}

{# JavaScript with async attribute (opt-in) #}
{% asset src: "vendor.js", async: true %}

{# JavaScript with both defer and async #}
{% asset src: "module.js", defer: true, async: true %}

{# CSS with media query #}
{% asset src: "print.css", media: "print" %}

{# CSS with ID attribute #}
{% asset src: "base.css", id: "theme-stylesheet" %}

{# External resource with crossorigin #}
{% asset src: "font.css", crossorigin: "anonymous" %}

{# Resource with integrity hash #}
{% asset src: "vendor.js", integrity: "sha384-..." %}
```

**Options:**

| Option        | Type    | Default | Description                                                              |
| :------------ | :------ | :------ | :----------------------------------------------------------------------- |
| `defer`       | Boolean | `false` | For JS files, adds the `defer` attribute (opt-in - only added if `true`) |
| `async`       | Boolean | `false` | For JS files, adds the `async` attribute (opt-in - only added if `true`) |
| `crossorigin` | String  | `null`  | For external resources, sets the `crossorigin` attribute                 |
| `integrity`   | String  | `null`  | Subresource Integrity hash for security (e.g., `"sha384-..."`)           |
| `media`       | String  | `null`  | For CSS files, specifies media query (e.g., `"print"`, `"screen"`)       |
| `id`          | String  | `null`  | Adds an `id` attribute to the generated tag                              |
| `alt`         | String  | `null`  | For images, the `alt` text; falls back to the media alt text, else `""`  |

**File Location:**

Assets are loaded from different directories based on where the tag is used:

- **Inside a widget template** (e.g., `widgets/slideshow/widget.liquid`): Loads from that widget's folder (`widgets/{widgetType}/`)
- **Inside layout or snippets**: Loads from the theme `assets/` folder

This means `{% asset src: "styles.css" %}` in the slideshow widget loads from `widgets/slideshow/styles.css`, while the same tag in `layout.liquid` loads from `assets/styles.css`.

**Output:**

- **CSS files** (`.css`): Outputs `<link rel="stylesheet">` tag
- **JavaScript files** (`.js`): Outputs `<script>` tag
- **Image files** (`.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`, `.svg`): Outputs `<img>` tag that always carries `alt` (the `alt` option, else the media alt text, else empty) and a title when available
- **Other file types**: Returns the asset URL as a string

**Asset Tag vs Enqueue Tags:**

| Feature          | `{% asset %}`               | `{% enqueue_* %}`                                 |
| :--------------- | :-------------------------- | :------------------------------------------------ |
| Output location  | Inline where placed         | Via `{% header_assets %}` / `{% footer_assets %}` |
| Deduplication    | No (outputs every time)     | Yes (same filename only loaded once)              |
| Priority control | No                          | Yes (`priority` option)                           |
| Best for         | Core theme assets in layout | Widget assets, shared libraries                   |

Use `{% asset %}` for essential theme assets that must load in a specific order (like `base.css`). Use `{% enqueue_* %}` for widget assets and shared libraries where deduplication matters.

#### Placeholder Image

Outputs a placeholder image for development and preview purposes. Theme authors can use the default core placeholder or provide a custom image from their theme's `assets/` folder.

**Basic Usage:**

```liquid
{# Default landscape placeholder as <img> tag #}
{% placeholder_image %}

{# Specific aspect ratio as <img> tag #}
{% placeholder_image aspect: 'landscape' %}
{% placeholder_image aspect: 'portrait' %}
{% placeholder_image aspect: 'square' %}

{# URL only for inline styles #}
{% placeholder_image output: 'url' %}
{% placeholder_image aspect: 'landscape', output: 'url' %}
{% placeholder_image aspect: 'square', output: 'url' %}

{# With options #}
{% placeholder_image aspect: 'landscape', class: 'hero-image', alt: 'Hero placeholder' %}
{% placeholder_image aspect: 'square', class: 'avatar', alt: 'Profile photo' %}

{# Custom theme placeholder from assets/ folder #}
{% placeholder_image src: 'my-placeholder.png' %}
{% placeholder_image src: 'my-placeholder.jpg', output: 'url' %}
```

**Aspect Ratios:**

- `landscape` (16:9, 1600x900) - default
- `portrait` (9:16, 900x1600)
- `square` (1:1, 1200x1200)

**Options (for `<img>` output):**

```liquid
{% placeholder_image src: 'custom.svg', alt: 'Add image here', class: 'placeholder', loading: 'lazy' %}
```

| Option    | Description                             |
| :-------- | :-------------------------------------- |
| `alt`     | Alt text (default: "Placeholder")       |
| `class`   | CSS class for the `<img>` tag           |
| `style`   | Inline `style` attribute                |
| `loading` | Loading attribute (`"lazy"`, etc.)      |
| `width`   | Width attribute                         |
| `height`  | Height attribute                        |

**Supported formats:** SVG, JPG, JPEG, PNG, GIF, WebP

## 6. Widgets

Widgets are reusable components that can be added to pages. Each widget lives in its own subdirectory containing a **schema file** (`schema.json`) and a **template file** (`widget.liquid`).

> For comprehensive guidance on building widgets, including design tokens, layout utilities, typography systems, component patterns, and best practices, see the [Widget Authoring Guide](theming-widgets.md).

### Widget File Structure

Each widget consists of two files in its own directory:

```
widgets/
└── basic-text/
    ├── schema.json     # Widget configuration schema
    └── widget.liquid   # Widget template (HTML, CSS, JS)
```

**Schema file (`schema.json`):**

```json
{
  "type": "basic-text",
  "displayName": "tTheme:basic_text.name",
  "settings": [
    {
      "type": "text",
      "id": "title",
      "label": "tTheme:basic_text.settings.title.label",
      "default": "Default Title"
    },
    {
      "type": "textarea",
      "id": "content",
      "label": "tTheme:basic_text.settings.content.label",
      "default": "Default content..."
    },
    {
      "type": "color",
      "id": "textColor",
      "label": "tTheme:basic_text.settings.textColor.label",
      "default": "#333333"
    }
  ]
}
```

> **Note:** The recommended convention is to use `tTheme:` for all user-facing strings (`displayName`, `label`, `description`, option labels) so schemas stay language-independent. For small one-off themes, direct strings are also supported at runtime, but those themes should still ship a minimal `locales/en.json`.

#### Schema Properties

Beyond `type`, `displayName`, `settings`, `blocks`, and `defaultBlocks`, widget schemas support additional top-level properties:

| Property | Type | Description |
|----------|------|-------------|
| `aliases` | `string[]` | Alternative names/keywords for the widget selector search |
| `maxBlocks` | `number` | Maximum number of blocks the widget can contain |
| `supportsTransparentHeader` | `boolean` | When `true`, the header becomes transparent when this widget is first on a page and the header's "Transparent on hero" setting is enabled |
| `collection` | `object` | Declares which collection a listing widget shows, and optionally which setting holds items per page: `{ "type": "news", "perPageSetting": "limit" }` |

**The `collection` declaration.** A widget that lists collection items names the
collection inside its template (`{% assign items = 'news' | collection %}`), which
nothing outside the render can read. Declaring it at the top of the schema is what
lets the editor and the engine know:

```json
{
  "type": "news-grid",
  "collection": { "type": "news" },
  "displayName": "News Grid"
}
```

Several things use it. Breadcrumbs finds an item's parent page by looking for
the page carrying a widget that lists that collection. And the editor shows a
**"Main {collection} page"** checkbox on such a widget — the `listing_anchor`
setting — which marks its page as that collection's home when more than one page
lists it. Only one page per collection can hold it; saving a page that claims it
clears it elsewhere.

**Pagination.** Add `perPageSetting` — the id of the widget's own number setting for how many items to show — and the editor also offers a **"Split into pages"** checkbox on that widget:

```json
"collection": { "type": "news", "perPageSetting": "limit" }
```

With it on, export writes the whole page once per slice (`news.html`, `news/page/2.html`, …; `page/2.html` for the homepage) and the setting becomes items per page. The template does not change how it asks for items — Widgetizer applies the offset and limit to that widget's `| collection` call. It only has to draw the pager from `pagination`, which exists solely in the splitting widget's context (and as `page.pagination` in the layout):

| field | meaning |
|---|---|
| `current` | page being shown, from 1 |
| `total` | number of pages (always 2 or more when present) |
| `perPage` | items per page |
| `totalItems` | items in the collection |
| `prevHref` / `nextHref` | links to the neighbouring pages, `null` at the ends |
| `pages` | every page as `{ number, href, current }` |

```liquid
{% if pagination %}
  <nav aria-label="Pagination">
    {% if pagination.prevHref %}<a href="{{ pagination.prevHref }}" rel="prev">Previous</a>{% endif %}
    {% for entry in pagination.pages %}
      {% if entry.current %}<span aria-current="page">{{ entry.number }}</span>{% else %}<a href="{{ entry.href }}">{{ entry.number }}</a>{% endif %}
    {% endfor %}
    {% if pagination.nextHref %}<a href="{{ pagination.nextHref }}" rel="next">Next</a>{% endif %}
  </nav>
{% endif %}
```

Every href is already depth- and Clean-URLs-aware. When the collection fits on one page there is no `pagination` and nothing extra is written. Arch keeps this markup in `snippets/pagination.liquid`, rendered by its three grids. See [Collections §5b](core-collections.md) for the rules the editor and server enforce.

Nothing needs declaring for a widget that does not list a collection.

**Template file (`widget.liquid`):**

```liquid
<section
  id="{{ widget.id }}"
  class="widget widget-basic-text widget-{{ widget.id }}"
  data-widget-id="{{ widget.id }}"
  data-widget-type="basic-text"
>
  <style>
    .widget-{{ widget.id }} {
      & .widget-content {
        color: {{ widget.settings.textColor }};
      }
    }
  </style>

  <div class="widget-container">
    <div class="widget-content">
      <h2 data-setting="title">{{ widget.settings.title }}</h2>
      <p data-setting="content">{{ widget.settings.content }}</p>
    </div>
  </div>
</section>
```

### Widget Features

- **Scoped Styling**: Use `.widget-{{ widget.id }}` for widget-specific CSS to avoid conflicts
- **Settings Access**: Access widget settings via `{{ widget.settings.settingId }}`
- **Theme Settings Access**: Access global theme settings via `{{ theme.group.settingId }}`
- **External Schema**: Configuration is defined in a separate `schema.json` file
- **Live Preview**: Add `data-setting` attributes to elements for instant text updates in the editor

### Available Template Variables (Widget Templates)

Within individual widget templates (`widgets/{name}/widget.liquid`), you have access to:

- `{{ widget.id }}`: Unique widget instance ID
- `{{ widget.type }}`: Widget type identifier
- `{{ widget.settings.* }}`: Widget-specific settings
- `{{ widget.blocks }}`: Widget's blocks (if applicable)
- `{{ widget.index }}`: 1-based index of the widget in the page (first widget = 1, second = 2, etc.). This is `null` for global widgets (header/footer) or when the index is not available.
- `{{ theme.* }}`: Global theme settings organized by group

- `{{ page.* }}` and `{{ project.* }}`: the page being rendered and the project, the same objects `layout.liquid` sees. A widget rendered without a page in context (a preview morph of a widget alone) gets no `page`, so guard anything that reads it.

#### Widget Index Example

The widget index can be useful for styling alternate widgets, creating numbered sections, or applying different styles based on position:

```liquid
<div class="widget widget--{{ widget.index | modulo: 2 }}" data-widget-index="{{ widget.index }}">
  {% if widget.index == 1 %}
    <h2>First Widget</h2>
  {% endif %}

  <div class="widget-number">{{ widget.index }}</div>
  <!-- Widget content -->
</div>
```

### Visitor-facing text

**A theme never hardcodes a string a visitor reads.** Put theme UI words in its `site` dictionary and read them with `t`. Where owners should be able to edit the wording, expose a setting with `defaultKey`; use a literal `default` alongside it only when the resolved initial value must be stored as content. Existing authored headings, descriptions and other saved text remain independently editable in each language.

```liquid
<!-- No: nobody can change this, in any language -->
<nav aria-label="Primary">

<!-- A setting whose schema uses defaultKey for its localized default -->
<nav aria-label="{{ widget.settings.nav_label }}">
```

Global widgets make this work by themselves: a header or footer is stored per language, so each language's copy carries its own text. A page widget's settings are per page, and pages are per language, so the same holds there.

#### Where they live

A theme's `locales/<lang>.json` has two halves, and the split is visible from the key:

- **Outside `site`** — `tTheme:` keys naming settings in the editor. The editor stays English, so only `en.json` needs them.
- **Inside `site`** — the words a visitor reads. These resolve in the language of the page being rendered.

```json
{
  "site": {
    "common": { "next": "Next", "previous": "Previous" },
    "slideshow": { "go_to_slide": "Go to slide {{ number }}" }
  },
  "header": { "settings": { "logoText": { "label": "Logo Text" } } }
}
```

A translation is a file with the `site` block alone — `locales/el.json` — and nothing else. Each language is merged over English, so a half-finished translation falls back word by word rather than leaving blanks.

The built-in widgets (`core-form` and friends) keep their own `site` block in `packages/core/src/widgets/locales/<lang>.json`, because they belong to no theme and have to read correctly inside one that ships no words at all. **A theme's word wins over the built-in one**, key by key and language by language, so redefining `site.core_form.submit` rewords the built-in form without touching core; anything a theme leaves alone falls back to it. `npm run validate:theme-locales` knows about that inheritance in both directions: a theme may use a `site.core_form.*` key it never wrote, and a key it rewords is not an orphan just because only core's templates ask for it.

#### Reading one: the `t` filter

```liquid
<button aria-label="{{ 'site.common.next' | t }}">
<span>{{ 'site.slideshow.go_to_slide' | t: number: forloop.index }}</span>
```

Keyword arguments fill `{{ name }}` placeholders in the string. A key nothing defines renders its last segment with underscores turned into spaces (`site.slideshow.go_to_slide` reads `go to slide`) rather than nothing, so a gap is visible without taking a control's label away.

#### A setting that starts in the page's language

`defaultKey` names a site string instead of a fixed `default`. The setting still behaves like any other — whatever the owner types is stored with their content, per language — but until they do, it reads in the language of the page:

```json
{ "type": "text", "id": "empty_text", "label": "tTheme:news_grid.settings.empty_text.label", "defaultKey": "site.news_grid.empty" }
```

Use it for words an owner might reasonably want to change. Screen-reader labels repeated across a dozen widgets are better left to the strings file alone.

**A cleared setting is a choice.** The resolved word fills the setting only when it has no stored value at all, so an owner who empties the field gets an empty one. If the template also guards the value, guard on `nil` rather than `blank` — `nil` means nothing reached it, `""` means the owner emptied it — or the wording comes straight back over their blank.

**`defaultKey` beside a literal `default` means something stronger:** the resolved word is written into the widget when it is added, because the value is one content must hold. Keep the two together only where something downstream reads the stored value — a form field's label is its submitted name, so it cannot be left to a suggestion. Everywhere else, `defaultKey` alone is what you want. A `defaultBlocks` entry names its words the same way, through a `defaultKeys` map, since one block schema cannot hold several starting labels:

```json
{ "type": "field", "settings": { "label": "Your name" }, "defaultKeys": { "label": "site.core_form.name_field" } }
```

#### Words a script builds

A script that creates controls in the browser runs long after the language is gone, so it cannot read a Liquid filter. The page hands the words down instead — Arch puts them on `<body>` as `data-t-*` attributes in `layout.liquid`, and `lightbox.js` reads them from `document.body.dataset`.

### The language switcher (`page.translations`)

`page.translations` is one entry per language the site actually publishes, in the project's language order. It is empty on a single-language site, so a switcher built on it disappears on its own. Each entry carries:

| Field | What it is |
| --- | --- |
| `language` | the language code (`el`) |
| `hreflang` | the same code in the case hreflang wants — use it for the link's `lang` attribute |
| `label` | the language's name in that language (`Ελληνικά`) — what a switcher shows |
| `href` | link to that language's version of this page, depth-aware and Clean-URLs-aware |
| `seoUrl` | the same page's absolute canonical address, for metadata rather than links; empty without a usable Site URL |
| `active` | true for the language being rendered |
| `fallback` | true when this language has no version of this page, so `href` points at its homepage |
| `noindex` | true when the destination (for a fallback, that homepage) asked not to be indexed; `{% seo %}` skips it, a switcher may ignore it |
| `dir` | `ltr` or `rtl` |

A switcher may link every entry, fallbacks included — landing someone on a language's homepage beats a dead end. Mark the active one with `aria-current`:

```liquid
{%- if translations and translations.size > 1 -%}
  <nav class="header-languages" aria-label="{{ label }}">
    <ul>
      {%- for entry in translations -%}
        <li>
          <a href="{{ entry.href }}" lang="{{ entry.hreflang }}"{% if entry.active %} aria-current="true"{% endif %}>
            {{ entry.label }}
          </a>
        </li>
      {%- endfor -%}
    </ul>
  </nav>
{%- endif -%}
```

`{% render %}` gets no parent scope, so a snippet like the one above must be passed what it needs: `{% render 'language-switcher', translations: page.translations, label: widget.settings.language_switcher_label %}`. Arch ships a variant as `snippets/language-switcher.liquid`: its `landmark` argument picks a bare `<ul>` (`false`, for the copy inside the mobile navigation) or a `<nav>` wrapping a `<details>` dropdown (`true`), and the header renders it twice.

The hreflang tags in `<head>` are built from the same array by `{% seo %}` — a theme does not emit them itself. Fallback and `noindex` entries are left out of the language alternates; `x-default` points at the default-language entry, even when that entry is a fallback to its homepage. None are emitted without a Site URL, on a `noindex` page, or on page 2+ of a paginated page.

### Global Widgets

Global widgets are special widgets that appear on every page of the website. Currently, the system supports two types: **header** and **footer**.

#### Header Widget (`widgets/global/header/`)

- Located in `widgets/global/header/` with `schema.json` and `widget.liquid`
- Typically includes site branding, navigation, and search
- Can reference menu systems via `{% render 'menu', menu: widget.settings.headerNavigation %}`
- Supports responsive navigation patterns
- Supports blocks — define block types in `schema.json` with a `blocks` array (e.g., announcement bars, top bar buttons)
- Supports transparent header overlay on hero widgets (controlled by `transparent_on_hero` and `transparent_logo` settings)
- Paired with `templates/global/header.json` for default configuration

#### Footer Widget (`widgets/global/footer/`)

- Located in `widgets/global/footer/` with `schema.json` and `widget.liquid`
- Usually contains copyright, credits, and additional navigation
- Often includes social links and contact information
- Supports blocks — define block types in `schema.json` with a `blocks` array (e.g., text rows, link rows)
- Paired with `templates/global/footer.json` for default configuration

**Important:** Header and footer are the only supported global widget types. Each global widget requires both a schema + template in `widgets/global/{name}/` and a corresponding JSON configuration in `templates/global/`. Global widgets support the full blocks system — block types, `maxBlocks`, `defaultBlocks`, and `blocksOrder`/`blocks` data — identical to page widgets.

### Shared Areas

A shared area is a named place in the layout that the site owner fills with ordinary widgets, shared by every page of one language. Declare areas in `theme.json` and print each in `layout.liquid`:

```json
"sharedAreas": [{ "id": "before_footer", "label": "tTheme:areas.before_footer" }]
```

```liquid
</main>
{{ shared_areas.before_footer | raw }}
{{ footer | raw }}
```

- The `id` (`^[a-z][a-z0-9_]*$`) is the area's lasting identity: content is saved under it. The `label` (a `tTheme:` key or plain text) can change freely. The list order is the editor's order.
- An empty area prints nothing, so any spacing or decoration must come from the widgets in it, not from markup around the output.
- Widgets in an area render with `widget.index` null (an area widget is never the page's first section, so it never takes the page's main heading) and `widget.area` set to the area id. They see the current page's `page`, menus and links like any widget.
- Areas cannot hold `core-form`, and a listing widget there cannot be the collection's main listing or split into pages.
- Optional starting content goes in `templates/global/areas/<id>.json` as `{ "widgets": {…}, "widgetsOrder": […] }`; a preset can supply its own. It is copied when a site is created, and a theme update adds it only where a site has no content for that area yet, so an area the owner emptied stays empty.
- Removing an area from a theme stops showing it; sites keep its content, and it reappears if the same id is declared again.

Arch declares `before_footer`, placed between the page content and the footer, with no starting content. See [Shared areas](domain/entities/shared-area.md) for the full behavior.

## 7. Widget Blocks System

Blocks are sub-components that can be dynamically added to widgets, providing flexible content management within individual widgets. They allow users to build complex layouts by combining different block types within a single widget container.

> **Note:** Blocks are available for both **page widgets** and **global widgets** (header/footer). The schema definitions, data structure, rendering patterns, and editor UI described in this section apply equally to both types.

### How Blocks Work

- **Dynamic Addition**: Users can add multiple blocks of different types to a widget
- **Reorderable**: Blocks can be reordered through drag-and-drop
- **Individual Settings**: Each block has its own configuration settings
- **Schema-Driven**: Block types are defined in the widget's schema

### Block Structure in Widget Templates

```liquid
<!-- Render all blocks in a widget -->
{% if widget.blocks != blank %}
  <div class="widget__blocks">
    {% for block in widget.blocks %}
      <div class="widget__block widget__block--{{ block.type }}" data-block-id="{{ block.id }}">
        {% if block.type == 'heading' %}
          <h3>{{ block.settings.headingText }}</h3>
        {% elsif block.type == 'text' %}
          <p>{{ block.settings.text }}</p>
        {% elsif block.type == 'button' %}
          <a href="{{ block.settings.link.href }}" class="button"
             {% if block.settings.link.target == '_blank' %}target="_blank" rel="noopener"{% endif %}>
            {{ block.settings.link.text | default: 'Click Me' }}
          </a>
        {% endif %}
      </div>
    {% endfor %}
  </div>
{% endif %}
```

> **Note:** A `link`-type setting stores an **object**, not a string — read `link.href`, `link.text`, and `link.target` (see [Link settings](#link-settings)). Do not write `{{ block.settings.link | default: '#' }}`; that would print the object.

### Defining Blocks in Widget Schema

Blocks are defined in the widget's JSON schema using the `"blocks"` array:

```json
{
  "type": "content-widget",
  "displayName": "tTheme:content_widget.name",
  "settings": [
    // Widget settings here
  ],
  "blocks": [
    {
      "type": "heading",
      "displayName": "tTheme:content_widget.blocks.heading.name",
      "settings": [
        {
          "type": "text",
          "id": "headingText",
          "label": "tTheme:content_widget.blocks.heading.settings.headingText.label",
          "default": "Your Heading"
        },
        {
          "type": "select",
          "id": "headingLevel",
          "label": "tTheme:content_widget.blocks.heading.settings.headingLevel.label",
          "default": "h2",
          "options": [
            { "value": "h1", "label": "tTheme:content_widget.blocks.heading.settings.headingLevel.options.h1" },
            { "value": "h2", "label": "tTheme:content_widget.blocks.heading.settings.headingLevel.options.h2" },
            { "value": "h3", "label": "tTheme:content_widget.blocks.heading.settings.headingLevel.options.h3" }
          ]
        }
      ]
    },
    {
      "type": "text",
      "displayName": "tTheme:content_widget.blocks.text.name",
      "settings": [
        {
          "type": "textarea",
          "id": "text",
          "label": "tTheme:content_widget.blocks.text.settings.text.label",
          "default": "Add your text here..."
        }
      ]
    },
    {
      "type": "button",
      "displayName": "tTheme:content_widget.blocks.button.name",
      "settings": [
        {
          "type": "link",
          "id": "link",
          "label": "tTheme:content_widget.blocks.button.settings.link.label"
        }
      ]
    }
  ]
}
```

### Block Data Structure

Blocks are stored in the widget data as:

```javascript
{
  "blocks": {
    "block_1234567890": {
      "type": "heading",
      "settings": {
        "headingText": "Welcome",
        "headingLevel": "h2"
      }
    },
    "block_9876543210": {
      "type": "text",
      "settings": {
        "text": "This is some example text content."
      }
    }
  },
  "blocksOrder": ["block_1234567890", "block_9876543210"]
}
```

### Advanced Block Rendering

For more complex block rendering, you can use conditional logic and include additional styling:

```liquid
{% if widget.blocks != blank %}
  <div class="widget__blocks">
    {% for block in widget.blocks %}
      <div
        class="widget__block widget__block--{{ block.type }}"
        data-block-id="{{ block.id }}"
        data-block-type="{{ block.type }}"
      >
        {% case block.type %}
          {% when 'heading' %}
            {% assign heading_tag = block.settings.headingLevel | default: 'h2' %}
            <{{ heading_tag }} class="block-heading">
              {{ block.settings.headingText | default: 'Default Heading' }}
            </{{ heading_tag }}>

          {% when 'text' %}
            <div class="block-text">
              {{ block.settings.text | default: 'Add your text content...' }}
            </div>

          {% when 'image' %}
            {% if block.settings.image != blank %}
              {% image src: block.settings.image, size: 'medium', class: 'block-image' %}
            {% endif %}

          {% when 'button' %}
            <a
              href="{{ block.settings.link.href }}"
              class="button button--{{ block.settings.style | default: 'primary' }}"
              {% if block.settings.link.target == '_blank' %}target="_blank" rel="noopener"{% endif %}
            >
              {{ block.settings.link.text | default: 'Button' }}
            </a>

          {% else %}
            <div class="block-unknown">
              <em>Unknown block type: {{ block.type }}</em>
            </div>
        {% endcase %}
      </div>
    {% endfor %}
  </div>
{% else %}
  <div class="widget__blocks-empty">
    <p><em>No blocks added yet. Add some content blocks to get started.</em></p>
  </div>
{% endif %}
```

### Block Styling Best Practices

Use scoped CSS with widget IDs to style blocks without conflicts:

```css
/* Widget-specific block styling */
#{{ widget.id }} .widget__blocks {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

#{{ widget.id }} .widget__block--heading h1,
#{{ widget.id }} .widget__block--heading h2,
#{{ widget.id }} .widget__block--heading h3 {
  margin: 0;
  color: {{ widget.settings.headingColor | default: '#333' }};
}

#{{ widget.id }} .widget__block--text {
  line-height: 1.6;
  color: {{ widget.settings.textColor | default: '#666' }};
}

#{{ widget.id }} .widget__block--button .button {
  display: inline-block;
  padding: 0.75rem 1.5rem;
  background: {{ widget.settings.buttonColor | default: '#007bff' }};
  color: white;
  text-decoration: none;
  border-radius: 4px;
  transition: background-color 0.2s;
}

#{{ widget.id }} .widget__block--button .button:hover {
  background: {{ widget.settings.buttonHoverColor | default: '#0056b3' }};
}
```

### Common Block Types

**Heading Block**

- Single-line text input for heading text
- Dropdown for heading level (H1-H6)
- Optional styling options

**Text Block**

- Textarea for paragraph content
- Optional formatting options
- Rich text support (if implemented)

**Image Block**

- Image picker
- Alt text input
- Size and alignment options

**Button Block**

- Link picker (`link` setting — internal pages, collection items, or external URLs); the link object carries its own `text` and `target`
- Style options (primary, secondary, etc.)

## 8. Templates

Templates define the structure and default content for different page types, organizing widgets into pre-defined layouts.

### Page Templates (`templates/*.json`)

Page templates define widget arrangements and default content for different types of pages:

```json
{
  "name": "Basic Page",
  "slug": "index",
  "widgets": {
    "introduction": {
      "type": "basic-text",
      "settings": {
        "title": "Welcome",
        "content": "Welcome to my website!"
      }
    }
  },
  "widgetsOrder": ["introduction"]
}
```

This example assumes a supplied `basic-text` widget with `title` and `content` settings. Page widgets are an object keyed by instance ID, and `widgetsOrder` determines rendering order. Global header/footer instances belong in `templates/global/`, not in this page's widget list. Scaffolding creates project identities; templates are starting content, not live parents of existing pages.

### Global Templates (`templates/global/*.json`)

Global templates define default instances of global widgets that appear on every page:

```json
{
  "type": "header",
  "settings": {
    "headerTitle": "Default Site Title",
    "headerNavigation": "main-nav"
  }
}
```

Global templates can also include default blocks (when the widget schema defines block types):

```json
{
  "type": "header",
  "settings": {
    "headerTitle": "Default Site Title",
    "headerNavigation": "main-nav"
  },
  "blocks": {
    "block-1": { "type": "announcement", "settings": { "text": "Free shipping on orders over $50" } }
  },
  "blocksOrder": ["block-1"]
}
```

## 9. Navigation Menus

Menus are defined as JSON files in the `/menus/` directory. The theme's menu renderer determines how much nesting is displayed; the current core snippet renders three levels, separately from backend menu depth/item limits.

### Menu Structure (`menus/main-nav.json`)

Menu items target one of three things: a custom URL (`link` string), a page (stable `pageUuid`), or a collection-item page (stable `collectionItemUuid` + `collectionType`). Stable refs follow renames and clear automatically when the target is deleted; custom URLs are sanitized at render time.

```json
{
  "name": "Main Navigation",
  "description": "Primary navigation menu",
  "items": [
    {
      "label": "Home",
      "link": "/",
      "items": []
    },
    {
      "label": "About",
      "pageUuid": "a1b2c3d4-...",
      "items": [
        {
          "label": "Our Story",
          "pageUuid": "e5f6a7b8-...",
          "items": []
        }
      ]
    },
    {
      "label": "Spring Sale",
      "collectionItemUuid": "c9d0e1f2-...",
      "collectionType": "news",
      "items": []
    }
  ]
}
```

At render time each item resolves to an emitted `link` (depth-aware, prefixed for item pages; `.html` file name or — when the project's Clean URLs setting is on — the extensionless address, with home as `./` / `../`) plus an un-prefixed `.html` `canonicalPath` used for active-state matching (see `resolveMenuItemLinks` in `packages/render-engine/src/menuResolver.js`). The menu snippet reads `item.link` — authors do not handle `pageUuid`/`collectionItemUuid` directly.

### Rendering Menus

Use the `{% render 'menu' %}` tag with custom CSS classes to render navigation menus:

```liquid
{% render 'menu',
    menu: widget.settings.headerNavigation,
    class_nav: 'site-header__nav',
    class_list: 'site-header__nav-list',
    class_item: 'site-header__nav-item',
    class_link: 'site-header__nav-link',
    class_submenu: 'site-header__nav-submenu',
    class_has_submenu: 'site-header__nav-item--has-submenu'
%}
```

### Menu Snippet Parameters

- `menu`: The menu object containing the items array
- `class_nav`: CSS classes for the `<nav>` element
- `aria_label`: Accessible label for the navigation
- `skip_nav`: Set to `true` when the caller already supplies the `<nav>` wrapper
- `class_list`: CSS classes for `<ul>` elements
- `class_item`: CSS classes for `<li>` elements
- `class_link`: CSS classes for `<a>` elements
- `class_submenu`: CSS classes for submenu `<ul>` elements
- `class_has_submenu`: CSS classes for items that have child items, allowing you to style dropdown indicators and submenu behaviors.

The menu snippet automatically adds the `class_has_submenu` class to items that have child items, allowing you to style dropdown indicators and submenu behaviors.

The core snippet currently renders three item levels. Supporting deeper menu data requires a theme-specific renderer; backend menu limits are a separate constraint.

### Link settings

A `link`-type setting stores an **object**, not a string. The resolved shape carries:

- `href` — the resolved URL (internal page slug, collection-item path, or custom URL)
- `text` — the link label
- `target` — `"_self"` or `"_blank"`

Internally a link can hold a stable ref (`pageUuid`, or `collectionItemUuid` + `collectionType`) so it follows renames and clears when its target is deleted. The render engine resolves it to an `href` in the right shape (depth, Clean URLs, the page's language) before the template runs (`resolveLinkValue` in `packages/render-engine/src/renderEngine.js`); the editor does the same for its own display (`resolveStoredLink` in `packages/editor-ui/src/utils/linkValueResolver.js`). `link`, `menu` and `richtext` settings declared in `theme.json`'s global settings are references too, resolved, duplicated and cleaned up exactly like widget settings (`resolveThemeSettingReferences`), so `{{ theme.footer.cta_link.href }}` works. In templates, read the resolved object:

```liquid
{% assign link = block.settings.link %}
{% if link.href %}
  <a href="{{ link.href }}"{% if link.target == '_blank' %} target="_blank" rel="noopener"{% endif %}>
    {{ link.text }}
  </a>
{% endif %}
```

## 10. Assets Management

### CSS Files

- `base.css`: Core theme styles (design tokens, utility classes, component styles)
- Shared CSS files for complex widgets (e.g., `slideshow.css`)
- Loaded via `{% asset src: "filename.css" %}` or `{% enqueue_style src: "filename.css" %}`
- Use `{% header_assets %}` or `{% footer_assets %}` to render enqueued styles

### JavaScript Files

- `scripts.js`: Main theme scripts
- Shared JS files for complex widgets (e.g., `slideshow.js`)
- Loaded via `{% asset src: "filename.js" %}` or `{% enqueue_script src: "filename.js" %}`
- Use `{% header_assets %}` or `{% footer_assets %}` to render enqueued scripts

### Widget Styles & Scripts

Widget-specific CSS and JavaScript are typically **inline** within the `widget.liquid` file:

```liquid
<section id="{{ widget.id }}" class="widget widget-{{ widget.id }}">
  <style>
    .widget-{{ widget.id }} {
      /* Scoped styles using CSS nesting */
    }
  </style>

  <!-- Widget HTML -->

  <script>
    (function() {
      const widget = document.getElementById('{{ widget.id }}');
      // Scoped JavaScript
    })();
  </script>
</section>
```

#### Carousel Layout

Card-based widgets (e.g., `card-grid`, `icon-card-grid`) can offer a carousel layout option alongside the default grid. This is implemented using a `select` setting in the widget's `schema.json`:

```json
{
  "type": "select",
  "id": "layout",
  "label": "tTheme:my_widget.settings.layout.label",
  "default": "grid",
  "options": [
    { "value": "grid", "label": "tTheme:my_widget.settings.layout.options.grid" },
    { "value": "carousel", "label": "tTheme:my_widget.settings.layout.options.carousel" }
  ]
}
```

The widget template conditionally renders carousel markup (navigation buttons, a `.carousel-track` container, and `.carousel-item` wrappers) when `widget.settings.layout == 'carousel'`. The carousel behavior is powered by `carousel.js` in the theme's `assets/` directory, which is conditionally enqueued by each widget that supports the carousel layout:

```liquid
{% if widget.settings.layout == 'carousel' %}
  {% enqueue_script src: "carousel.js", defer: true, location: "footer", priority: 40, theme: true %}
{% endif %}
```

The `theme: true` option tells the enqueue system to resolve the asset from the theme `assets/` folder rather than the widget's own folder. This is the correct approach for shared theme-level assets used across multiple widgets — `carousel.js` is only loaded when at least one carousel widget is present on the page, and the enqueue system deduplicates it automatically if multiple carousel widgets appear on the same page.

For widget-specific assets (scripts/styles that belong to a single widget), place them directly in the widget's folder, use unique widget-prefixed filenames, and enqueue without `theme: true`:

```liquid
{% enqueue_style src: "slideshow.css", priority: 30 %}
{% enqueue_script src: "slideshow.js", priority: 30, defer: true %}
```

These will be automatically rendered by `{% header_assets %}` (for styles) and `{% footer_assets %}` (for scripts) in your layout template, sorted by priority. When `enqueue_*` is called from a widget template without `theme: true`, assets are loaded from that widget's folder. When called with `theme: true` or from `layout.liquid`/snippets, assets are loaded from the theme `assets/` folder.

### Assets During Export

When a project is exported to static HTML, theme `assets/` are copied with their subfolders preserved, enqueued widget `.css`/`.js` files are intentionally **flattened** into the output `assets/` folder, and only images in active use are copied (with public size variants under `assets/images/`; `thumb` variants are skipped). Widget asset subfolders are unsupported. Keep widget CSS/JS directly in the widget folder and use widget-prefixed filenames (e.g., `slideshow.css`, not `styles.css`) that do not conflict with other widgets or shared theme assets.

> See [Export](core-export.md) for the full export pipeline, image-variant delivery rules, and path-rewriting details.

## 11. Theme Locales

Theme locale files provide the translated strings for all theme-owned `tTheme:` prefixed keys used in theme widget schemas and global settings. They live in the `locales/` directory at the theme root. The same files also carry the visitor `site` block — see [Visitor-facing text](#visitor-facing-text).

Core widget translations are owned separately by the app in `packages/core/src/widgets/locales/`. When a project is created, the theme's `locales/` directory is copied into the project. At runtime, the server merges the shared core locale data with the active project's copied theme locale data before returning it to the editor.

### File Format

Each locale file (e.g., `locales/en.json`) is a nested JSON object. The dot-separated key path in a `tTheme:` reference maps directly to the nested structure:

```json
{
  "basic_text": {
    "name": "Basic Text",
    "settings": {
      "title": { "label": "Heading" },
      "content": { "label": "Content" },
      "textColor": { "label": "Text Color" }
    }
  },
  "carousel": {
    "name": "Carousel",
    "settings": {
      "title": { "label": "Title" },
      "color_scheme": {
        "label": "Color Scheme",
        "options": {
          "standard": "Standard",
          "standard_accent": "Standard Accent",
          "highlight": "Highlight",
          "highlight_accent": "Highlight Accent"
        }
      }
    },
    "blocks": {
      "slide": {
        "name": "Slide",
        "settings": {
          "image": { "label": "Image" },
          "caption": { "label": "Caption" }
        }
      }
    }
  },
  "global": {
    "colors": {
      "name": "Colors",
      "settings": {
        "bg_primary": { "label": "Primary Background" },
        "accent": { "label": "Accent Color" }
      }
    }
  }
}
```

### Key Convention

| Schema field | Key pattern | Example |
|---|---|---|
| Widget `displayName` | `{widget_type}.name` | `tTheme:basic_text.name` |
| Setting `label` | `{widget_type}.settings.{setting_id}.label` | `tTheme:basic_text.settings.title.label` |
| Setting `description` | `{widget_type}.settings.{setting_id}.description` | `tTheme:basic_text.settings.title.description` |
| Option `label` | `{widget_type}.settings.{setting_id}.options.{value}` | `tTheme:carousel.settings.color_scheme.options.standard` |
| Block `displayName` | `{widget_type}.blocks.{block_type}.name` | `tTheme:carousel.blocks.slide.name` |
| Block setting `label` | `{widget_type}.blocks.{block_type}.settings.{setting_id}.label` | `tTheme:carousel.blocks.slide.settings.image.label` |
| Global setting `label` | `global.{group}.settings.{setting_id}.label` | `tTheme:global.colors.settings.accent.label` |
| Global group name | `global.{group}.name` | `tTheme:global.colors.name` |

Widget types with hyphens are converted to underscores in keys: `bento-grid` becomes `bento_grid`.

### How Translations Work

1. Schemas reference locale keys using the `tTheme:` prefix (e.g., `"label": "tTheme:carousel.settings.title.label"`).
2. The frontend `useThemeLocale` hook provides a `tTheme()` resolver that looks up the key path in the merged core+project locale payload for the active project and returns the translated string.
3. If a key is missing from the locale file, the raw key path is shown as a fallback, making missing translations easy to spot.

### Direct Strings for Small Themes

- Runtime behavior is permissive: schema values that do **not** start with `tTheme:` are returned as-is.
- This means a small client theme can use direct strings like `"label": "Title"` instead of locale keys.
- The recommended authoring standard is still `tTheme:` + `locales/en.json`, especially for reusable or versioned themes.
- Even direct-string themes should include `locales/en.json` for the authoring baseline and repository locale checks, including `global.<group>.name` for each global setting group. ZIP upload does not enforce this file's presence.

### Project Ownership and Updates

- Theme locale files are part of the project's copied theme package, just like `widgets/` and `theme.json`.
- Editing locale files in `data/themes/<theme>/` affects new project creation and the source used by Apply Theme Update, but it does not change already-created projects by itself.
- Existing projects receive locale changes only when their copied `locales/` folder is replaced through a theme update.

### Validation

Run `npm run validate:theme-locales` to validate theme locale files (all themes under `themes/`, or one: `node scripts/validate-theme-locales.js arch`). The validator performs three checks:

1. Every theme-owned `tTheme:` key referenced in theme widget schemas and `theme.json` exists in the theme's `en.json`
2. The theme's `en.json` contains no orphaned theme-owned keys that aren't referenced by any theme schema
3. Shared core-widget locales are validated separately against `packages/core/src/widgets/`

It also checks `site.*` keys: a key asked for by `| t` or `defaultKey` that neither the theme's `en.json` nor core defines is an error; a `site` key nothing asks for, and another language missing or adding `site` keys against `en.json`, are warnings. Editor keys are only compared in another language when that file carries any.

## 12. Advanced Features

### Scroll Reveal Animations

The Arch theme includes a scroll reveal animation system that animates elements as they enter the viewport. This system respects user preferences for reduced motion and can be toggled on/off via theme settings.

#### How It Works

1. **CSS Classes**: Elements with the `.reveal` class start hidden (`opacity: 0`) and become visible when the `.revealed` class is added
2. **JavaScript Observer**: The `reveal.js` script uses Intersection Observer to detect when elements enter the viewport
3. **Theme Setting**: Users can enable/disable animations via the "Enable scroll reveal animations" setting in Theme Settings > Animations

#### Available Animation Classes

Add these classes to elements you want to animate:

| Class           | Effect                                    |
| :-------------- | :---------------------------------------- |
| `.reveal`       | Base class (required) - fades in          |
| `.reveal-up`    | Slides up while fading in                 |
| `.reveal-down`  | Slides down while fading in               |
| `.reveal-left`  | Slides from right to left while fading in |
| `.reveal-right` | Slides from left to right while fading in |
| `.reveal-scale` | Scales up from 95% while fading in        |
| `.reveal-fade`  | Simple fade in (no transform)             |

#### Stagger Delays

Use the `--reveal-delay` CSS variable to create staggered animations:

```liquid
{% for blockId in widget.blocksOrder %}
  {% assign block = widget.blocks[blockId] %}
  <div class="item reveal reveal-up" style="--reveal-delay: {{ forloop.index0 }}">
    {{ block.settings.text }}
  </div>
{% endfor %}
```

Each increment of `--reveal-delay` adds 0.1s to the animation delay.

#### Implementation in layout.liquid

The animation system requires two parts in `layout.liquid`:

**1. CSS Override (in `<head>`)** - When animations are disabled, ensure elements remain visible:

```liquid
{% unless theme.layout.enable_reveal_animations %}
  <style>.reveal { opacity: 1 !important; transform: none !important; }</style>
{% endunless %}
```

**2. Script Loading (in footer)** - Only load the animation script when enabled:

```liquid
{% if theme.layout.enable_reveal_animations %}
  {% enqueue_script src: "reveal.js", priority: 50, defer: true %}
{% endif %}
```

#### Theme Setting Definition

Add this to your `theme.json` under `settings.global`:

```json
"layout": [
  {
    "type": "header",
    "id": "layout_header",
    "label": "tTheme:global.layout.settings.layout_header.label"
  },
  {
    "type": "checkbox",
    "id": "enable_reveal_animations",
    "label": "tTheme:global.layout.settings.enable_reveal_animations.label",
    "default": true,
    "description": "tTheme:global.layout.settings.enable_reveal_animations.description"
  }
]
```

#### Accessibility

The animation system automatically respects the user's `prefers-reduced-motion` preference:

- **CSS**: Media query sets `.reveal` elements to visible with no transitions
- **JavaScript**: Immediately adds `.revealed` class to all elements without animation

### Transparent Header

The header can overlay hero-type widgets with a transparent background, creating an immersive full-bleed look.

#### How It Works

1. **Header setting**: The header schema includes a `transparent_on_hero` checkbox. When enabled, the system checks each page's first widget.
2. **Widget opt-in**: Widgets declare support by adding `"supportsTransparentHeader": true` to their `schema.json`. Only widgets with this flag will trigger the transparent header.
3. **Body class injection**: The backend (`previewController.js` for editor, `exportController.js` for export) reads the first widget's schema. If it supports transparent header, a `transparent-header` class is added to `<body>`.
4. **CSS handles the rest**: Rules in `base.css` position the header absolutely/fixed over the first widget, using highlight color scheme variables for text/button colors without a background.

#### Transparent Logo

A `transparent_logo` image setting in the header allows uploading an alternate (typically light) logo. CSS toggles between `.header-logo-default` and `.header-logo-transparent` based on the header state.

#### Sticky + Transparent Interaction

When both sticky header and transparent header are enabled:
- The header starts fixed and transparent (no background, highlight scheme colors)
- On scroll past ~10px, `header-scrolled` is added and the header transitions to its normal solid appearance
- `scripts.js` manages the `--header-sticky-offset` CSS variable for proper spacing

#### Editor Preview

The editor handles transparent header changes live without requiring a full page reload:
- Toggling `transparent_on_hero` sends an `UPDATE_BODY_CLASS` message to the preview iframe
- The preview runtime toggles the `transparent-header` class on `<body>` and syncs `header-scrolled` state

### Responsive Design

Use CSS custom properties from global settings for consistent theming:

```css
.my-component {
  color: var(--colors-text);
  font-family: var(--typography-body_font-family);
  background: var(--colors-background);
}
```

Alternatively, access theme settings directly in your Liquid templates:

```liquid
<div style="
  background-color: var(--bg-primary);
  font-size: {{ theme.typography.body_font_size }}px;
  {% if theme.layout.site_width == 'wide' %}max-width: 1400px;{% endif %}
">
  Content here
</div>
```

### Dynamic Body Classes

The `{{ body_class }}` variable provides contextual CSS classes. Page slugs are prefixed with `page-` to avoid collisions with theme class names (e.g., `page-about`, `page-services`).

- `page-{slug}` class for the current page
- Additional classes based on settings (e.g., `transparent-header`)

### Active Menu Items

The core `menu.liquid` snippet automatically adds an `is-active` class to `<li>` elements whose link matches the current page, and sets `aria-current="page"` on the corresponding `<a>`. Theme authors can style `.is-active` to highlight the current page in navigation menus.

### SEO Integration

The `{% seo %}` tag automatically handles:

- Page titles and descriptions
- Open Graph tags
- Twitter Card meta tags
- Canonical URLs
- Structured data (JSON-LD) — website, identity, web page, breadcrumbs, and item nodes for collection types with a `structuredData` block; needs the project's Site URL. See [Site Exporting](core-export.md#structured-data-json-ld) and [Collections §5c](core-collections.md).

### Font Management

Automatic font loading and optimization:

- `{% fonts %}`: Single tag that outputs both font preconnect links and stylesheet. Handles all font loading automatically.
- Support for Google Fonts and Bunny Fonts (GDPR-compliant alternative)
- Privacy-friendly font delivery can be enabled via theme settings (a `use_bunny_fonts` checkbox; `{% fonts %}` finds it by id in whichever settings group the theme puts it — Arch keeps it under `advanced`)
- Automatically generates optimized font URLs with only the weights being used
- `font_picker` settings in any global group are loaded, but only when their `stack` matches an entry in the shared catalogue (`packages/core/src/config/fonts.json`) exactly
- **Smart Bold Loading**: When body font weight is 400 (normal), automatically loads an appropriate bold weight (700/600/500) to prevent browser faux-bold rendering for `<strong>`, `<b>`, and bold UI elements. `{% theme_settings %}` names that weight in a `--<group>-body_font_bold-weight` CSS variable you can use in your CSS.

**Example:**

```liquid
<!-- In layout.liquid -->
{% fonts %}

<!-- In your CSS (body_font in the typography group) -->
strong, b {
  font-weight: var(--typography-body_font_bold-weight, 700);
}
```

### Advanced Settings

For advanced users who need to inject custom CSS or JavaScript, the theme system provides three special settings, conventionally in the `advanced` group (the app finds them by id in any group):

- **Custom CSS** (`custom_css`): Add custom CSS that will be wrapped in a `<style>` tag
- **Custom Head Scripts** (`custom_head_scripts`): Add raw HTML/JavaScript for the `<head>` section (e.g., Google Analytics)
- **Custom Footer Scripts** (`custom_footer_scripts`): Add raw HTML/JavaScript before the closing `</body>` tag

#### Usage in layout.liquid

Theme authors can add these tags anywhere in their `layout.liquid` template:

```liquid
<head>
  <!-- ... other head content ... -->
  {% theme_settings %}
  {% custom_css %}              <!-- Outputs custom CSS in <style> tag -->
  {% custom_head_scripts %}     <!-- Outputs raw HTML (e.g., Google Analytics) -->
</head>
<body>
  <!-- ... page content ... -->
  {% custom_footer_scripts %}   <!-- Outputs raw HTML before </body> -->
</body>
```

#### Example: Google Analytics

Users can paste their Google Analytics code into the "Custom Head Scripts" setting:

```html
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=GA_MEASUREMENT_ID"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag() {
    dataLayer.push(arguments);
  }
  gtag("js", new Date());
  gtag("config", "GA_MEASUREMENT_ID");
</script>
```

The `{% custom_head_scripts %}` tag will output this code exactly as entered.

#### Example: Custom CSS

Users can add custom CSS that overrides or extends theme styles:

```css
/* Custom button styling */
.btn-custom {
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  border-radius: 50px;
  padding: 12px 30px;
}

/* Hide specific elements */
.hide-on-mobile {
  display: none;
}

@media (min-width: 768px) {
  .hide-on-mobile {
    display: block;
  }
}
```

The `{% custom_css %}` tag will wrap this in a `<style id="custom-theme-css">` tag.

#### Security Considerations

**Important:** These settings accept raw HTML, CSS, and JavaScript without sanitization. This provides maximum flexibility but requires careful use:

- Only paste code from trusted sources
- Verify the integrity of third-party scripts before adding them
- Regularly audit custom code to ensure it hasn't been modified
- Be aware that malicious code can steal user data, perform unauthorized actions, or compromise site security

For detailed security information, see the [Platform Security](core-security.md) documentation.

#### Theme Author Implementation

To enable these features in your theme, add the `advanced` settings group to your `theme.json`:

```json
{
  "settings": {
    "global": {
      "advanced": [
        {
          "type": "header",
          "id": "advanced_header",
          "label": "tTheme:global.advanced.settings.advanced_header.label"
        },
        {
          "type": "code",
          "id": "custom_css",
          "label": "tTheme:global.advanced.settings.custom_css.label",
          "description": "tTheme:global.advanced.settings.custom_css.description",
          "language": "css",
          "rows": 12,
          "default": ""
        },
        {
          "type": "code",
          "id": "custom_head_scripts",
          "label": "tTheme:global.advanced.settings.custom_head_scripts.label",
          "description": "tTheme:global.advanced.settings.custom_head_scripts.description",
          "language": "html",
          "rows": 12,
          "default": ""
        },
        {
          "type": "code",
          "id": "custom_footer_scripts",
          "label": "tTheme:global.advanced.settings.custom_footer_scripts.label",
          "description": "tTheme:global.advanced.settings.custom_footer_scripts.description",
          "language": "html",
          "rows": 12,
          "default": ""
        }
      ]
    }
  }
}
```

Then add the corresponding tags in your `layout.liquid` where you want the content to appear.

## 13. Theme Presets

Presets are named variants of a theme that can override **settings** (colors, fonts, etc.) and/or **demo content** (templates, menus, global widgets) while sharing the same theme codebase (layout, widgets, assets, snippets). Users pick a preset when creating a project; once created, the project is independent from the preset.

An optional `presets/` directory at the theme root holds a `presets.json` registry plus one folder per preset. Each preset folder may contain a `preset.json` (a flat `setting_id → value` override map applied over `theme.json` defaults), an optional `screenshot.webp`, optional `templates/` and `menus/` that fully replace the root ones, and optional `collections/` item data seeded into the new project. Content resolves with a per-preset → root fallback chain (`templates/`, `menus/`, `preset.json`, `screenshot.webp`). Starter images ship either in `presets/<id>/media/` or in a theme-root `preset-media/<id>/` pool (images plus a `manifest.json`) and are registered in the new project's media library. The registry's `default` preset falls through to the root `templates/`/`menus/`/`theme.json` (no `presets/default/` directory needed), and themes without a `presets/` directory work unchanged.

```
presets/
  presets.json              # Registry: default + [{ id, name, description }]
  financial/
    preset.json             # Settings overrides (colors, fonts)
    screenshot.webp          # Preview shown in the preset selector (720x900, 4:5 portrait)
    templates/              # Full custom page templates (+ global/)
    menus/                  # Custom navigation
```

When a user picks a theme with presets during project creation, a card grid of preset screenshots/names/descriptions appears below the theme dropdown, with the default pre-selected. The `presets/` and `preset-media/` directories are never copied into projects.

> For the registry/preset file formats, the resolution algorithm, and the project-creation seeding flow, see [Theme Presets](theme-presets.md), [Theme Preset File Format](theme-preset-file-format.md), and [Project Management](core-projects.md).

## 14. Theme Development Workflow

1. **Planning**: Define the theme's purpose, target audience, and key features
2. **Setup**: Create the basic theme structure and `theme.json` with global settings
3. **Layout Foundation**: Build the main `layout.liquid` template with proper HTML structure
4. **Global Components**: Create header and footer widgets that will appear on every page
5. **Core Widgets**: Develop the main content widgets users will need
6. **Block System**: Design flexible block types for dynamic content within widgets
7. **Page Templates**: Define pre-built page structures using your widgets
8. **Navigation**: Create menu systems and navigation patterns
9. **Presets (Optional)**: Create preset variants with different settings, templates, and/or menus
10. **Styling**: Add comprehensive CSS for responsive design and visual polish
11. **Assets**: Optimize and organize static files (CSS, JS, images)
12. **Testing**: Test across devices, browsers, and different content scenarios
13. **Documentation**: Document custom features, settings, and usage guidelines

This theming system provides a powerful and flexible foundation for creating beautiful, functional websites while maintaining consistency and ease of use. The combination of widgets and blocks allows for maximum flexibility while keeping the user interface intuitive and manageable.

---

## 15. Theme Lifecycle in Projects

When a new project is created, the selected theme is copied into the project's data directory so it can be customized independently of the source theme:

- **Destination**: `/data/projects/<folderName>/`
- **Copied items**: the theme source (`latest/` when present, else the root) — `theme.json`, `layout.liquid`, `widgets/`, `snippets/`, `assets/`, `locales/`, `menus/`, `collection-types/` — minus `updates/`, `latest/`, `presets/` and `preset-media/`. `templates/` is not copied as-is: each template becomes a page under `pages/`

If a preset was selected during creation, the system also applies preset overrides (custom templates, menus, and/or settings) after the theme copy. The `presets/` directory itself is never copied into projects. See [Project Management](core-projects.md) for the full creation workflow and [Theme Presets](theme-presets.md) for preset details.

After this copy, edits in the project affect only that project's files and do not modify the original installed theme in `data/themes/`.
