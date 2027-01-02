# Theme & Widget Setting Types

This document outlines the available setting types that can be used in `theme.json` or in a widget's schema definition.

## Common Properties

All setting types share the following common properties:

- `id` (string, required): A unique, machine-readable identifier for the setting.
- `label` (string, required): Usually a `tTheme:` prefixed key that references a translation in the theme's locale files (e.g., `"tTheme:carousel.settings.title.label"`). The frontend resolves `tTheme:` values to human-readable strings at runtime. Direct strings like `"Title"` also work for small one-off themes, but `tTheme:` remains the recommended authoring convention.
- `description` (string, optional): Usually a `tTheme:` prefixed key for help text displayed below the input (e.g., `"tTheme:carousel.settings.title.description"`). Direct strings are also supported.
- `default` (any, optional): The default value for the setting if none is provided.
- `defaultKey` (string, optional, widget and block settings): Names a visitor-facing site string (`"site.news_grid.empty"`) whose wording, in the language of the page being rendered, is the starting value until the owner types one. Beside a literal `default`, the resolved word is instead written into the widget when it is added. A `defaultBlocks` entry names its words through a `defaultKeys` map (`{ "label": "site.core_form.name_field" }`). See [Visitor-facing text](theming.md#visitor-facing-text).
- `outputAsCssVar` (boolean, optional): For a **global theme setting**, `true` makes `{% theme_settings %}` output its value as a CSS custom property. This flag does not automatically generate variables for widget/block settings; render those explicitly in the widget's scoped styling. The value is one CSS value: on a `text` or `textarea` setting it must not contain `;`, `{`, `}`, `<`, `>` or a control character (a line break, a tab), must close any comment (`/*`), quote, bracket or unquoted `url(` it opens, must hold no `)` or `]` without an opening one and no backslash outside quotes (a saved value that fails is reset to the default; a `default` is not checked, and on the page it is stripped of those characters, or left out without a warning when it still leaves something open, so keep defaults to plain values), and the flag is not supported on a `code` setting, which is never written as a variable. The setting's group and `id` form the variable's name, so both must be made of letters, digits, `_` and `-`.

---

> **Practical note:** Include `locales/en.json` as an authoring convention and for repository locale validation, even with direct control labels. Global setting groups need `global.<group>.name` entries. ZIP upload itself does not require locales.

---

## Setting Types

### Header

A visual divider to group related settings into sections. It does not store a value.

```json
{
  "id": "section_header_unique_id",
  "type": "header",
  "label": "tTheme:my_widget.settings.section_header_unique_id.label",
  "description": "tTheme:my_widget.settings.section_header_unique_id.description"
}
```

### Text

A standard single-line text input.

```json
{
  "id": "site_title",
  "type": "text",
  "label": "tTheme:global.general.settings.site_title.label",
  "default": "My Awesome Site",
  "description": "tTheme:global.general.settings.site_title.description"
}
```

### Number

A numeric input field.

**Additional Properties:**

- **`min`** (number, optional): The minimum allowed value.
- **`max`** (number, optional): The maximum allowed value.

A value outside `min`/`max` snaps to the nearest limit when the owner leaves the field, and a stored widget, block or collection-item value outside them renders at the limit (the stored file is not rewritten). A cleared field stores `""`, which is left as it is.

```json
{
  "id": "max_items",
  "type": "number",
  "label": "tTheme:my_widget.settings.max_items.label",
  "default": 10,
  "min": 1,
  "max": 50
}
```

### Textarea

A multi-line text input field.

```json
{
  "id": "footer_text",
  "type": "textarea",
  "label": "tTheme:global.general.settings.footer_text.label",
  "default": "Copyright 2024",
  "description": "tTheme:global.general.settings.footer_text.description"
}
```

### Rich Text

A rich text editor (Tiptap/ProseMirror) with basic formatting (bold, italic, link, lists). The value is stored as HTML.

**Additional Properties:**

- **`placeholder`** (string, optional): Placeholder text shown when the editor is empty.
- **`allow_source`** (boolean, optional): If `true`, shows an HTML source toggle button for advanced editing. Defaults to `false`.
- **`allow_headings`** (boolean, optional): If `true`, exposes Heading 2 / Heading 3 / Heading 4 buttons in the toolbar (H1 is intentionally reserved for the page/article title). Defaults to `false`.
- **`allow_images`** (boolean, optional): If `true`, adds an **Insert Image** toolbar button that opens the Media Library to insert an inline image. Stored as the portable `/uploads/…` path (the `large` variant is preferred). Defaults to `false`.
- **`min_height`** (number, optional): Minimum editor height in pixels. Sets the `--richtext-min-height` CSS variable on the editor.

```json
{
  "id": "description",
  "type": "richtext",
  "label": "tTheme:my_widget.settings.description.label",
  "placeholder": "Enter formatted text...",
  "default": "<p>Welcome to our <strong>platform</strong>.</p>",
  "description": "tTheme:my_widget.settings.description.description"
}
```

**With HTML Source Toggle:**

```json
{
  "id": "content",
  "type": "richtext",
  "label": "tTheme:my_widget.settings.content.label",
  "allow_source": true,
  "description": "tTheme:my_widget.settings.content.description"
}
```

**With Headings and Inline Images:**

```json
{
  "id": "body",
  "type": "richtext",
  "label": "tTheme:article.settings.body.label",
  "allow_headings": true,
  "allow_images": true,
  "min_height": 240
}
```

**Features:**

- Formatting toolbar with Bold, Italic, Link, Bullet List, and Numbered List buttons
- **Unlink** button appears when the cursor is inside a link, to remove it
- **Link to file** button (paperclip) opens the Media Library on all assets (`filterType="all"` with the in-drawer type filter, `showTypeFilter`) and links the selection to any asset (document, audio, or image). With nothing selected it inserts the file's name as the linked text. Stores the portable `/uploads/{files,images}/…` path
- **Insert Image** button (when `allow_images` is set) inserts an inline Media Library image
- Heading 2 / 3 / 4 buttons (when `allow_headings` is set)
- Link editor with URL input — root-relative paths (`/uploads/files/x.pdf`, `/about.html`), anchors (`#section`), protocol-relative, and explicit `http(s)://`/`mailto:`/`tel:` URLs are kept verbatim; only a bare domain (`example.com`) gets `https://` prepended
- **Internal target picker** — alongside the URL input, the link editor offers a page / collection-item picker in every richtext field: widget, block, global, collection-item **and theme settings**. Selecting a target stores its uuid on the anchor (`data-page-uuid` / `data-collection-item-uuid`) so the link follows the target's renames and clears on delete, at parity with the structured `link` setting; the visible `href` is a fallback re-derived from the uuid at render. The uuid survives saving — theme richtext is sanitized when `theme.json` is saved, and both reference attributes are preserved. This is automatic per field location — there is no theme-author schema flag for it.
- Expand button opens a larger modal for comfortable editing
- Toolbar buttons highlight based on formatting at cursor position
- Optional HTML source view for debugging or advanced editing
- Keyboard shortcuts for quick formatting:
  - Type `-` followed by space to start a bullet list
  - Type `1.` followed by space to start a numbered list
  - Press Enter on an empty list item to exit the list

**Usage in Templates:**

Output directly in Liquid templates with `| raw`. The value is stored as Tiptap HTML; widget/page and collection richtext are DOMPurify-sanitized at the server render boundary, while theme-setting richtext is sanitized when `theme.json` is saved. A value over 200,000 characters (tags included), or with markup too complex to clean, is output as unformatted text (see [Security](core-security.md) §5):

```liquid
<div class="content">
  {{ widget.settings.description | raw }}
</div>
```

**Detecting "empty" rich text:**

A richtext field is never truly `blank` when cleared — the editor leaves behind markup like `<p></p>` or `<p><br></p>`, so a plain `{% if x == blank %}` guard always thinks the field has content. Use the `rte_text` / `rte_blank` filters (defined in `packages/core/src/filters/rteFilter.js`) to key visibility/layout off real content presence. Always render the **raw original** for display — these filters are for the emptiness test only:

```liquid
{% unless widget.settings.copyright | rte_blank %}
  <div class="copyright">{{ widget.settings.copyright | raw }}</div>
{% endunless %}

{% assign body_text = widget.settings.body | rte_text %}
{% if body_text != blank %}…{% endif %}
```

**List Output Example:**

Lists are rendered as standard HTML elements:

```html
<ul>
  <li>First item</li>
  <li>Second item</li>
  <li>Third item</li>
</ul>

<ol>
  <li>First step</li>
  <li>Second step</li>
  <li>Third step</li>
</ol>
```

**When to use Rich Text vs Textarea:**

- Use `richtext` when users need basic formatting (bold, italic, links)
- Use `textarea` for plain text content without formatting needs
- Use `code` for HTML/CSS/JS that requires syntax highlighting

### Code

A code editor with syntax highlighting and line numbers. Ideal for editing CSS, JavaScript, HTML, or other code snippets.

**Additional Properties:**

- **`language`** (string, optional): The programming language for syntax highlighting. Supported values: `"css"`, `"html"`, `"javascript"` (or `"js"`). Defaults to `"html"`.
- **`rows`** (number, optional): The number of visible rows in the editor. Defaults to `10`.

```json
{
  "id": "custom_css",
  "type": "code",
  "label": "tTheme:global.advanced.settings.custom_css.label",
  "description": "tTheme:global.advanced.settings.custom_css.description",
  "language": "css",
  "rows": 12,
  "default": ""
}
```

**Example with HTML/JavaScript:**

```json
{
  "id": "custom_head_scripts",
  "type": "code",
  "label": "tTheme:global.advanced.settings.custom_head_scripts.label",
  "description": "tTheme:global.advanced.settings.custom_head_scripts.description",
  "language": "html",
  "rows": 12,
  "default": ""
}
```

**Features:**

- Line numbers displayed on the left side
- Syntax highlighting with color-coded tokens
- Monospace font for better code readability
- Scrollable editor with synchronized line number scrolling
- Shared inner padding keeps code aligned with the line-number gutter
- Vertically resizable by dragging the bottom-right corner when rendered on the Theme Settings page (fixed height in the page editor's inline settings panel)
- Minimal design that matches other form inputs

**When to use Code vs Textarea:**

- Use `code` for CSS, JavaScript, HTML, or any code that benefits from syntax highlighting
- Use `textarea` for plain text content, descriptions, or content that doesn't need code formatting

### Color

A color picker with a hex input field and a pop-over color swatch.

**Additional Properties:**

- **`allow_alpha`** (boolean, optional): If `true`, enables an alpha/opacity slider alongside the color picker. The value will include alpha (e.g., `#00000080` for 50% black). Defaults to `false`.

```json
{
  "id": "accent_color",
  "type": "color",
  "label": "tTheme:global.colors.settings.accent_color.label",
  "default": "#ec4899",
  "description": "tTheme:global.colors.settings.accent_color.description",
  "outputAsCssVar": true
}
```

**With Alpha Channel:**

```json
{
  "id": "overlay_color",
  "type": "color",
  "label": "tTheme:my_widget.settings.overlay_color.label",
  "default": "#00000080",
  "allow_alpha": true,
  "description": "tTheme:my_widget.settings.overlay_color.description"
}
```

### Checkbox

A boolean toggle switch, representing `true` or `false`.

```json
{
  "id": "show_breadcrumbs",
  "type": "checkbox",
  "label": "tTheme:global.layout.settings.show_breadcrumbs.label",
  "default": true,
  "description": "tTheme:global.layout.settings.show_breadcrumbs.description"
}
```

### Range

A slider for selecting a number within a defined range.

- **`min`** (number, optional): The minimum value. Defaults to `0`.
- **`max`** (number, optional): The maximum value. Defaults to `100`.
- **`step`** (number, optional): The increment value. Defaults to `1`.
- **`unit`** (string, optional): A unit to display next to the number input (e.g., "px", "%").

```json
{
  "id": "base_font_size",
  "type": "range",
  "label": "tTheme:global.typography.settings.base_font_size.label",
  "default": 16,
  "min": 12,
  "max": 24,
  "step": 1,
  "unit": "px",
  "description": "tTheme:global.typography.settings.base_font_size.description",
  "outputAsCssVar": true
}
```

### Select

A dropdown menu for selecting a single option from a list. The `options` array should contain objects with `label` and `value` properties.

```json
{
  "id": "font_weight",
  "type": "select",
  "label": "tTheme:my_widget.settings.font_weight.label",
  "default": "400",
  "options": [
    { "label": "tTheme:my_widget.settings.font_weight.options.300", "value": "300" },
    { "label": "tTheme:my_widget.settings.font_weight.options.400", "value": "400" },
    { "label": "tTheme:my_widget.settings.font_weight.options.700", "value": "700" }
  ]
}
```

### Radio

A set of radio buttons for selecting a single option from a list. The `options` array should contain objects with `label` and `value` properties.

```json
{
  "id": "text_align",
  "type": "radio",
  "label": "tTheme:my_widget.settings.text_align.label",
  "default": "left",
  "options": [
    { "label": "tTheme:my_widget.settings.text_align.options.left", "value": "left" },
    { "label": "tTheme:my_widget.settings.text_align.options.center", "value": "center" },
    { "label": "tTheme:my_widget.settings.text_align.options.right", "value": "right" }
  ]
}
```

### Font Picker

A specialized input with two dropdowns for selecting a font family and its corresponding weight. The value is an object containing `stack` and `weight`. **Note:** This type automatically outputs CSS variables for `-family` and `-weight` and does not require the `outputAsCssVar` flag. A saved value must be a font from the app's font list at a weight that font offers; anything else is reset to the setting's `default`. The `default` itself is not checked, so a theme may ship a stack of its own there.

```json
{
  "id": "heading_font",
  "type": "font_picker",
  "label": "tTheme:global.typography.settings.heading_font.label",
  "default": {
    "stack": "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif",
    "weight": 700
  }
}
```

The family list is the shared catalogue in `packages/core/src/config/fonts.json` — system stacks plus 247 Google Fonts, each with its available weights. `{% fonts %}` loads a Google font for a `font_picker` in any global group whose `stack` matches a catalogue entry's stack string exactly, so presets and defaults must copy the stack verbatim; an unknown stack gets its CSS variables but no stylesheet. The editor's live preview loads the same fonts from the same CDN. The font picker's own samples use Bunny Fonts, with its `Family:400,700` URL syntax. Language filters use each catalogue entry's `subsets`. They include Armenian, Georgian, Ethiopic, Gurmukhi, Myanmar (Burmese), Khmer, Lao, Sinhala and Telugu, with separate Simplified and Traditional Chinese filters. Filtering changes only the displayed choices; it does not change the selected font. The catalogue offers conventional weights in 100-point steps, up to 900 where supported. Roboto Flex supports these weights on Google Fonts, but Bunny currently serves only 400; use Google Fonts for sites that need its other weights. The picker cannot accurately preview those Roboto Flex weights through Bunny.

**Privacy Option**: When users select Google Fonts, they can optionally enable the "Use Privacy-Friendly Font CDN" setting (checkbox type, `use_bunny_fonts`) to serve fonts via Bunny Fonts instead of Google Fonts CDN. This provides GDPR compliance without tracking or data sharing with Google, while maintaining the same font selection and appearance. `{% fonts %}` finds the checkbox by its id in whichever global settings group holds it, and honours its schema `default` until the project saves a value, so a theme can ship it switched on.

**Smart Bold Loading**: For `body_font` font pickers, when the selected weight is 400 (normal), the system automatically loads an appropriate bold weight (700, or 600, or 500 if 700 is unavailable) to prevent browser faux-bold rendering. This ensures `<strong>`, `<b>`, and bold UI elements render with proper typography. For other selected weights (500, 600, 700, etc.), only the selected weight is loaded. `{% theme_settings %}` names the bold weight in a `--<group>-body_font_bold-weight` CSS variable (`--typography-body_font_bold-weight` when the picker is in `typography`).

### Icon

An icon picker that renders a searchable grid of icons fetched from the project's `assets/icons.json`. The value is the icon name/identifier. `icons.json` is optional: a theme without it renders normally (the icon set is just empty) and logs no warning.

**Additional Properties:**

- **`options`** (array, optional): An explicit subset of icon names to allow. Only icons whose name is in this list are shown.
- **`allow_patterns`** (array, optional): A list of name patterns to allow. A trailing `*` is a prefix wildcard (e.g. `"arrow-*"` matches `arrow-up`, `arrow-down`); an entry without `*` matches that exact name. Patterns combine with `options` and the search term.

```json
{
  "id": "card_icon",
  "type": "icon",
  "label": "tTheme:my_widget.settings.card_icon.label",
  "description": "tTheme:my_widget.settings.card_icon.description"
}
```

**Restricted to a pattern subset:**

```json
{
  "id": "card_icon",
  "type": "icon",
  "label": "tTheme:my_widget.settings.card_icon.label",
  "allow_patterns": ["arrow-*", "check"]
}
```

**Search behaviour (`packages/editor-ui/src/utils/iconSearch.js`)**

The picker's search box matches far more than the icon name, and orders results by relevance (exact name → prefix → hyphen token → keyword → synonym → group). It draws on four sources:

1. **The icon name** — including hyphen-separated tokens, so `left` finds `file-arrow-left`.
2. **Per-icon `keywords`** — optional, supplied by the theme in `icons.json` (see below).
3. **A curated synonym map** (`iconSynonyms.js`) mapping what users type to name fragments, so `delete` finds `trash` and `photo` finds `camera`. Fragments match on word boundaries only — a whole name, a `fragment-` prefix, or a full token — so short fragments cannot pull in accidental hits. Synonym terms also match while being typed (any term of 3+ characters matches every entry it prefixes), so results narrow steadily instead of blinking out between `pay` and `payment`.
4. **The group name**, so typing `weather` surfaces that whole category.

Multiple words are ANDed: `arrow left` requires both.

**Adding keywords to an icon set.** Entries in `assets/icons.json` may carry an optional `keywords` array alongside `body`. This is for set-specific vocabulary the shared synonym map should not carry; the built-in synonyms already cover common English terms, so most themes need nothing here.

```json
{
  "prefix": "tabler",
  "groups": {
    "System": {
      "trash": { "body": "<path .../>", "keywords": ["bin", "rubbish", "wastebasket"] }
    }
  }
}
```

**Usage in Templates:**

```liquid
{% if block.settings.icon != blank %}
  {% render 'icon', icon: block.settings.icon, class: 'widget-card-icon' %}
{% endif %}
```

### Image

An image uploader that includes a preview, the ability to replace the image, and a button to browse the media library. The value is the URL path to the image.

**Additional Properties:**

- **`size`** (string, optional): Constrains the input width. `"full"` (default) uses the full available width; `"narrow"` caps at ~14rem — useful for small image settings like favicons.
- **`layout`** (string, optional): Drives the input shape. `"stacked"` (default) puts a full-width preview above the Upload/Browse controls; `"row"` renders a fixed 100×100 thumbnail on the left with the controls in a column beside it.
- **`compact`** (boolean, optional): **Legacy alias.** When `true` (and no `size` is set) it maps to `size: "narrow"`. Prefer `size` in new themes.

**Features:**

- **Upload**: Direct file upload from the OS file picker
- **Preview**: Shows thumbnail preview with hover controls
- **Browse**: Opens `MediaSelectorDrawer` to select from existing images
- **Metadata Editing**: Edit button opens `MediaDrawer` for alt text and title editing
- **Replace**: Easy replacement of existing images
- **File Validation**: Automatic validation of image file types

> [!NOTE] All theme settings modified within the Page Editor are tracked by the unified **Undo/Redo system**. Changes can be reversed using the editor's undo controls or standard keyboard shortcuts (`Ctrl+Z`).

```json
{
  "id": "logo_image",
  "type": "image",
  "label": "tTheme:global.branding.settings.logo_image.label",
  "default": "/default-logo.png",
  "description": "tTheme:global.branding.settings.logo_image.description"
}
```

**Narrow Example (favicon):**

```json
{
  "id": "favicon",
  "type": "image",
  "label": "tTheme:global.general.settings.favicon.label",
  "size": "narrow",
  "description": "tTheme:global.general.settings.favicon.description"
}
```

### File

A file asset selector for downloadable documents, audio and video. The value is the storage path to the uploaded file (e.g. `/uploads/files/brochure.pdf`). Unlike the image input, this input is filename-oriented with no visual preview. Enabled file types are **PDF**, **MP3** and **MP4** (the shared "non-image" allowlist, `NON_IMAGE_ACCEPT` in `packages/editor-ui/src/utils/uploadValidation.js`); the model is allowlist-driven so more types can be added later via extension + MIME entries.

**Backed by the File Assets model:** files are first-class Media Library assets in the same project-scoped store as images (SQLite owns metadata/usage, the filesystem owns the binary). Uploads route to `uploads/files/` (no image processing), participate in usage tracking and deletion protection, and are copied into the static export (`assets/files/`). See [core-media.md](core-media.md) and [core-export.md](core-export.md).

**Features:**

- **Upload**: Direct file upload from the OS file picker (accepts PDF/MP3/MP4)
- **Browse**: Opens `MediaSelectorDrawer` with `filterType="file"` to select from existing file assets
- **Selected State**: Displays filename and extension badge with a clear button
- **No Metadata Editing**: File assets do not have alt text or title metadata
- Shares the App Settings `media.maxFileSizeMB` upload limit (no separate file limit in V1)

The `FileInput` component (`packages/editor-ui/src/components/settings/inputs/FileInput.jsx`) is registered as `type: "file"` in `SettingsRenderer`.

```json
{
  "id": "download_file",
  "type": "file",
  "label": "Download File"
}
```

**Widget Example (resource list):**

```json
{
  "type": "resource",
  "displayName": "Resource",
  "settings": [
    {
      "type": "text",
      "id": "title",
      "label": "Title",
      "default": "Document Title"
    },
    {
      "type": "file",
      "id": "file",
      "label": "File"
    }
  ]
}
```

**Template Usage:**

File paths are resolved using the `filePath` context variable (set by the rendering service), which points to the correct base path in both preview and publish modes:

```liquid
{% assign file_filename = block.settings.file | split: '/' | last %}
{% assign file_url = filePath | append: '/' | append: file_filename %}
<a href="{{ file_url }}" target="_blank" rel="noopener">Download</a>
```

Alternatively, users can copy a file URL from the Media Library and paste it into any generic link field (or use the **Link to file** button in a richtext field). The export controller rewrites `/uploads/files/` paths to `assets/files/` in the exported HTML.

### Video

An uploaded MP4 from the Media Library, for native playback. The value is the upload path (e.g. `/uploads/files/product-tour.mp4`) or `""`; it is never an external URL or a resolved preview URL. For YouTube/Vimeo use the [YouTube](#youtube) type or a text URL.

**Features:**

- `FileInput` in video mode: upload and Browse (`MediaSelectorDrawer` with `filterType="video"`) accept MP4 only; a PDF, MP3 or image selection is refused
- Shares the `media.maxFileSizeMB` upload limit
- Saved values are sanitized on render and on theme-settings save: anything but `/uploads/files/<name>.mp4` becomes `""` (a theme setting falls back to its default instead, unless explicitly cleared)

```json
{
  "id": "video_file",
  "type": "video",
  "label": "Uploaded video (MP4)"
}
```

**Template Usage:**

Resolve the URL from `filePath` like a `file` setting. Leave `data-setting` off the `<video>`: the editor's live update would write the stored path into `src` unresolved, while the server re-render of the widget resolves it. Render nothing when the value is empty so the page never requests an empty `src`.

```liquid
{% if widget.settings.video_file != blank %}
  {% assign video_name = widget.settings.video_file | split: '/' | last %}
  <video src="{{ filePath | append: '/' | append: video_name }}" controls playsinline preload="metadata"></video>
{% endif %}
```

Playback depends on the browser decoding the file (H.264/AAC is the safe choice); a `<video>` element's fallback content does not show on a decode error, so listen for the element's `error` event if the widget should explain a failure. Arch's `video-embed` does this.

### YouTube

A specialized input for YouTube videos. It allows users to paste a YouTube URL or Video ID and configure embed options.

**Features:**

- **Preview**: Shows the video thumbnail and title once a valid URL/ID is entered
- **Embed Options**: Toggle common YouTube embed parameters (controls, autoplay, loop, etc.)
- **Validation**: Real-time validation of YouTube links and IDs

```json
{
  "id": "hero_youtube_video",
  "type": "youtube",
  "label": "tTheme:hero_banner.settings.hero_youtube_video.label",
  "description": "tTheme:hero_banner.settings.hero_youtube_video.description",
  "embedOptions": {
    "autoplay": false,
    "controls": true,
    "mute": false
  }
}
```

### Menu

A dropdown that is automatically populated with all available menus created in the system. The stored value is the menu's stable UUID, which ensures references remain valid even when menus are renamed.

**ID Flexibility**: The `id` field can be any valid identifier (e.g., `headerNavigation`, `footerNavigation`, `main_menu`). The system will correctly handle menu selection regardless of the ID name used.

```json
{
  "id": "headerNavigation",
  "type": "menu",
  "label": "tTheme:header.settings.headerNavigation.label",
  "description": "tTheme:header.settings.headerNavigation.description"
}
```

**With Default Menu:**

```json
{
  "id": "footerNavigation",
  "type": "menu",
  "label": "tTheme:footer.settings.footerNavigation.label",
  "description": "tTheme:footer.settings.footerNavigation.description",
  "default": "footer-menu"
}
```

The `default` value should match a menu's filename (without the `.json` extension) from the theme's `menus/` directory. When a project is created from a theme, slug-based defaults are automatically converted to the menu's UUID.

**How Menu References Work:**

Each menu has a stable `uuid` that never changes, even when the menu is renamed. This works similarly to how `pageUuid` stabilizes internal page links:

1. **Menu Creation**: Each menu is assigned a stable UUID on creation.
2. **User Selection**: When a user selects a menu from the dropdown, the menu's UUID is stored as the setting value.
3. **Rendering/Export**: The system resolves the UUID to the current menu data. If a menu was renamed, the reference still works because the UUID is unchanged.
4. **Project Cloning**: When a project is cloned, all menu UUIDs are regenerated and widget references are updated to point to the new UUIDs.
5. **Backward Compatibility**: Legacy slug-based references (e.g., `"main-menu"`) are resolved via slug fallback at render time and converted to UUIDs on first interaction in the editor.

See [core-menus.md](core-menus.md) for the full menu model.

### Link

A compound control for creating links. This is useful for buttons, banners, or any call-to-action element. It lets the user select an internal **page**, an internal **collection item**, or specify a custom URL. The value is an object containing the link's `href`, `text`, `target`, and optionally a stable reference (`pageUuid` for pages, or `collectionType` + `collectionItemUuid` for collection items).

- **`href`** (string): The URL for the link. This can be a relative path to an internal page (e.g., `about.html`), a collection item page (e.g., `news/my-post.html`), or an absolute URL.
- **`text`** (string): The display text for the link (e.g., "Learn More").
- **`target`** (string): The link target, either `_self` to open in the same tab or `_blank` to open in a new tab.
- **`pageUuid`** (string, optional): For internal **page** links, stores the page's stable UUID. The system resolves the UUID to the current page slug at render time, so links survive renames.
- **`collectionType`** + **`collectionItemUuid`** (strings, optional): For internal **collection-item** links, stores the item's collection type and stable UUID. Resolved at render time to `slugPrefix/itemSlug.html`, or the extensionless `slugPrefix/itemSlug` when the project's Clean URLs setting is on (the stored `href` keeps `.html`). These three reference forms are mutually exclusive — selecting one clears the others.

The picker offers all pages plus the items of every `hasItemPages` collection, grouped (a "Pages" group + one group per collection); see `useLinkTargets` (`packages/editor-ui/src/hooks/useLinkTargets.js`).

**Schema Properties:**

- **`hide_text`** (boolean, optional): If `true`, hides the link text field in the editor UI. Useful for links that wrap entire cards or icons where no visible label is rendered.

**How Stable Internal Links Work:**

The UUID system ensures links remain valid even when the target is renamed or deleted:

1. **Project Creation**: When a project is created from a theme, internal page links in widget settings and menus are automatically enriched with `pageUuid`. This includes links defined in theme templates and schema defaults. Links that name a collection item (`services/roof-repair.html`) get `collectionType` + `collectionItemUuid`, and link fields inside a preset's collection items get their references too, in a second pass that runs once the items are seeded (`enrichSeededRichtextLinksFromDir`). A link that already carries a reference is left as it is.

   A `#part` at the end of an internal address (`furniture.html#living`) is kept. The reference comes from the address without it, the stored `href` keeps it, and every place that rebuilds the `href` from the target's current slug (render, export, the editor's link picker) puts it back, so the link still lands on that part after a rename. The link picker shows such a link as its address rather than the page's name, and changing only the `#part` there keeps the reference.

2. **User Selection**: When a user selects an internal target from the dropdown, the system stores both the stable reference (`pageUuid`, or `collectionType` + `collectionItemUuid`) and the current `href` (slug-based filename).

3. **Rendering/Export**: The system resolves the stable reference to the current slug and emits it in the shape the project's Clean URLs setting picks (`about.html` / `rooms/suite.html`, or `about` / `rooms/suite` with home as `./`). If the target was renamed, links automatically follow the new slug.

4. **Deletion Cleanup**: When a page is deleted, all link settings referencing its `pageUuid` are automatically cleaned up — the destination is cleared (`href: ""`) and the reference removed, while the link's `text` and `target` are kept. This applies to page widgets, global widgets (header/footer), menu items, collection items and theme settings.

5. **Project Cloning**: When a project is cloned, all UUIDs are regenerated and every reference — widget, menu, collection item and theme setting — is updated to point to the new UUIDs.

**These work the same way in `theme.json` as in a widget schema.** A `link`, `menu` or `richtext` setting declared among a theme's site-wide settings carries exactly the same references and gets exactly the same maintenance: resolved at render (including depth prefixes, Clean URLs and the site's default language), enriched at project creation, re-pointed when a project is duplicated, given the new identities when preset collection items are seeded, and cleared when a target is deleted. Read a resolved site-wide setting in a template as `{{ theme.<group>.<id> }}` — a link exposes the same `href`/`text`/`target`, a menu resolves to the menu object, and richtext needs `| raw` like any other.

Only the reference-bearing types are ever rewritten. A `text`, `select` or any other setting is left exactly as authored, even when its value happens to read like a menu name.

The UI for this setting type provides a choice between selecting from a list of existing pages/collection items or entering a custom URL, along with inputs for the link text and a toggle for the target.

```json
{
  "id": "hero_button_link",
  "type": "link",
  "label": "tTheme:hero_banner.settings.hero_button_link.label",
  "default": {
    "href": "#",
    "text": "Click Here",
    "target": "_self"
  },
  "description": "tTheme:hero_banner.settings.hero_button_link.description"
}
```

**Example stored value (internal page link):**

```json
{
  "href": "about.html",
  "text": "Learn More",
  "target": "_self",
  "pageUuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
}
```

**Example stored value (collection-item link):**

```json
{
  "href": "news/my-post.html",
  "text": "Read Post",
  "target": "_self",
  "collectionType": "news",
  "collectionItemUuid": "b2c3d4e5-f6a7-8901-bcde-f12345678901"
}
```

**Example stored value (custom URL):**

```json
{
  "href": "https://example.com",
  "text": "Visit Site",
  "target": "_blank"
}
```

**Example schema (link without text):**

```json
{
  "id": "card_link",
  "type": "link",
  "label": "tTheme:my_widget.settings.card_link.label",
  "hide_text": true
}
```

### Date

A native date picker. The stored value is a calendar-date string (`"YYYY-MM-DD"`) or `""` when unset — date-only, no time, timezone-agnostic.

```json
{
  "id": "published_on",
  "type": "date",
  "label": "tTheme:news.fields.published_on.label",
  "description": "tTheme:news.fields.published_on.description"
}
```

**Collection sorting:** inside a collection-type schema a `date` field may be flagged `"usedAsDate": true` to mark it as the type's sort key; the type's `defaultSort` can then be `"date_desc"` / `"date_asc"` (items with a missing/blank date sort last). See [Collections](core-collections.md).

**Usage in Templates:**

Render with the `format_date` filter, which honours the theme's **Date format** global setting (implemented in `packages/core/src/filters/dateFilter.js`). Pass an explicit token to override:

```liquid
{{ item.settings.published_on | format_date }}
{{ item.settings.published_on | format_date: 'D MMM YYYY' }}
```

Month names follow the page language; the format itself does not change. Supported format tokens: `MMMM D, YYYY`, `D MMMM YYYY`, `MMM D, YYYY`, `D MMM YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`. A blank or unrecognised value formats to `""`.

### Gallery

A repeatable list of images: where `image` stores one path, `gallery` stores an **ordered array** of upload-path strings (`["/uploads/images/a.jpg", "/uploads/images/b.jpg"]`). The empty value is `[]`. It composes the same image picker as the `image` type per row, with drag-to-reorder.

```json
{
  "id": "photos",
  "type": "gallery",
  "label": "tTheme:portfolio.fields.photos.label",
  "description": "tTheme:portfolio.fields.photos.description"
}
```

**Features:**

- Add / remove / drag-reorder image rows
- Each row reuses the `image` input (Upload / Browse media library)
- Authoring order is preserved

**Notes:**

- Each entry is a single `/uploads/images/…` path (filename segment only — no directory traversal, spaces, or query strings). **Render sanitization drops blank entries and any path that fails the image-path allowlist** (`isSafeImagePath`), so the store keeps what the editor wrote while the renderer emits only safe paths. See [Link & URL Safety](core-security.md).
- Image alt/title/caption live on the **media record**, not in the gallery value.

**Usage in Templates:**

Loop directly, guard each entry, and resolve with the existing `{% image %}` tag:

```liquid
{% for src in widget.settings.photos %}
  {% if src != blank %}
    {% image src: src, size: 'large' %}
  {% endif %}
{% endfor %}
```

### Table

A uniform repeating-row field: an **ordered array of row objects**, each keyed by the column `id`s declared in the schema. The empty value is `[]`. In v1 every column is `text`.

**Additional Properties:**

- **`columns`** (array, required): the row shape. Each column is `{ "id": string, "type": "text", "label": string }`. `id` must match `^[a-zA-Z][a-zA-Z0-9_]*$` and must not be a reserved name (`__proto__`, `constructor`, `prototype`). The `columns` array must be non-empty. A column `label` is a theme string like the setting's own label: write it plainly or as a `tTheme:` key, and the editor shows the string from the theme's locale file (`validate:theme` checks the key exists). A column with no label shows its `id`.

```json
{
  "id": "rates",
  "type": "table",
  "label": "tTheme:pricing.fields.rates.label",
  "columns": [
    { "id": "label", "type": "text", "label": "tTheme:pricing.fields.rates.cols.label" },
    { "id": "price", "type": "text", "label": "tTheme:pricing.fields.rates.cols.price" }
  ]
}
```

**Example stored value:**

```json
[
  { "label": "Basic", "price": "$10" },
  { "label": "Pro", "price": "$25" }
]
```

**Features:**

- Add / remove / drag-reorder rows
- Cells typed per the declared columns (v1: text only)
- **Render sanitization drops blank rows and any undeclared keys**; the editor never commits a row whose declared cells are all blank.

**Usage in Templates:**

Loop rows and read cells by their column `id` (all cells are autoescaped strings):

```liquid
<table>
  {% for r in item.settings.rates %}
    <tr><td>{{ r.label }}</td><td>{{ r.price }}</td></tr>
  {% endfor %}
</table>
```

> **v1 scope:** `table`, along with the `usedAsTitle` / `usedAsDate` flags, is designed for **collection-type** schemas (see [Collections](core-collections.md)); mechanically the input renders anywhere settings do. Column types beyond `text` are a planned extension.

---

**See also:**

- [Theming Guide](theming.md) - Theme structure, global settings, layout templates
- [Widget Authoring Guide](theming-widgets.md) - Complete widget development reference
- [Media Library](core-media.md) - Image and file asset architecture
- [Static Export](core-export.md) - Asset copying and path rewriting in export
