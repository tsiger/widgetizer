---
description: Complete reference for Widgetizer theme Liquid tags and filters: assets, media, SEO, fonts, theme settings, custom code, richtext, URLs, dates, translations, and collections.
---

Widgetizer extends LiquidJS with theme-author tools for assets, media, SEO, fonts, theme settings, menus, snippets, and collections. Use this page as the contract for what each custom tag or filter expects, what it outputs, and where it belongs.

Everything here sits on top of standard LiquidJS. Normal Liquid control-flow tags (`if`, `for`, `case`, `assign`, `capture`) and [standard filters](https://liquidjs.com/filters/overview.html) (`default`, `upcase`, `truncate`, `where`, `map`, `join`, `size`, etc.) are available too.

# Placement Map

Most tags can technically render anywhere, but a theme is much easier to maintain when the page shell has a predictable order.

```liquid
<!doctype html>
<html lang="{{ page.language | default: 'en' }}" dir="{{ page.dir | default: 'ltr' }}">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">

    {% seo %}
    {% fonts %}
    {% render 'site-icons', site_icons: site_icons %}

    {% theme_settings %}
    {% asset src: "base.css" %}
    {% custom_css %}
    {% custom_head_scripts %}
    {% header_assets %}
  </head>
  <body class="{{ body_class }}">
    {{ header | raw }}
    <main id="main-content">
      {{ main_content | raw }}
    </main>
    {{ footer | raw }}

    {% asset src: "scripts.js", defer: true %}
    {% footer_assets %}
    {% custom_footer_scripts %}
  </body>
</html>
```

| Tag or value | Recommended location | Why |
| :-- | :-- | :-- |
| `{% seo %}` | `<head>` before other metadata-heavy tags | Emits title, description, robots, canonical, language alternates, Open Graph, Twitter metadata, and structured data |
| `{% fonts %}` | `<head>` before CSS | Emits font preconnect links and the font stylesheet before CSS uses those font families |
| `{% render 'site-icons', site_icons: site_icons %}` | `<head>` near SEO/fonts | Emits favicon, search-result icon, Apple touch icon, and manifest links when the project has a favicon |
| `{% theme_settings %}` | `<head>` before `base.css` | Emits CSS custom properties used by theme CSS |
| `{% asset src: "base.css" %}` | `<head>` after `theme_settings` | Loads the theme's global stylesheet immediately |
| `{% custom_css %}` | `<head>` after theme CSS | Lets the user override theme CSS |
| `{% custom_head_scripts %}` | End of `<head>` | Emits user-provided head scripts or verification tags |
| `{% header_assets %}` | End of `<head>` | Flushes enqueued preloads, header styles, and header scripts |
| `{{ header | raw }}` | Top of `<body>` | Inserts rendered global header HTML |
| `{{ main_content | raw }}` | Inside `<main>` | Inserts rendered page widgets |
| `{{ footer | raw }}` | Bottom of content | Inserts rendered global footer HTML |
| `{% asset src: "scripts.js", defer: true %}` | Before footer assets | Loads the theme's global script immediately |
| `{% footer_assets %}` | Before `</body>` | Flushes enqueued footer styles and scripts |
| `{% custom_footer_scripts %}` | Last thing before `</body>` | Emits user-provided footer scripts |

# Escaping Model

Widgetizer renders templates with HTML autoescaping enabled globally. Every `{{ ... }}` expression is escaped by default, so normal `text`, `textarea`, `number`, `select`, `checkbox`, `image`, `youtube`, `link`, and `menu` values can usually be printed directly.

```liquid
<h2>{{ widget.settings.title }}</h2>
<p>{{ block.settings.kicker }}</p>
```

Use the `raw` filter only when the value is already trusted HTML:

- Layout placeholders: `{{ header | raw }}`, `{{ main_content | raw }}`, `{{ footer | raw }}`
- `richtext` settings, which are sanitized before rendering
- SVG markup intentionally returned by snippets or icon helpers
- Embed code or trusted `code` values that you deliberately expose as HTML

```liquid
{% unless widget.settings.body | rte_blank %}
  <div class="rte">{{ widget.settings.body | raw }}</div>
{% endunless %}
```

> **Warning:** `richtext` is sanitized for you. `code` settings, `{% custom_css %}`, `{% custom_head_scripts %}`, and `{% custom_footer_scripts %}` are intentional raw-code sinks and are not sanitized.

# Liquid Filters

## `t`

`t` returns a visitor-facing word from your theme's `site` dictionary (`locales/<lang>.json`), in the language of the page being rendered. Named arguments fill `{{ name }}` placeholders:

```liquid
<button aria-label="{{ 'site.common.next' | t }}">{{ 'site.common.next' | t }}</button>
<span>{{ 'site.slideshow.go_to_slide' | t: number: forloop.index }}</span>
```

A word missing in the page's language falls back to English. A key nothing defines renders its last segment with underscores as spaces (`go to slide`). Theme keys override the app's built-in words (`site.breadcrumbs.*`, `site.core_form.*`). See [Localization](theme-dev-localization.html).

## `rte_text` and `rte_blank`

Richtext fields often contain structural markup even when they look empty (`<p></p>`, `<p><br></p>`, `&nbsp;`). Do not test richtext with a plain `blank` check.

Use:

- `rte_blank` when you need a boolean emptiness check.
- `rte_text` when you need the plain-text version for comparisons, summaries, or labels.

```liquid
{% unless block.settings.body | rte_blank %}
  <div class="rte">{{ block.settings.body | raw }}</div>
{% endunless %}

{% assign body_text = block.settings.body | rte_text %}
{% if body_text != blank %}
  <p class="excerpt">{{ body_text | truncate: 120 }}</p>
{% endif %}
```

Render the original richtext value with `| raw`; render the `rte_text` result as plain escaped text.

## `safe_url`

`safe_url` removes dangerous URL schemes such as `javascript:`, `data:`, and `vbscript:`, including common obfuscated variants. It returns an empty string when the URL is unsafe.

```liquid
{% assign href = block.settings.url | safe_url %}
{% if href != blank %}
  <a href="{{ href }}">{{ block.settings.label }}</a>
{% endif %}
```

Structured `link` settings and internal page/collection links are already sanitized by the platform. Use `safe_url` when you place a raw user-entered text value into `href`, `src`, `action`, or a similar URL-bearing attribute.

## `page_url` and `item_url`

These build an internal link when your template knows the slug but nobody picked a target in
the editor — a logo linking home, a "view all" button, a hand-written footer link. They read
the project's Clean URLs setting and the current render depth for you, so the template never
branches on either.

```liquid
<a href="{{ 'index' | page_url }}">Home</a>
<a href="{{ 'contact' | page_url }}">Contact</a>
<a href="{{ item.slug | item_url: 'news' }}">{{ item.settings.title }}</a>
```

The value is the page slug; for `item_url`, the collection's `slugPrefix` is the argument.

| Clean URLs | page being rendered | `'index' \| page_url` | `'contact' \| page_url` |
| :-- | :-- | :-- | :-- |
| off | root page | `index.html` | `contact.html` |
| off | item page | `../index.html` | `../contact.html` |
| on | root page | `./` | `contact` |
| on | item page | `../` | `../contact` |

The home link is the case worth the filter: with Clean URLs on it is `./` at the root and
`../` one level deep, which no amount of prefixing produces. Both filters return an empty
string for a missing slug (or a missing prefix), and behave identically inside a
`{% render %}`'d snippet.

Both link **within the rendered page's language**: on a Greek page, `'index' | page_url` is the
Greek homepage and `item.slug | item_url: 'news'` is a Greek item. Pass `lang:` for a deliberate
cross-language link:

```liquid
<a href="{{ 'index' | page_url: lang: 'en' }}">English</a>
<a href="{{ item.slug | item_url: 'news', lang: 'en' }}">Read in English</a>
```

Slugs are per language, so a hardcoded slug only works where that language's page uses the same
one; the filter doesn't look for a renamed translation. See [Links in the Page's Language](theme-dev-localization.html#links-in-the-page-s-language).

Use them only for links your theme invents. Menu items, `link` settings, and richtext links
arrive already resolved to the right shape — emit those as-is — and a raw URL typed by the
user goes through [`safe_url`](#safe-url) instead.

## `format_date`

`format_date` formats a `YYYY-MM-DD` date value with the format chosen in the theme's `date_format` setting (found by id in any settings group; Arch keeps it in `general`). You can pass a format string to override it for one output. Month names are written in the language of the page being rendered; the format itself doesn't change.

```liquid
<time datetime="{{ item.settings.date }}">
  {{ item.settings.date | format_date }}
</time>

{{ item.settings.date | format_date: 'MMMM D, YYYY' }}
```

Use the original ISO value in the `datetime` attribute and the formatted value as visible text.

## `handleize`

`handleize` converts text into a lowercase, hyphenated handle that is useful for anchors, class suffixes, and simple data keys.

```liquid
<section id="section-{{ widget.settings.heading | handleize }}">
```

Handles are not guaranteed to be unique. If several blocks can share the same title, combine the handle with `widget.id` or the block id.

```liquid
<section id="{{ widget.id }}-{{ block.settings.title | handleize }}">
```

## `media_meta`

`media_meta` looks up uploaded media metadata by filename or media path. Without a property name it returns the whole media record; with a property name it returns that field.

```liquid
{% assign image_caption = block.settings.image | media_meta: 'caption' %}
{% assign image_alt = block.settings.image | media_meta: 'alt' %}

{% if image_caption != blank %}
  <figcaption>{{ image_caption }}</figcaption>
{% endif %}
```

Typical properties are `alt`, `title` and `caption`, but the available keys depend on the media record stored by the project. `alt`, `title` and `caption` come back in the language of the page being rendered: a field with no translation inherits the default language's text (the editor never saves an empty translation, so an emptied field inherits too). A file that isn't in the media library returns an empty string.

## `collection`

`collection` loads items from a theme-defined collection type and returns an array of item objects. Each item exposes `settings`, `slug`, and usually `url` when the collection type has item pages enabled. Items come from the language of the page being rendered only; a language with no items returns an empty list, never another language's items.

```liquid
{% assign posts = 'news' | collection: limit: 6, sort: 'date_desc' %}

{% for post in posts %}
  <article>
    <h3>{{ post.settings.title }}</h3>
    {% if post.url != blank %}
      <a href="{{ post.url }}">Read more</a>
    {% endif %}
  </article>
{% endfor %}
```

Supported options:

| Option | Description |
| :-- | :-- |
| `limit` | Maximum number of items to return |
| `offset` | Number of items to skip before returning results |
| `sort` | Sort mode, such as date-based modes used by collection templates |

On a page split into pages, Widgetizer sets `offset` and `limit` itself for the splitting
widget's collection, so keep passing your normal `limit` and never compute offsets. See
[Splitting a List into Pages](theme-dev-widgets-blocks.html).

See [Collections](theme-dev-collections.html) for collection type schemas, item templates, and item-page behavior.

# Asset Sources

Widgetizer has two asset families:

- **Theme assets** live in `assets/` and are shared by the whole theme.
- **Widget assets** live beside a widget in `widgets/{type}/` and are loaded only when a widget template requests them.

Source resolution depends on where the tag is used:

| Where the tag appears | Default source folder |
| :-- | :-- |
| `layout.liquid` | `assets/` |
| `snippets/*.liquid` | `assets/` |
| `widgets/{type}/widget.liquid` | `widgets/{type}/` |

During preview, URLs point at preview API routes. During export, URLs are rewritten to static files and nested pages receive the correct `../` prefix.

On export, every stylesheet and script URL the asset tags emit gets a cache-busting token, `?v=<export number>-<app version>-<timestamp>` (for example `?v=3-0.9.10-20260806T142530`), new for every export, so browsers never keep an old copy. A query string or `#fragment` you wrote yourself is kept and the token joins it. Preload links get the same token, so a preload and the request it warms use the identical URL. Images and other files aren't tokenized.

Widget CSS/JS files follow three rules on export:

- **Flat.** They're copied into the exported `assets/` folder next to the theme's own assets, by filename. Keep them directly in the widget folder; subfolders inside a widget aren't supported.
- **Unique names.** `widgets/gallery/styles.css` and `widgets/hero/styles.css` would collide, and a widget file named like a theme asset replaces it. Prefer names like `gallery.css`, `gallery.js`, `hero.css`, and `hero.js`. The theme checker reports duplicate names.
- **Only what's used.** A widget file is exported only when a rendered page enqueued it. Files you load some other way (a URL built in JavaScript, for example) aren't copied.

# Asset Tags

## `{% asset %}`

`asset` immediately outputs a tag or URL at the exact location where it appears.

```liquid
{% asset src: "base.css" %}
{% asset src: "scripts.js", defer: true %}
{% asset src: "logo.svg", alt: "Site logo" %}
```

Output depends on the file extension:

| Extension | Output |
| :-- | :-- |
| `.css` | `<link rel="stylesheet" href="...">` |
| `.js` | `<script src="..."></script>` |
| Image extensions | `<img src="...">` |
| Other files | The resolved URL string |

Options:

| Option | Applies to | Description |
| :-- | :-- | :-- |
| `src` | All | Required path relative to the resolved asset folder |
| `defer` | JS | Adds `defer` |
| `async` | JS | Adds `async` |
| `media` | CSS | Adds a `media` attribute |
| `id` | CSS/JS/images | Adds an `id` attribute |
| `crossorigin` | CSS/JS/images | Adds `crossorigin` |
| `integrity` | CSS/JS/images | Adds an SRI `integrity` attribute |

Use `asset` for global theme files that should always load, such as `base.css`, `scripts.js`, or a static logo referenced directly by the layout. Use enqueued assets when widgets conditionally need their own CSS or JS.

## Enqueued Asset Model

`enqueue_style`, `enqueue_script`, and `enqueue_preload` do not output HTML immediately. They register assets while templates render. Later, `{% header_assets %}` and `{% footer_assets %}` flush the registered assets in a predictable order.

This is the preferred pattern for widget-specific CSS/JS:

```liquid
{% comment %} widgets/testimonials/widget.liquid {% endcomment %}
{% enqueue_style src: "testimonials.css" %}
{% enqueue_script src: "testimonials.js", defer: true %}

<section class="widget widget-testimonials" data-widget-id="{{ widget.id }}" data-widget-type="testimonials">
  ...
</section>
```

Assets are deduplicated by `src`. If the same source is enqueued more than once, the latest registration for that source wins. Use stable, unique filenames and avoid using the same filename for unrelated assets.

## `{% enqueue_style %}`

Registers a stylesheet for `{% header_assets %}` or `{% footer_assets %}`.

```liquid
{% enqueue_style src: "gallery.css" %}
{% enqueue_style src: "gallery-critical.css", priority: 10 %}
{% enqueue_style src: "print.css", media: "print", location: "header" %}
{% enqueue_style src: "shared-lightbox.css", theme: true %}
```

Options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `src` | Required | Stylesheet path |
| `location` | `header` | `header` or `footer` |
| `priority` | `50` | Lower numbers output first |
| `media` | Blank | Adds `media` |
| `id` | Blank | Adds `id` |
| `theme` | `false` | When used inside a widget, load from theme `assets/` instead of the widget folder |

Use `theme: true` for shared libraries or shared CSS that lives in `assets/`.

## `{% enqueue_script %}`

Registers a script for `{% header_assets %}` or `{% footer_assets %}`.

```liquid
{% enqueue_script src: "gallery.js", defer: true %}
{% enqueue_script src: "analytics-consent.js", location: "header", defer: true, priority: 20 %}
{% enqueue_script src: "shared-carousel.js", theme: true, defer: true %}
```

Options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `src` | Required | Script path |
| `location` | `footer` | `header` or `footer` |
| `priority` | `50` | Lower numbers output first |
| `defer` | `false` | Adds `defer` |
| `async` | `false` | Adds `async` |
| `theme` | `false` | When used inside a widget, load from theme `assets/` instead of the widget folder |

Prefer `defer: true` for normal theme scripts. Use `async` only for scripts that do not depend on execution order.

## `{% enqueue_preload %}`

Registers a `<link rel="preload">` for output by `{% header_assets %}`. Preloads are only emitted with header assets.

```liquid
{% enqueue_preload src: "hero.jpg", as: "image", fetchpriority: "high" %}
{% enqueue_preload src: "fonts/brand.woff2", as: "font", type: "font/woff2", crossorigin: true %}
{% enqueue_preload
  src: "hero-1024.jpg",
  as: "image",
  imagesrcset: "hero-640.jpg 640w, hero-1024.jpg 1024w",
  imagesizes: "(max-width: 768px) 100vw, 50vw"
%}
```

Options:

| Option | Description |
| :-- | :-- |
| `src` | Required preload URL or asset path |
| `as` | Required preload type, such as `image`, `font`, `style`, `script`, or `fetch` |
| `type` | MIME type hint |
| `fetchpriority` | Browser priority hint, usually `high`, `low`, or `auto` |
| `media` | Media query for conditional preloads |
| `imagesrcset` | Responsive image candidates |
| `imagesizes` | Responsive image slot sizes |
| `crossorigin` | Boolean; adds `crossorigin` when true |

For exported nested pages, internal relative URLs are automatically prefixed. Absolute URLs are left unchanged.

## `{% header_assets %}` and `{% footer_assets %}`

These tags output the assets registered with the enqueue tags.

`header_assets` outputs:

1. Preloads
2. Header styles, sorted by priority
3. Header scripts, sorted by priority

`footer_assets` outputs:

1. Footer styles, sorted by priority
2. Footer scripts, sorted by priority

```liquid
<head>
  {% theme_settings %}
  {% asset src: "base.css" %}
  {% header_assets %}
</head>
<body>
  ...
  {% asset src: "scripts.js", defer: true %}
  {% footer_assets %}
</body>
```

Keep both tags in `layout.liquid` even if the first version of your theme does not enqueue anything. Future widgets, snippets, or presets can then add assets without changing the layout contract.

## `{% placeholder_image %}`

Outputs a development-safe placeholder image from Widgetizer core or from your theme's `assets/` folder.

```liquid
{% placeholder_image %}
{% placeholder_image aspect: "portrait" %}
{% placeholder_image aspect: "square" %}

{% placeholder_image output: "url" %}
{% placeholder_image src: "placeholder-product.svg" %}
{% placeholder_image aspect: "landscape", class: "hero-placeholder", loading: "lazy" %}
```

Built-in aspects:

| Aspect | Ratio | Notes |
| :-- | :-- | :-- |
| `landscape` | 16:9 | Default |
| `portrait` | 9:16 | Useful for profile/cards |
| `square` | 1:1 | Useful for product/avatar placeholders |

Options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `aspect` | `landscape` | Built-in placeholder aspect |
| `src` | Blank | Custom placeholder in theme `assets/` |
| `output` | `img` | Use `url` to return only the URL |
| `class` | Blank | Adds class to `<img>` output |
| `style` | Blank | Adds inline style to `<img>` output |
| `alt` | `Placeholder` | Alt text |
| `width` / `height` | Blank | Adds dimensions |
| `loading` | Blank | Adds loading strategy |

# SEO, Fonts, and Theme Settings

## `{% seo %}`

`seo` emits the page metadata a published site needs in `<head>`.

```liquid
<head>
  {% seo %}
</head>
```

It expects these context objects, which Widgetizer provides during preview and export:

| Context value | Used for |
| :-- | :-- |
| `page` | Page name, slug, and `page.seo` settings |
| `project` | Site title and public site URL |
| `mediaFiles` | Resolving uploaded social images to their exported public filenames |

`page.seo` can contain:

| Field | Output behavior |
| :-- | :-- |
| `title` | Used as the page title. Falls back to `page.name` |
| `description` | Emits meta description, `og:description`, and `twitter:description` |
| `robots` | Emits robots meta. Defaults to `index,follow` |
| `canonical_url` | Explicit canonical URL. If blank, Widgetizer builds one from `project.siteUrl` and `page.slug` |
| `og_title` | Open Graph and Twitter title. Falls back to the page title |
| `og_type` | Open Graph type. Defaults to `website` |
| `og_image` | Absolute URL or uploaded media path for social image |
| `twitter_card` | Ignored. The card is `summary_large_image` when a social image resolves and `summary` otherwise |

Title behavior:

- `seo.title` is used when present.
- Otherwise `page.name` is used.
- When `project.siteTitle` exists, the final `<title>` becomes `Page title - Site title`.
- On page 2 and later of a page split into pages, the number joins the title: `Page title - 2 - Site title`.

Language alternates:

- On a multilingual site, the tag adds `<link rel="alternate" hreflang>` for each language version of the page, plus `x-default` for the default language, built from [`page.translations`](theme-dev-localization.html#the-language-switcher). Don't emit your own.
- Languages without a version of this page, and versions marked `noindex`, are left out. Nothing is emitted without a Website Address, on a `noindex` page, or on page 2 and later of a page split into pages.

Canonical behavior:

- `seo.canonical_url` wins when present.
- Otherwise the tag uses `project.siteUrl` plus the page's published address, including its language folder and the Clean URLs setting.
- `index` and `home` slugs canonicalize to the site root.
- If `project.siteUrl` is missing or invalid, no canonical tag is emitted.
- On page 2 and later of a page split into pages, the canonical is that page's own address (`seo.canonical_url` applies to page 1 only), and `rel="prev"` / `rel="next"` links point at the neighbouring pages. Those need a site URL too.

Open Graph image behavior:

- Fully qualified `http` or `https` `og_image` values pass through unchanged.
- Uploaded media paths are converted to `{siteUrl}/assets/images/{publicFilename}`.
- Raster images prefer the generated `large` variant when one exists.
- SVG images use the original SVG filename.
- If no absolute URL can be built, `og:image` and `twitter:image` are omitted.
- On collection item pages, an empty social image falls back to the item's `usedAsImage` field (see [Collections](theme-dev-collections.html#item-fields)).

All SEO text is escaped before output. Collection item pages use the same `page.seo` contract after Widgetizer shapes the collection item into a page-like render context.

Structured data behavior:

- The tag also writes one `<script type="application/ld+json">` describing the page to search engines, so a theme that already has `{% seo %}` needs nothing else.
- The homepage describes the website and, when a name is set (public name or Site Title), the organization, person or local business from Project details. Every page gets a web page entry, plus its breadcrumb trail when the trail has two or more entries.
- Item pages of a collection type with a [`structuredData` block](theme-dev-collections.html#structured-data) also describe the item.
- Addresses are the page's own published address, even when `seo.canonical_url` is set.
- If `project.siteUrl` is missing or invalid, no structured data is written.

## `{% fonts %}`

`fonts` outputs font preconnect links and a stylesheet link for selected web fonts.

```liquid
<head>
  {% fonts %}
</head>
```

It reads every setting with `type: "font_picker"`, in any group of `settings.global`. Arch keeps its two in `typography`:

```json
{
  "settings": {
    "global": {
      "typography": [
        {
          "type": "font_picker",
          "id": "heading_font",
          "default": {
            "stack": "\"Playfair Display\", serif",
            "weight": 700
          }
        },
        {
          "type": "font_picker",
          "id": "body_font",
          "default": {
            "stack": "\"Inter\", sans-serif",
            "weight": 400
          }
        }
      ]
    }
  }
}
```

For each `font_picker`, the tag uses the saved `value` first and the schema `default` second. The value must be an object with:

| Property | Description |
| :-- | :-- |
| `stack` | Font stack string from Widgetizer's font list, such as `"Inter", sans-serif` |
| `weight` | Numeric weight to load |

Only web fonts known to Widgetizer's font list are loaded. System font stacks produce no external stylesheet, which is expected.

Special `body_font` behavior:

- If a `font_picker` has id `body_font` and selected weight `400`, Widgetizer also loads the best available bold weight.
- It prefers `700`, then `600`, then `500`.
- This helps theme CSS use real bold text instead of browser-generated faux bold.

Provider behavior:

- Default output uses Google Fonts preconnects and a `fonts.googleapis.com/css2` stylesheet.
- Bunny Fonts output uses `fonts.bunny.net`.
- Bunny Fonts is used when a checkbox setting with id `use_bunny_fonts` is on. The tag finds it by id in any group; Arch keeps it in `advanced`. See [Settings the App Reads by Id](theme-dev-manifest-settings.html#settings-the-app-reads-by-id).

When no selected font needs an external stylesheet, `{% fonts %}` outputs nothing.

## `{% theme_settings %}`

`theme_settings` outputs CSS custom properties for global theme settings.

```liquid
<head>
  {% theme_settings %}
  {% asset src: "base.css" %}
</head>
```

Place it before any CSS that uses the variables. It outputs a style block like:

```html
<style id="theme-settings-styles">
:root {
  --colors-standard_bg_primary: #ffffff;
  --typography-heading_font-family: "Inter", sans-serif;
  --typography-heading_font-weight: 600;
}
</style>
```

For normal settings, a variable is emitted only when the setting has `outputAsCssVar: true`.

```json
{
  "type": "color",
  "id": "standard_bg_primary",
  "default": "#ffffff",
  "outputAsCssVar": true
}
```

Variable naming:

```text
--{group}-{settingId}
```

Examples:

```css
--colors-standard_bg_primary
--style-section_spacing
--typography-heading_scale
```

`range` settings append their configured `unit` when the value is numeric:

```json
{
  "type": "range",
  "id": "section_gap",
  "default": 48,
  "unit": "px",
  "outputAsCssVar": true
}
```

```css
--layout-section_gap: 48px;
```

`font_picker` settings always output variables, even without `outputAsCssVar`:

```css
--typography-heading_font-family: "Playfair Display", serif;
--typography-heading_font-weight: 700;
--typography-body_font-family: "Inter", sans-serif;
--typography-body_font-weight: 400;
--typography-body_font_bold-weight: 700;
```

Values use the saved `value` when present and fall back to `default`. CSS values are lightly cleaned before output so obvious HTML/control characters do not enter the generated CSS variable block.

## `{% custom_css %}`

`custom_css` outputs the `custom_css` theme setting inside a style tag. Like the two script tags below, it finds the setting by id in any group (Arch uses `advanced`), using the saved value and then the default.

```liquid
<head>
  {% custom_css %}
</head>
```

Expected setting:

```json
{
  "type": "code",
  "id": "custom_css",
  "language": "css",
  "default": ""
}
```

Output:

```html
<style id="custom-theme-css">
  /* user CSS */
</style>
```

Place it after your theme stylesheet so user CSS can override theme defaults.

## `{% custom_head_scripts %}`

`custom_head_scripts` outputs the `custom_head_scripts` theme setting as raw HTML.

```liquid
<head>
  {% custom_head_scripts %}
</head>
```

Expected setting:

```json
{
  "type": "code",
  "id": "custom_head_scripts",
  "language": "html",
  "default": ""
}
```

Use it for analytics snippets, verification tags, consent-manager bootstraps, or other user-provided head code. It outputs nothing when the setting is blank.

## `{% custom_footer_scripts %}`

`custom_footer_scripts` outputs the `custom_footer_scripts` theme setting as raw HTML.

```liquid
<body>
  ...
  {% custom_footer_scripts %}
</body>
```

Expected setting:

```json
{
  "type": "code",
  "id": "custom_footer_scripts",
  "language": "html",
  "default": ""
}
```

Place it as the last script-related output before `</body>`.

# Layout Values

These values are available in `layout.liquid`.

| Value | Description |
| :-- | :-- |
| `{{ header | raw }}` | Rendered global header widget HTML |
| `{{ main_content | raw }}` | Rendered page widget HTML |
| `{{ footer | raw }}` | Rendered global footer widget HTML |
| `{{ body_class }}` | Contextual CSS classes for the `<body>` |
| `{{ site_icons }}` | Precomputed favicon, search-result icon, Apple touch icon, and manifest hrefs |

`header`, `main_content`, and `footer` are already-rendered HTML strings, so they must use `| raw`.

The `site_icons` object is usually rendered through a snippet:

```liquid
{% render 'site-icons', site_icons: site_icons %}
```

The icon source is the theme's `favicon` image setting (found by id in any group). Each field is a blank string when there's nothing to link:

| Field | What it is |
| :-- | :-- |
| `primaryIconHref`, `primaryIconType`, `primaryIconSizes` | The main icon: the SVG when the favicon is an SVG, otherwise a 32×32 PNG |
| `legacyIconHref` | 32×32 PNG for browsers without SVG icon support |
| `serpIconHref` | 192×192 PNG, the size search engines show in results. Export only |
| `appleTouchIconHref` | 180×180 Apple touch icon |
| `manifestHref` | Web app manifest. Export only |

Arch's snippet links each one that isn't blank:

```liquid
{% if site_icons.serpIconHref != blank %}
  <link rel="icon" href="{{ site_icons.serpIconHref }}" type="image/png" sizes="192x192">
{% endif %}
```

If you write your own `site-icons` snippet, include `serpIconHref`. On export, Widgetizer generates the icon files and rewrites nested-page paths automatically. It also writes a `favicon.ico` at the site root for browsers and crawlers that request it directly; don't link it, or browsers prefer it over the sharper icons. In the editor preview only the uploaded file itself is linked.

# Snippets and Menus

## Breadcrumbs

Widgetizer builds one breadcrumb trail per page and hands it to your layout as
`page.breadcrumbs`, and to every widget as `globals.breadcrumbs` — so you can put
it in the layout or inside your header widget, whichever suits the design.

```liquid
{% render 'breadcrumbs', class_nav: 'site-breadcrumbs', class_link: 'crumb' %}
```

| Param | Purpose |
| :-- | :-- |
| `class_nav`, `class_list`, `class_item`, `class_link`, `class_current` | Classes for each element |
| `separator` | Text between crumbs. Most themes draw one in CSS instead |
| `home_label` | Replaces the first crumb's label |
| `page_label` | Word before the number on page 2 and later of a page split into pages (default: the `site.breadcrumbs.page` word, "Page" in English) |
| `aria_label` | Accessible name for the nav (default: the `site.breadcrumbs.label` word, "Breadcrumb" in English) |
| `show_home` | Set `false` to drop the first crumb |

It emits `<nav aria-label><ol><li>`, marks the last crumb with `aria-current="page"`,
and renders **nothing at all** when the trail is empty — which is the case on the
homepage (its page 2 and later show `Home › Page 2`), so you do not need to guard the call.
The default words come from the built-in `site.breadcrumbs` dictionary, so they follow the page's
language; override them in your own `site` block. Pass `home_label` only from translated text
(a setting or a `t` word), never a literal.

Prefer your own markup? Loop the array:

```liquid
{% for crumb in page.breadcrumbs %}
  {% if crumb.current %}
    <span aria-current="page">{{ crumb.label }}</span>
  {% else %}
    <a href="{{ crumb.href }}">{{ crumb.label }}</a>
  {% endif %}
{% endfor %}
```

Each entry has `label`, `href`, `canonicalPath` (the un-prefixed `.html` path, handy
for matching), `current` and `home`. On page 2 and later of a page split into pages, the
trail ends with one more crumb for the page number (it carries `pageNumber`), and the page's
own crumb links back to page 1.

**Where the trail comes from.** For a page, the parent page its owner picked in Page
settings — with no parent it is simply `Home › page`. For a collection item, the page
whose listing widget is marked as that collection's main page, or the single page that
lists it. Nothing is guessed from menus or URLs, so a site owner reordering navigation
never changes a breadcrumb.

For an item's trail to find its listing page, the listing widget's schema has to declare
what it lists — see [the `collection` declaration](theme-dev-widgets-blocks.html).

## `{% render 'snippet_name' %}`

Use Liquid's `render` tag to include snippets from `snippets/`.

```liquid
{% render 'icon', icon: 'arrow-right', class: 'nav-icon' %}
{% render 'menu', menu: widget.settings.navigation, class_menu: 'nav' %}
```

A rendered snippet is **isolated**: it sees only the arguments you pass and a small set of render globals, not the calling template's `page`, `widget`, `block`, `theme`, `project`, `item` or `filePath`. Pass every value the snippet needs explicitly:

```liquid
{% render 'language-switcher', translations: page.translations, label: widget.settings.language_switcher_label %}
{% render 'social-icons', social: theme.social, identity: project.identity %}
```

These work inside a snippet with nothing extra passed, because what they need travels with the render: `{% image %}` and `media_meta` (with image text in the page's language), `page_url` / `item_url`, the `collection` filter, `format_date` and `t`. The built-in `breadcrumbs` snippet can be rendered from a snippet too, and the built-in `menu` snippet needs only its `menu` argument. `{% seo %}` reads `page` and `project`, so it belongs in the layout. Asset and enqueue tags work in a snippet but always load from the theme `assets/` folder.

Avoid naming your own variables or snippet arguments `page`, `project`, `widget`, `globals`, `mediaFiles`, `imagePath` or `currentPageData` unless you pass the real value under its own name (`page: page` is fine). Core tags read those names, so `{% assign imagePath = block.settings.image %}` breaks every `{% image %}` after it.

For menu structures and snippet conventions, see [Menus & Snippets](theme-dev-menus-snippets.html).

# Media Tags

## `{% image %}`

`image` renders an uploaded media image as an `<img>` tag or returns the resolved image URL/path.

```liquid
{% image src: widget.settings.heroImage %}
{% image src: widget.settings.heroImage, size: "large" %}
{% image src: widget.settings.heroImage, size: "large", class: "hero-image", lazy: false %}

{% image src: widget.settings.heroImage, output: "path" %}
{% image src: widget.settings.heroImage, size: "large", output: "url" %}
```

Options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `src` | Required | Media filename or uploaded media path from an `image` setting |
| `size` | `medium` | Image variant to use: `small`, `medium`, `large`, or a theme-defined size. Never `thumb` (see below) |
| `class` | Blank | Class for the `<img>` |
| `lazy` | `true` | Adds lazy loading unless `loading` is explicitly set |
| `loading` | Blank | Explicit `loading`, such as `lazy` or `eager` |
| `alt` | Media alt or blank | Override alt text |
| `title` | Media title or blank | Override title text |
| `output` | Full `<img>` | Use `path` or `url` to return only the resolved URL |
| `srcset` | `false` | Generate a responsive `srcset` when enough variants exist |
| `sizes` | Blank | Adds the `sizes` attribute |
| `fetchpriority` | Blank | Adds `fetchpriority`, such as `high`, `low`, or `auto` |
| `decoding` | Blank | Adds `decoding`, such as `async`, `sync`, or `auto` |

> **Never use `size: "thumb"`.** It is only for previews in the media library and is left out of exports, so the image shows in the editor but is missing from the published site. Use `small` for avatars, logos and other small images.

Fallback behavior:

- If `src` is blank, the tag outputs nothing.
- If media metadata is not found, the tag still returns a path based on the filename.
- If media metadata is found, alt/title default to the media library metadata, in the language of the page being rendered. A field with no translation inherits the default language's text (the editor never saves an empty translation, so an emptied field inherits too).
- A non-empty `alt` or `title` you pass wins in every language, so pass only translated text (a setting value or a `t` word).
- Raster images use the requested generated size when available, otherwise the `large` size, otherwise the original.
- SVG images use the original file and do not receive width/height or `srcset`.

Responsive images:

```liquid
{% image
  src: widget.settings.heroImage,
  size: "large",
  srcset: true,
  sizes: "(max-width: 768px) 100vw, 50vw",
  fetchpriority: "high",
  loading: "eager"
%}
```

When `srcset: true` is set, Widgetizer:

- Uses available generated sizes except `thumb`.
- Deduplicates candidates with the same width.
- Sorts candidates by width.
- Adds the original image only when no public `large` variant exists and the original is useful.
- Omits `srcset` when fewer than two useful candidates exist.

Always pair `srcset: true` with a realistic `sizes` value that describes the image's rendered slot width in your layout.

## `{% youtube %}`

`youtube` renders a YouTube iframe, returns an embed URL, or returns a thumbnail URL.

```liquid
{% youtube src: widget.settings.video %}
{% youtube src: widget.settings.video, class: "hero-video" %}
{% youtube src: widget.settings.video, autoplay: true, mute: true, loop: true, controls: false %}

{% youtube src: widget.settings.video, output: "url" %}
{% youtube src: widget.settings.video, output: "thumbnail", quality: "sddefault" %}
```

`src` accepts:

- A `youtube` setting value
- A full YouTube URL
- A bare 11-character YouTube video ID

Supported URL shapes include normal watch URLs, `youtu.be` short URLs, embed URLs, mobile URLs, and gaming URLs.

Options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `src` | Required | YouTube setting value, URL, or video ID |
| `class` | `youtube-embed` | CSS class on the wrapper |
| `width` / `height` | `560` / `315` | Used to compute the aspect ratio |
| `title` | `YouTube video player` | iframe title |
| `loading` | `lazy` | iframe loading strategy |
| `autoplay` | `false` | Adds autoplay |
| `mute` | `false` | Starts muted; recommended when autoplay is true |
| `controls` | `true` | Show player controls |
| `loop` | `false` | Loop playback |
| `modestbranding` | `false` | Reduce YouTube branding |
| `rel` | `true` | Show related videos at the end |
| `start` / `end` | Blank | Start/end time in seconds |
| `output` | iframe | Use `url` or `thumbnail` |
| `quality` | `hqdefault` | Thumbnail quality for `output: "thumbnail"` |

Common thumbnail qualities are `default`, `mqdefault`, `hqdefault`, `sddefault`, and `maxresdefault`.

When the URL or ID is invalid, the tag outputs an HTML comment instead of a broken iframe.

# Export Behavior

During export:

- Theme assets are copied into `assets/` (except `icons.json`, which the icon snippet reads while rendering).
- Widget `.css` and `.js` files that a rendered page enqueued are flattened into the exported `assets/` folder.
- Stylesheet and script URLs get a per-export cache-busting token (see [Asset Sources](#asset-sources)).
- Only media files that are actually used are copied.
- Public generated image variants are copied into `assets/images/`.
- `thumb` variants are skipped.
- Raster originals are copied only when no public `large` variant exists.
- Nested pages receive correct relative prefixes for assets, preloads, images, site icons, and links.

> **Warning:** Always use unique, widget-prefixed filenames (for example `slideshow.css` instead of `styles.css`) to avoid export collisions.
