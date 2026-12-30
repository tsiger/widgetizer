#!/usr/bin/env node
/**
 * App-owned Widgetizer theme validator.
 *
 *   npm run validate:theme -- <theme-folder> [--json] [--strict]
 *
 * Checks a theme folder against what the Widgetizer app actually supports:
 * setting types, Liquid tags/filters and their arguments, editor attributes,
 * starter pages, menus, locales, collections, presets and updates.
 *
 * Uses the app's dependencies, Liquid engine and current source catalog.
 * Static checks do not certify runtime data, browser behavior or visual quality.
 *
 * Exit code: 0 clean, 1 errors found (or warnings with --strict), 2 bad usage.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Hash, TokenKind, toValueSync } from "liquidjs";
import { createLiquidEngine } from "@widgetizer/render-engine";
import { splitAssetRef } from "@widgetizer/core/assetUrl";
import { settingValueProblems } from "@widgetizer/core/settingValues";
import { LISTING_SETTING_IDS, listingSettingsFor } from "@widgetizer/core/listingSettings";
import {
  GUIDANCE_FILE,
  PRESET_GUIDE_HEADINGS,
  WIDGET_GUIDE_HEADINGS,
  backtickedNames,
  parsePresetGuide,
  parseWidgetGuide,
} from "@widgetizer/core/guidance";
import { isValidLanguageCode } from "@widgetizer/core/languages";
import { readThemeImageSizes, themeDisplayName } from "@widgetizer/core/themeManifest";
import { readAreaDeclarations, areaWidgetProblem } from "@widgetizer/core/sharedAreas";
import {
  isValidBlockId,
  isValidWidgetId,
  renderedWidgetOrder,
  RESERVED_WIDGET_IDS,
  WIDGET_ID_MAX_LENGTH,
  WIDGET_ID_RE,
} from "@widgetizer/core/widgetOrder";
import { validateCollectionSchema } from "../packages/builder-server/src/services/collectionService.js";
import { isNewerVersion, sortVersions } from "../packages/builder-server/src/utils/semver.js";
import { findThemeTextProblems } from "../packages/builder-server/src/utils/themeTextChecks.js";
import { sanitizeVideoPath } from "../packages/builder-server/src/services/sanitizationService.js";
import { buildContract } from "./build-theme-skill-contract.js";

// Only a code a site can add can clash, so this starts from the app's own gate,
// which refuses right-to-left languages and numeric regions (`ar`, `es-419`).
// That gate accepts any `xx-anything`, but a real site adds a bare code (`it`)
// or one with a real region or script (`pt-br`, `zh-hant`). Warning only on
// those keeps prefixes like `my-work` quiet.
const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const scriptNames = new Intl.DisplayNames(["en"], { type: "script", fallback: "none" });
// Whether a menu item's link points at a not-found page (a page at address 404),
// at the root or in a language folder (`el/404.html`, `/fr/404`): a template's
// subfolders are copied into the project's pages too. A collection item at 404
// (`news/404.html`) is an ordinary page.
function linksNotFoundPage(link) {
  if (typeof link !== "string") return false;
  const parts = link.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "").split("/");
  const last = parts.pop();
  if (last !== "404" && last !== "404.html") return false;
  return parts.length === 0 || (parts.length === 1 && isValidLanguageCode(parts[0]));
}

function looksLikeLanguageCode(prefix) {
  if (!isValidLanguageCode(prefix)) return false;
  const subtag = prefix.split("-")[1];
  if (subtag === undefined) return true;
  if (/^[a-z]{2}$/.test(subtag)) return regionNames.of(subtag.toUpperCase()) !== undefined;
  if (/^[a-z]{4}$/.test(subtag)) return scriptNames.of(subtag[0].toUpperCase() + subtag.slice(1)) !== undefined;
  return false;
}

export function validateTheme(dir) {
  const contract = buildContract();

  // ---------------------------------------------------------------------------
  // Contract-derived lookups
  // ---------------------------------------------------------------------------

  const SETTING_TYPES = new Set(contract.settingTypes);
  const CUSTOM_TAGS = contract.liquid.customTags;
  const CORE_WIDGETS = contract.coreWidgets;
  const coreWidgetSchemas = new Map();
  const coreWidgetsDir = fileURLToPath(new URL("../packages/core/src/widgets/", import.meta.url));
  const CORE_SNIPPETS = new Set(contract.coreSnippets);
  const CORE_SITE_KEYS = new Set(contract.coreSiteKeys);
  const FONTS = contract.fonts;
  const engine = createLiquidEngine({ strictFilters: true });

  // Names an author might reach for from other systems, and what to use instead.
  const SETTING_TYPE_HINTS = {
    toggle: "checkbox",
    boolean: "checkbox",
    switch: "checkbox",
    string: "text",
    url: "link",
    html: "richtext (sanitized) or code (raw)",
    rich_text: "richtext",
    inline_richtext: "richtext",
    wysiwyg: "richtext",
    liquid: "code",
    image_picker: "image",
    img: "image",
    images: "gallery",
    video_url: "youtube",
    dropdown: "select",
    color_picker: "color",
    colour: "color",
    font: "font_picker",
    slider: "range",
    link_list: "menu",
    navigation: "menu",
    repeater: "blocks on the widget, or a gallery/table field",
    list: "blocks on the widget, or a gallery/table field",
    paragraph: 'header (with a "description")',
    collection: 'a top-level "collection" declaration on the widget schema',
  };
  const FOREIGN_TAG_HINTS = {
    schema: "Widget schemas live in schema.json, not in a {% schema %} tag.",
    section: "Widgetizer has no sections; pages are built from widgets in templates/*.json.",
    sections: "Widgetizer has no section groups; the layout prints {{ header | raw }} and {{ footer | raw }}.",
    style: "Use a plain <style> element, or enqueue a CSS file.",
    stylesheet: "Use a plain <style> element, or enqueue a CSS file.",
    javascript: "Use a plain <script> element, or enqueue a JS file.",
    form: "Use the core-form widget for forms.",
    paginate: 'Pagination comes from the widget schema\'s "collection.perPageSetting" and the `pagination` object.',
    content_for: "The layout prints {{ main_content | raw }}.",
  };
  const FOREIGN_FILTER_HINTS = {
    asset_url: "Use {% asset src: 'file' %} or the enqueue tags.",
    asset_img_url: "Use {% asset src: 'file' %} for theme images.",
    img_url: "Use {% image src: path, size: 'medium', output: 'url' %}.",
    image_url: "Use {% image src: path, size: 'medium', output: 'url' %}.",
    image_tag: "Use {% image src: path %}.",
    img_tag: "Use {% image src: path %}.",
    stylesheet_tag: "Use {% asset src: 'file.css' %} or {% enqueue_style %}.",
    script_tag: "Use {% asset src: 'file.js' %} or {% enqueue_script %}.",
    file_url: "Build file links from `filePath` and the file's basename.",
    link_to: "Write the <a> element directly.",
    translate: "Use the `t` filter.",
    handle: "Use `handleize`.",
    money: "Widgetizer has no price formatting filter.",
    placeholder_svg_tag: "Use {% placeholder_image %}.",
  };
  const FOREIGN_OBJECTS = {
    "section.settings": "Use widget.settings.",
    "section.blocks": "Use widget.blocks with widget.blocksOrder.",
    "section.id": "Use widget.id.",
    "shop.": "Use `project` for site details.",
    "settings.": "Global theme settings are read as theme.<group>.<id>.",
    content_for_header: "Use the layout tags ({% seo %}, {% header_assets %}, ...).",
    content_for_layout: "Use {{ main_content | raw }}.",
    "routes.": "Use the page_url / item_url filters.",
  };

  const SETTING_PROPERTIES = new Set([
    "type",
    "id",
    "label",
    "description",
    "default",
    "defaultKey",
    "required",
    "usedAsTitle",
    "usedAsDate",
    "usedAsImage",
    "options",
    "min",
    "max",
    "step",
    "unit",
    "outputAsCssVar",
    "allow_alpha",
    "allow_source",
    "allow_headings",
    "allow_images",
    "min_height",
    "placeholder",
    "language",
    "rows",
    "size",
    "compact",
    "layout",
    "hide_text",
    "embedOptions",
    "columns",
    "allow_patterns",
  ]);
  const WIDGET_SCHEMA_PROPERTIES = new Set([
    "type",
    "displayName",
    "description",
    "category",
    "aliases",
    "settings",
    "blocks",
    "defaultBlocks",
    "maxBlocks",
    "supportsTransparentHeader",
    "collection",
  ]);
  // The editor adds these two controls to a widget that declares a collection.
  const INJECTED_LISTING_SETTINGS = Object.fromEntries(LISTING_SETTING_IDS.map((id) => [id, "checkbox"]));

  const VERSION_RE = /^\d+\.\d+\.\d+$/;
  const SLUG_RE = /^[a-z0-9-]+$/;
  const TABLE_COLUMN_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
  const RESERVED_COLUMN_IDS = new Set(["__proto__", "constructor", "prototype"]);
  const RAW_SAFE_TYPES = new Set(["richtext", "code"]);

  // ---------------------------------------------------------------------------
  // Reporting
  // ---------------------------------------------------------------------------

  const findings = [];
  const themeRoot = path.resolve(dir);

  function report(level, file, rule, message) {
    const relative = file ? path.relative(themeRoot, file).split(path.sep).join("/") || "." : ".";
    findings.push({ level, file: relative, rule, message });
  }
  const error = (file, rule, message) => report("error", file, rule, message);
  const warn = (file, rule, message) => report("warning", file, rule, message);

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  const exists = (target) => fs.existsSync(target);
  const isDir = (target) => exists(target) && fs.statSync(target).isDirectory();
  const isFile = (target) => exists(target) && fs.statSync(target).isFile();
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  // A name or label that isn't there at all; checkText reports one that isn't text.
  const isAbsent = (value) => value === undefined || value === null;
  const isMissing = (value) => isAbsent(value) || value === "";
  const listDirs = (dir) =>
    isDir(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      : [];
  const listFiles = (dir, extension) =>
    isDir(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && (!extension || entry.name.endsWith(extension)))
          .map((entry) => entry.name)
      : [];

  function readJson(file) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (cause) {
      error(file, "unreadable-file", `Cannot read file: ${cause.message}`);
      return undefined;
    }
    try {
      const value = JSON.parse(text.replace(/^\uFEFF/, ""));
      if (!isObject(value)) {
        error(file, "json-shape", "Expected a JSON object, not an array, primitive or null.");
        return undefined;
      }
      return value;
    } catch (cause) {
      error(file, "invalid-json", `Not valid JSON (${cause.message}). JSON allows no comments and no trailing commas.`);
      return undefined;
    }
  }

  function webpSize(file) {
    const buffer = fs.readFileSync(file);
    if (
      buffer.length < 30 ||
      buffer.toString("ascii", 0, 4) !== "RIFF" ||
      buffer.toString("ascii", 8, 12) !== "WEBP"
    ) {
      return null;
    }
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === "VP8X" && buffer.length >= 30) {
      return {
        width: 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)),
        height: 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)),
      };
    }
    return null;
  }

  function distance(a, b) {
    const row = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      let previous = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const current = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
        previous = current;
      }
    }
    return row[b.length];
  }

  function nearest(name, candidates) {
    let best = null;
    let bestDistance = Math.max(2, Math.floor(name.length / 3)) + 1;
    for (const candidate of candidates) {
      const d = distance(name, candidate);
      if (d < bestDistance) {
        best = candidate;
        bestDistance = d;
      }
    }
    return best;
  }

  const didYouMean = (name, candidates) => {
    const match = nearest(name, candidates);
    return match ? ` Did you mean "${match}"?` : "";
  };

  function valueAt(source, dottedKey) {
    let node = source;
    for (const part of dottedKey.split(".")) {
      if (!isObject(node)) return undefined;
      node = node[part];
    }
    return node;
  }

  function walkStrings(value, visit) {
    if (typeof value === "string") visit(value);
    else if (Array.isArray(value)) value.forEach((entry) => walkStrings(entry, visit));
    else if (isObject(value)) Object.values(value).forEach((entry) => walkStrings(entry, visit));
  }

  // ---------------------------------------------------------------------------
  // Theme state, filled as the theme is read
  // ---------------------------------------------------------------------------

  const theme = {
    manifest: null,
    groups: new Map(), // group name → Map(setting id → setting)
    globalSettingsById: new Map(), // setting id → [setting, ...] across groups
    locale: null, // locales/en.json
    icons: null, // Set of icon names, or null when there is no icons.json
    snippets: new Set(),
    assets: new Set(), // paths relative to assets/, forward slashes
    widgets: new Map(), // type → { dir, file, schema, settings: Map, blocks: Map(type → Map), isGlobal }
    collections: new Map(), // type → { schema, fields: Map(id → setting) }
    imageSizes: new Set(contract.imageSizes),
    usesEnqueue: false,
    // Names guidance files may refer to in backticks, collected as the theme is read.
    pageSlugs: new Set(),
    menuIds: new Set(),
    presetIds: new Set(),
    areas: new Set(), // shared area ids declared in theme.json
  };

  // ---------------------------------------------------------------------------
  // Setting definitions and values
  // ---------------------------------------------------------------------------

  /** Problems with `value` as a value for `setting`; an empty list when it fits. */
  function valueProblems(setting, value) {
    const problems = settingValueProblems(setting, value, {
      icons: theme.icons,
      fonts: FONTS,
      isVideoPath: (path) => sanitizeVideoPath(path) === path,
    });
    if (setting.type === "icon" && typeof value === "string" && problems.length && theme.icons) problems[0] += `.${didYouMean(value, theme.icons)}`;
    return problems;
  }

  /**
   * Validate an array of setting definitions (theme group, widget, block, or collection).
   * Returns Map(id → setting) for the value-bearing settings.
   */
  function checkSettingDefinitions(file, settings, where) {
    const byId = new Map();
    if (settings === undefined) return byId;
    if (!Array.isArray(settings)) {
      error(file, "settings-shape", `${where}: "settings" must be an array of setting definitions.`);
      return byId;
    }

    settings.forEach((setting, index) => {
      const label = `${where} setting #${index + 1}${setting?.id ? ` ("${setting.id}")` : ""}`;
      if (!isObject(setting)) {
        error(file, "settings-shape", `${label} must be an object.`);
        return;
      }
      if (!SETTING_TYPES.has(setting.type)) {
        const hint = SETTING_TYPE_HINTS[setting.type];
        error(
          file,
          "unknown-setting-type",
          `${label}: "${setting.type}" is not a Widgetizer setting type.` +
            (hint ? ` Use ${hint}.` : didYouMean(String(setting.type), SETTING_TYPES)) +
            ` Supported: ${[...SETTING_TYPES].join(", ")}.`,
        );
        return;
      }

      for (const key of Object.keys(setting)) {
        if (!SETTING_PROPERTIES.has(key)) {
          const hint = key === "info" ? ' Use "description".' : key === "name" ? ' Use "label".' : "";
          warn(file, "unknown-setting-property", `${label}: "${key}" is not a setting property the app reads.${hint}`);
        }
      }

      if (isMissing(setting.label)) {
        error(file, "setting-label", `${label} needs a "label".`);
      }
      if (setting.type === "header") return;

      if (typeof setting.id !== "string" || setting.id === "") {
        error(file, "setting-id", `${label} needs an "id".`);
        return;
      }
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(setting.id)) {
        warn(
          file,
          "setting-id",
          `${label}: use letters, digits and underscores so Liquid can read it as settings.${setting.id}.`,
        );
      }
      if (byId.has(setting.id)) {
        error(file, "duplicate-setting-id", `${where}: setting id "${setting.id}" is used more than once.`);
      }
      byId.set(setting.id, setting);

      if (setting.type === "select" || setting.type === "radio") {
        const options = setting.options;
        if (!Array.isArray(options) || options.length === 0) {
          error(file, "setting-options", `${label} needs a non-empty "options" array of { "value", "label" }.`);
        } else if (
          options.some((option) => !isObject(option) || option.value === undefined || isAbsent(option.label))
        ) {
          error(file, "setting-options", `${label}: every option needs a "value" and a "label".`);
        }
      }
      if (setting.type === "range" && (typeof setting.min !== "number" || typeof setting.max !== "number")) {
        error(file, "setting-range", `${label} needs numeric "min" and "max".`);
      }
      if (setting.type === "table") checkTableColumns(file, setting, label);
      if (setting.outputAsCssVar !== undefined && where.startsWith("widget")) {
        warn(file, "css-var-scope", `${label}: "outputAsCssVar" only works on global theme settings in theme.json.`);
      }

      if (setting.default !== undefined) {
        for (const problem of valueProblems(setting, setting.default)) {
          error(file, "setting-default", `${label}: default ${problem}.`);
        }
      }
      if (setting.defaultKey !== undefined) checkSiteKey(file, setting.defaultKey, `${label} defaultKey`);
    });
    return byId;
  }

  function checkTableColumns(file, setting, label) {
    const columns = setting.columns;
    if (!Array.isArray(columns) || columns.length === 0) {
      error(file, "table-columns", `${label} needs a non-empty "columns" array.`);
      return;
    }
    const seen = new Set();
    for (const column of columns) {
      if (
        !isObject(column) ||
        typeof column.id !== "string" ||
        !TABLE_COLUMN_ID_RE.test(column.id) ||
        RESERVED_COLUMN_IDS.has(column.id)
      ) {
        error(
          file,
          "table-columns",
          `${label}: column ids must match ${TABLE_COLUMN_ID_RE} (found ${JSON.stringify(column?.id)}).`,
        );
        continue;
      }
      if (seen.has(column.id)) error(file, "table-columns", `${label}: column id "${column.id}" is used twice.`);
      seen.add(column.id);
      if (column.type !== "text")
        error(file, "table-columns", `${label}: column "${column.id}" must have type "text".`);
    }
  }

  /** Check a stored settings object (template instance, preset item, preset override) against definitions. */
  function checkSettingValues(file, values, definitions, where, { unknownIsError = true } = {}) {
    if (values === undefined) return;
    if (!isObject(values)) {
      error(
        file,
        "settings-shape",
        `${where}: "settings" must be an object keyed by setting id (definitions are arrays, stored values are objects).`,
      );
      return;
    }
    for (const [id, value] of Object.entries(values)) {
      const setting = definitions.get(id);
      if (!setting) {
        const message = `${where}: "${id}" is not a setting of this ${where.includes("block") ? "block" : "widget"}.${didYouMean(id, definitions.keys())}`;
        if (unknownIsError) error(file, "unknown-setting", message);
        else warn(file, "unknown-setting", message);
        continue;
      }
      for (const problem of valueProblems(setting, value)) {
        error(file, "setting-value", `${where}: "${id}" ${problem}.`);
      }
    }
  }

  function checkSiteKey(file, key, where) {
    if (typeof key !== "string" || key === "") {
      error(file, "translation-key", `${where} must be a visitor-string key such as "site.common.next".`);
      return;
    }
    const dotted = key.startsWith("site.") ? key.slice(5) : key;
    const inTheme = typeof valueAt(theme.locale?.site, dotted) === "string";
    if (!inTheme && !CORE_SITE_KEYS.has(`site.${dotted}`)) {
      error(
        file,
        "unknown-translation-key",
        `${where}: "${key}" is not in locales/en.json under "site" (and is not a core string). An unknown key renders as its last word.`,
      );
    }
  }

  function checkLabelKeys(file, json, locale = theme.locale) {
    walkStrings(json, (value) => {
      if (!value.startsWith("tTheme:")) return;
      const key = value.slice("tTheme:".length);
      if (typeof valueAt(locale, key) !== "string") {
        error(file, "unknown-label-key", `"${value}" has no matching string in locales/en.json (expected at ${key}).`);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Liquid scanning
  // ---------------------------------------------------------------------------

  /** Replace string-literal contents with underscores so punctuation inside them is ignored. Length is preserved. */
  const maskStrings = (text) =>
    text.replace(/'[^']*'|"[^"]*"/g, (literal) => literal[0] + "_".repeat(literal.length - 2) + literal[0]);

  function literalValue(token) {
    return token && [TokenKind.Quoted, TokenKind.Number, TokenKind.Literal].includes(token.kind)
      ? token.content
      : undefined;
  }

  function tagArguments(tag) {
    const hash = tag.node.hash || new Hash(tag.args);
    return Object.entries(hash.hash).map(([key, token]) => ({
      key,
      value: token?.getText() ?? "",
      literal: literalValue(token),
    }));
  }

  function scanLiquid(source, file) {
    const templates = engine.parse(source, file);
    const tags = [];
    const outputs = [];
    const visit = (nodes) => {
      for (const node of nodes) {
        const token = node.token;
        const line = token.getPosition()[0];
        if (token.kind === TokenKind.Tag) {
          const name = token.name;
          if (!["raw", "comment", "#", "liquid"].includes(name)) {
            tags.push({ name, args: token.content.slice(name.length).trim(), line, node });
          }
          // App hash tags expose their parsed arguments to LiquidJS's scope analysis.
          // This annotates this parse only; the runtime tag implementations stay unchanged.
          if (Object.hasOwn(CUSTOM_TAGS, name) && node.hash && !node.arguments) {
            node.arguments = () => Object.values(node.hash.hash).filter(Boolean);
          }
          if (name === "echo") outputs.push({ body: token.content.slice(name.length).trim(), line, node });
        } else if (token.kind === TokenKind.Output) {
          outputs.push({ body: token.content, line, node });
        }
        // Each snippet is checked separately in its own scope. Do not follow includes here.
        if (node.children) visit(toValueSync(node.children(false, true)));
      }
    };
    visit(templates);
    return { tags, outputs, analysis: engine.analyzeSync(templates, { partials: false }) };
  }

  /**
   * @param {string} file
   * @param {object} context
   *   kind: "layout" | "widget" | "snippet" | "item-template"
   *   widget: the widget record, for kind "widget"
   */
  function checkLiquid(file, context) {
    const source = fs.readFileSync(file, "utf8");
    let parsed;
    try {
      parsed = scanLiquid(source, file);
    } catch (cause) {
      const unknownTag = cause.message.match(/tag ["']?([\w-]+)["']? not found/);
      const unknownFilter = cause.message.match(/undefined filter: ([\w-]+)/);
      const rule = unknownTag ? "unknown-tag" : unknownFilter ? "unknown-filter" : "liquid-syntax";
      const hint = unknownTag
        ? FOREIGN_TAG_HINTS[unknownTag[1]]
        : unknownFilter
          ? FOREIGN_FILTER_HINTS[unknownFilter[1]]
          : "";
      error(file, rule, `${cause.message}${hint ? ` ${hint}` : ""}`);
      return null;
    }
    const { tags, outputs, analysis } = parsed;
    const at = (line) => `line ${line}: `;
    const widget = context.widget;

    for (const tag of tags) {
      if (tag.name === "layout" || tag.name === "block") {
        warn(
          file,
          "unsupported-tag",
          `${at(tag.line)}{% ${tag.name} %} is not part of the theme contract; layout.liquid is the only layout.`,
        );
      }
      if (tag.name === "include") {
        warn(
          file,
          "prefer-render",
          `${at(tag.line)}use {% render %} instead of {% include %}; pass what the snippet needs as arguments.`,
        );
      }

      if (tag.name === "render" || tag.name === "include") checkRenderTag(file, tag, at);
      if (Object.hasOwn(CUSTOM_TAGS, tag.name)) checkCustomTag(file, tag, context, at);
      if (tag.name === "for" && /\bin\s+widget\.blocks\b(?!Order)/.test(tag.args)) {
        error(
          file,
          "block-order",
          `${at(tag.line)}loop over widget.blocksOrder and read widget.blocks[id]; looping widget.blocks ignores the order the author set.`,
        );
      }
    }

    // Literal visitor-string keys are app data, beyond Liquid's syntax checks.
    for (const piece of [
      ...tags.map((tag) => ({ text: tag.args, line: tag.line })),
      ...outputs.map((output) => ({ text: output.body, line: output.line })),
    ]) {
      // Literal visitor-string keys: 'site.x.y' | t
      for (const match of piece.text.matchAll(/(['"])([\w.-]+)\1\s*\|\s*t\b(?![\w])/g)) {
        checkSiteKey(file, match[2], `${at(piece.line)}t filter`);
      }
    }
    checkReferences(file, analysis, context, at);

    for (const output of outputs) checkOutput(file, output, context, at);

    if (context.kind === "widget") {
      if (!/data-widget-id\s*=\s*["']\{\{-?\s*widget\.id\s*-?\}\}["']/.test(source)) {
        error(
          file,
          "editor-attributes",
          'The widget\'s outer element needs data-widget-id="{{ widget.id }}" or the editor cannot select or update it.',
        );
      }
      if (!/data-widget-type\s*=/.test(source)) {
        warn(
          file,
          "editor-attributes",
          "The widget's outer element should carry data-widget-type (its type) beside data-widget-id; the editor uses it to tell the site's header and footer from page widgets.",
        );
      }
      if (widget.blocks.size > 0) {
        if (!/widget\.blocksOrder/.test(source)) {
          warn(file, "block-order", "The schema declares blocks but the template never reads widget.blocksOrder.");
        } else if (!/data-block-id/.test(source)) {
          warn(
            file,
            "editor-attributes",
            "Each rendered block needs data-block-id set to its id so the editor can select it.",
          );
        }
      }
    }
    return { tags, outputs, source };
  }

  function checkRenderTag(file, tag, at) {
    const literal = typeof tag.node.file === "string" ? tag.node.file : literalValue(tag.node.file);
    if (typeof literal !== "string") return;
    const name = literal.replace(/\.liquid$/, "");
    if (!theme.snippets.has(name) && !CORE_SNIPPETS.has(name)) {
      error(
        file,
        "missing-snippet",
        `${at(tag.line)}snippet "${name}" does not exist in snippets/ (core snippets: ${[...CORE_SNIPPETS].join(", ")}).${didYouMean(name, [...theme.snippets, ...CORE_SNIPPETS])}`,
      );
    }
    if (name === "icon" && theme.icons) {
      const icon = tagArguments(tag).find((argument) => argument.key === "icon");
      if (icon && typeof icon.literal === "string" && icon.literal !== "" && !theme.icons.has(icon.literal)) {
        warn(
          file,
          "unknown-icon",
          `${at(tag.line)}icon "${icon.literal}" is not in assets/icons.json.${didYouMean(icon.literal, theme.icons)}`,
        );
      }
    }
  }

  function checkCustomTag(file, tag, context, at) {
    const allowed = CUSTOM_TAGS[tag.name];
    const args = tagArguments(tag);
    const named = new Map(args.filter((argument) => argument.key).map((argument) => [argument.key, argument]));
    const tagLabel = `{% ${tag.name} %}`;

    if (allowed.length === 0) {
      if (args.length > 0) warn(file, "tag-arguments", `${at(tag.line)}${tagLabel} takes no arguments.`);
      return;
    }
    for (const key of named.keys()) {
      if (!allowed.includes(key)) {
        error(
          file,
          "unknown-tag-argument",
          `${at(tag.line)}${tagLabel} has no "${key}" argument. It accepts: ${allowed.join(", ")}.${didYouMean(key, allowed)}`,
        );
      }
    }
    if (args.some((argument) => argument.value === "")) {
      error(file, "tag-arguments", `${at(tag.line)}${tagLabel} takes named values, e.g. {% ${tag.name} src: ... %}.`);
    }
    if (!named.has("src")) {
      if (tag.name !== "placeholder_image")
        error(file, "tag-arguments", `${at(tag.line)}${tagLabel} needs "src"; without it the tag prints nothing.`);
    }
    if (tag.name === "enqueue_preload" && !named.has("as")) {
      error(file, "tag-arguments", `${at(tag.line)}${tagLabel} needs "as" (image, style, script, font...).`);
    }
    for (const flag of ["defer", "async", "theme", "lazy", "srcset", "autoplay", "controls", "mute", "loop"]) {
      const argument = named.get(flag);
      if (argument && typeof argument.literal === "string" && allowed.includes(flag)) {
        error(file, "tag-arguments", `${at(tag.line)}${tagLabel} "${flag}" must be true or false without quotes.`);
      }
    }

    const src = named.get("src");
    const srcLiteral = src && typeof src.literal === "string" ? splitAssetRef(src.literal).path : null;

    if (tag.name === "image") {
      const size = named.get("size");
      if (size && typeof size.literal === "string" && !theme.imageSizes.has(size.literal)) {
        warn(
          file,
          "image-size",
          `${at(tag.line)}image size "${size.literal}" is not a default size (${[...theme.imageSizes].join(", ")}); a picture without that size shows its large copy, or the original when it has none.`,
        );
      }
      if (srcLiteral !== null && srcLiteral !== "" && !srcLiteral.startsWith("/uploads/images/")) {
        error(
          file,
          "image-source",
          `${at(tag.line)}{% image %} only loads media-library images. For a file in the theme's assets/ use {% asset src: '${srcLiteral}' %}.`,
        );
      }
    }

    if (tag.name === "enqueue_style" || tag.name === "enqueue_script") {
      theme.usesEnqueue = true;
      if (srcLiteral === null) return;
      const shared = named.get("theme")?.literal === true || context.kind !== "widget";
      if (shared) {
        if (!theme.assets.has(srcLiteral))
          error(file, "missing-asset", `${at(tag.line)}"${srcLiteral}" does not exist in the theme's assets/ folder.`);
      } else {
        if (srcLiteral.includes("/")) {
          warn(
            file,
            "widget-asset-path",
            `${at(tag.line)}keep widget CSS/JS at the widget's root; export copies it by file name only.`,
          );
        }
        if (!isFile(path.join(context.widget.dir, srcLiteral))) {
          const inAssets = theme.assets.has(srcLiteral);
          error(
            file,
            "missing-asset",
            `${at(tag.line)}"${srcLiteral}" does not exist beside this widget's template.` +
              (inAssets ? " It is in assets/: add `theme: true`." : ""),
          );
        } else {
          context.widget.enqueued.add(srcLiteral);
        }
      }
    }

    if (tag.name === "asset" && srcLiteral !== null) {
      if (context.kind === "widget") {
        if (/\.(css|js)$/.test(srcLiteral)) {
          warn(
            file,
            "asset-in-widget",
            `${at(tag.line)}inside a widget use {% enqueue_style %} / {% enqueue_script %}; a direct {% asset %} is not added to the export.`,
          );
        }
      } else if (!theme.assets.has(srcLiteral)) {
        error(file, "missing-asset", `${at(tag.line)}"${srcLiteral}" does not exist in the theme's assets/ folder.`);
      }
    }

    if (tag.name === "placeholder_image") {
      const aspect = named.get("aspect");
      if (
        aspect &&
        typeof aspect.literal === "string" &&
        !["landscape", "portrait", "square"].includes(aspect.literal)
      ) {
        warn(
          file,
          "tag-arguments",
          `${at(tag.line)}placeholder aspect "${aspect.literal}" is not landscape, portrait or square.`,
        );
      }
      if (srcLiteral !== null && !theme.assets.has(srcLiteral)) {
        error(file, "missing-asset", `${at(tag.line)}"${srcLiteral}" does not exist in the theme's assets/ folder.`);
      }
    }
  }

  /** Setting types declared under `id` anywhere a non-widget `.settings.<id>` could point. */
  function typesForLooseSetting(id, widget) {
    const types = new Set();
    const sources = [];
    if (widget) sources.push(...widget.blocks.values());
    else for (const record of theme.widgets.values()) sources.push(record.settings, ...record.blocks.values());
    for (const collection of theme.collections.values()) sources.push(collection.fields);
    for (const source of sources) if (source.has(id)) types.add(source.get(id).type);
    return types;
  }

  function checkReferences(file, analysis, context, at) {
    const widget = context.widget;
    for (const [needle, hint] of Object.entries(FOREIGN_OBJECTS)) {
      const parts = needle.replace(/\.$/, "").split(".");
      // Snippet parameters are supplied by their caller; arbitrary names are valid.
      if (context.kind === "snippet") continue;
      for (const reference of analysis.globals[parts[0]] || []) {
        if (parts.every((part, index) => reference.segments[index] === part)) {
          error(
            file,
            "foreign-object",
            `${at(reference.location.row)}"${needle.replace(/\.$/, "")}" is not a supplied Widgetizer object. ${hint}`,
          );
        }
      }
    }

    for (const reference of Object.values(analysis.variables).flat()) {
      const [owner, group, id] = reference.segments;
      if (typeof id !== "string") continue; // Computed keys need runtime data.
      const prefix = at(reference.location.row);
      if (owner === "widget" && group === "settings" && widget) {
        if (widget.settings.has(id) || (widget.schema.collection && Object.hasOwn(INJECTED_LISTING_SETTINGS, id)))
          continue;
        error(
          file,
          "unknown-setting",
          `${prefix}widget.settings.${id} is not declared in this widget's schema.json.${didYouMean(id, widget.settings.keys())}`,
        );
      } else if (group === "settings" && owner !== "widget" && owner !== "section" && context.kind !== "snippet") {
        if (typesForLooseSetting(id, widget).size === 0) {
          warn(
            file,
            "unknown-setting",
            `${prefix}${owner}.settings.${id} does not match a known block or collection field; verify the value supplied at runtime.`,
          );
        }
      }
    }

    for (const reference of analysis.globals.theme || []) {
      const [, group, id] = reference.segments;
      if (typeof group !== "string") continue;
      const settings = theme.groups.get(group);
      if (!settings) {
        error(
          file,
          "unknown-theme-setting",
          `${at(reference.location.row)}theme.${group}: theme.json has no settings group "${group}".${didYouMean(group, theme.groups.keys())}`,
        );
      } else if (typeof id === "string" && !settings.has(id) && !["size", "first", "last"].includes(id)) {
        error(
          file,
          "unknown-theme-setting",
          `${at(reference.location.row)}theme.${group}.${id} is not a setting in theme.json.${didYouMean(id, settings.keys())}`,
        );
      }
    }
  }

  function checkOutput(file, output, context, at) {
    const masked = maskStrings(output.body);
    const initial = output.node.value.initial.postfix;
    const props = initial.length === 1 ? initial[0].props : undefined;
    const base = props?.every((token) => [TokenKind.Word, TokenKind.Quoted].includes(token.kind))
      ? props.map((token) => token.content).join(".")
      : masked.split("|")[0].trim();
    const filters = output.node.value.filters.map((filter) => filter.name);
    const isRaw = filters.includes("raw");
    const neutralised = filters.some((filter) =>
      ["escape", "escape_once", "strip_html", "rte_text", "url_encode", "handleize"].includes(filter),
    );

    const isArea = /^shared_areas\.\w+$/.test(base);
    if (context.kind === "layout" && (["header", "main_content", "footer"].includes(base) || isArea) && !isRaw) {
      error(file, "layout-raw", `${at(output.line)}{{ ${base} }} is rendered HTML; print it with {{ ${base} | raw }}.`);
    }

    const reference = base.match(/^([a-zA-Z_]\w*)\.settings\.([a-zA-Z_]\w*)$/);
    if (!reference) return;
    const [, owner, id] = reference;

    let types;
    if (owner === "widget" && context.widget) {
      const setting = context.widget.settings.get(id);
      types = new Set(setting ? [setting.type] : []);
    } else if (context.kind !== "snippet") {
      types = typesForLooseSetting(id, context.widget);
    } else {
      return;
    }
    if (types.size === 0) return;

    const allPlain = [...types].every((type) => !RAW_SAFE_TYPES.has(type));
    const allRich = [...types].every((type) => type === "richtext");
    if (isRaw && allPlain && !neutralised) {
      error(
        file,
        "raw-on-plain-text",
        `${at(output.line)}${base} is a ${[...types].join("/")} setting; "| raw" would print visitor-unsafe HTML. Remove raw, or make the setting richtext.`,
      );
    }
    if (
      !isRaw &&
      allRich &&
      !filters.some((filter) =>
        ["strip_html", "rte_text", "rte_blank", "truncate", "truncatewords", "size"].includes(filter),
      )
    ) {
      warn(
        file,
        "richtext-without-raw",
        `${at(output.line)}${base} is richtext; without "| raw" its HTML shows as text.`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // theme.json, locales, icons, assets, snippets
  // ---------------------------------------------------------------------------

  function loadManifest() {
    const file = path.join(themeRoot, "theme.json");
    if (!isFile(file)) {
      error(file, "required-file", "theme.json is required.");
      return;
    }
    const manifest = readJson(file);
    if (!isObject(manifest)) return;
    theme.manifest = manifest;

    for (const key of ["name", "version", "author"]) {
      if (!manifest[key]) error(file, "manifest", `"${key}" is required.`);
    }
    if (manifest.version && !VERSION_RE.test(String(manifest.version))) {
      error(
        file,
        "manifest",
        `version "${manifest.version}" must be digits.digits.digits, for example 1.0.0 (no "v", no suffix).`,
      );
    }

    const settings = manifest.settings;
    if (settings !== undefined && !isObject(settings)) {
      error(file, "manifest", '"settings" must be an object.');
      return;
    }
    const global = settings?.global;
    if (global !== undefined && !isObject(global)) {
      error(file, "manifest", '"settings.global" must be an object of group name → array of settings.');
      return;
    }

    for (const [group, definitions] of Object.entries(global || {})) {
      const byId = checkSettingDefinitions(file, definitions, `theme group "${group}"`);
      theme.groups.set(group, byId);
      for (const [id, setting] of byId) {
        if (!theme.globalSettingsById.has(id)) theme.globalSettingsById.set(id, []);
        theme.globalSettingsById.get(id).push(setting);
      }
    }
    for (const [id, definitions] of theme.globalSettingsById) {
      if (definitions.length > 1) {
        warn(
          file,
          "duplicate-setting-id",
          `global setting id "${id}" appears in more than one group; preset overrides are a flat id map and would change all of them, and where the app reads a setting by id (custom_css, favicon, …) it takes only the copy in that setting's usual group, or none.`,
        );
      }
    }

    const imageSizes = readThemeImageSizes(manifest);
    for (const problem of imageSizes.problems) warn(file, "image-sizes", problem);
    if (imageSizes.sizes) theme.imageSizes = new Set(["thumb", ...Object.keys(imageSizes.sizes)]);
    const declarations = readAreaDeclarations(manifest);
    for (const problem of declarations.problems) error(file, "shared-areas", problem);
    theme.areas = new Set(declarations.areas.map((area) => area.id));
    checkLabelKeys(file, manifest);
  }

  function loadLocales() {
    const dir = path.join(themeRoot, "locales");
    const english = path.join(dir, "en.json");
    if (!isFile(english)) {
      warn(
        english,
        "locales",
        'locales/en.json is missing. Add at least {} plus "global.<group>.name" for each theme settings group.',
      );
      return;
    }
    theme.locale = readJson(english) || {};
    for (const name of listFiles(dir, ".json")) {
      if (name !== "en.json") readJson(path.join(dir, name));
    }
  }

  function checkGroupNames() {
    if (!theme.locale) return;
    for (const group of theme.groups.keys()) {
      if (typeof valueAt(theme.locale, `global.${group}.name`) !== "string") {
        warn(
          path.join(themeRoot, "locales", "en.json"),
          "group-name",
          `Add "global.${group}.name"; the editor shows it as the settings group's title.`,
        );
      }
    }
  }

  function loadIcons() {
    const file = path.join(themeRoot, "assets", "icons.json");
    if (!isFile(file)) return;
    const data = readJson(file);
    if (!isObject(data)) return;
    const names = new Set();
    const add = (icons) => {
      for (const [name, icon] of Object.entries(icons)) {
        names.add(name);
        if (!isObject(icon) || typeof icon.body !== "string" || !icon.body.trim().startsWith("<svg")) {
          error(file, "icons", `icon "${name}" must be { "body": "<svg ...>...</svg>" }.`);
        }
      }
    };
    if (isObject(data.icons)) add(data.icons);
    else if (isObject(data.groups)) Object.values(data.groups).forEach((group) => isObject(group) && add(group));
    else
      error(
        file,
        "icons",
        'icons.json needs either "icons": { name: { body } } or "groups": { Group: { name: { body } } }.',
      );
    theme.icons = names;
  }

  function loadAssets() {
    const root = path.join(themeRoot, "assets");
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else theme.assets.add(path.relative(root, full).split(path.sep).join("/"));
      }
    };
    if (isDir(root)) walk(root);
  }

  function loadSnippets() {
    for (const name of listFiles(path.join(themeRoot, "snippets"), ".liquid")) {
      theme.snippets.add(name.replace(/\.liquid$/, ""));
    }
  }

  // ---------------------------------------------------------------------------
  // Collections
  // ---------------------------------------------------------------------------

  /**
   * The checks one collection's schema passes, wherever it comes from: the
   * theme's own collection-types/ or an update layered over it. `prefixes` maps
   * each item-page prefix already seen to its collection, so a repeat is
   * reported; `locale` is the en.json its tTheme: labels resolve against, and
   * `skipLabels` skips them when that file could not be read (its own finding says so).
   * Returns the collection's fields.
   */
  function checkCollectionSchema(file, folder, schema, { hasTemplate, templateFile, prefixes, locale, skipLabels }) {
    if (typeof schema.type !== "string" || !SLUG_RE.test(schema.type)) {
      error(file, "collection-type", `"type" must match ${SLUG_RE}.`);
    } else if (schema.type !== folder) {
      error(file, "collection-type", `"type" is "${schema.type}" but the folder is "${folder}"; they must match.`);
    }
    if ("blocks" in schema)
      error(
        file,
        "collection-schema",
        "Collections have no blocks; items are flat records. Use a gallery or table field for repeated content.",
      );

    const fields = checkSettingDefinitions(file, schema.settings ?? [], "collection");
    if (!Array.isArray(schema.settings)) error(file, "collection-schema", '"settings" must be an array of fields.');
    for (const setting of Array.isArray(schema.settings) ? schema.settings : []) {
      for (const key of ["multiple", "repeater", "blocks"]) {
        if (isObject(setting) && key in setting)
          error(file, "collection-schema", `field "${setting.id}": "${key}" is not supported.`);
      }
    }

    const validation = validateCollectionSchema(schema, folder);
    for (const message of validation.errors) error(file, "collection-schema", message);

    if (schema.hasItemPages) {
      const prefix = schema.slugPrefix ?? schema.type;
      if (typeof prefix !== "string" || !SLUG_RE.test(prefix) || prefix === "assets") {
        error(file, "collection-prefix", `slugPrefix "${prefix}" must match ${SLUG_RE} and cannot be "assets".`);
      } else {
        if (prefix === "page")
          warn(
            file,
            "collection-prefix",
            'slugPrefix "page" is where a homepage split into pages publishes its copies (page/2.html, page/3.html and so on). A site that splits its homepage cannot export while this collection exists. Use a different prefix.',
          );
        // A site's additional languages publish into folders named by their codes,
        // and the theme cannot know which ones a site adds: a site using this code
        // cannot add the language, and an update bringing this collection in is refused.
        if (looksLikeLanguageCode(prefix))
          warn(
            file,
            "collection-prefix",
            `slugPrefix "${prefix}" has the shape of a language code. A site with a "${prefix}" language publishes its pages in the same ${prefix}/ folder, so it cannot add that language, and updates that bring this collection in are refused. Use a longer prefix.`,
          );
        if (prefixes.has(prefix))
          error(
            file,
            "collection-prefix",
            `slugPrefix "${prefix}" is also used by collection "${prefixes.get(prefix)}".`,
          );
        prefixes.set(prefix, schema.type);
      }
      if (!hasTemplate) {
        error(templateFile, "required-file", '"hasItemPages" is true, so this collection needs a template.liquid.');
      }
    }

    if (!skipLabels) checkLabelKeys(file, schema, locale);
    return fields;
  }

  function loadCollections() {
    const root = path.join(themeRoot, "collection-types");
    const prefixes = new Map();

    for (const folder of listDirs(root)) {
      const dir = path.join(root, folder);
      const file = path.join(dir, "schema.json");
      if (!isFile(file)) {
        error(file, "required-file", `collection-types/${folder}/ needs a schema.json.`);
        continue;
      }
      const schema = readJson(file);
      if (!isObject(schema)) continue;

      const templateFile = path.join(dir, "template.liquid");
      const fields = checkCollectionSchema(file, folder, schema, {
        hasTemplate: isFile(templateFile),
        templateFile,
        prefixes,
        locale: theme.locale,
      });
      theme.collections.set(folder, { schema, fields, dir });
    }
  }

  // ---------------------------------------------------------------------------
  // Widgets
  // ---------------------------------------------------------------------------

  function loadWidget(dir, folder, isGlobal) {
    const file = path.join(dir, "schema.json");
    const template = path.join(dir, "widget.liquid");
    if (!isFile(file)) error(file, "required-file", `Widget "${folder}" needs a schema.json.`);
    if (!isFile(template)) error(template, "required-file", `Widget "${folder}" needs a widget.liquid.`);
    if (!isFile(file)) return;

    const schema = readJson(file);
    if (!isObject(schema)) return;

    if (schema.type !== folder)
      error(
        file,
        "widget-type",
        `"type" is ${JSON.stringify(schema.type)} but the folder is "${folder}"; they must match.`,
      );
    if (!isGlobal && (folder === "header" || folder === "footer")) {
      error(file, "widget-type", `"${folder}" is reserved for the global widget at widgets/global/${folder}/.`);
    }
    if (folder.startsWith("core-"))
      error(file, "widget-type", 'Widget types starting with "core-" are reserved for the app\'s own widgets.');
    if (isMissing(schema.displayName))
      warn(file, "widget-name", 'Add a "displayName"; the editor shows it in the widget picker.');
    for (const key of Object.keys(schema)) {
      if (!WIDGET_SCHEMA_PROPERTIES.has(key))
        warn(file, "unknown-schema-property", `"${key}" is not a widget schema property the app reads.`);
    }

    const settings = checkSettingDefinitions(file, schema.settings, "widget");
    const blocks = new Map();
    if (schema.blocks !== undefined) {
      if (!Array.isArray(schema.blocks)) error(file, "blocks-shape", '"blocks" must be an array of block definitions.');
      else {
        for (const block of schema.blocks) {
          if (!isObject(block) || typeof block.type !== "string" || block.type === "") {
            error(file, "blocks-shape", 'Every block definition needs a "type".');
            continue;
          }
          if (blocks.has(block.type)) error(file, "blocks-shape", `Block type "${block.type}" is defined twice.`);
          if (isAbsent(block.displayName))
            warn(file, "widget-name", `Block "${block.type}" should have a "displayName".`);
          if ("blocks" in block) error(file, "blocks-shape", `Block "${block.type}": blocks cannot contain blocks.`);
          blocks.set(block.type, checkSettingDefinitions(file, block.settings, `widget block "${block.type}"`));
        }
      }
    }

    if (schema.maxBlocks !== undefined && (typeof schema.maxBlocks !== "number" || schema.maxBlocks < 0)) {
      error(file, "blocks-shape", '"maxBlocks" must be a number (0 or omitted means unlimited).');
    }
    if (schema.defaultBlocks !== undefined) {
      if (!Array.isArray(schema.defaultBlocks))
        error(file, "blocks-shape", '"defaultBlocks" must be an array of block instances.');
      else {
        schema.defaultBlocks.forEach((instance, index) => {
          const where = `defaultBlocks[${index}] block`;
          const definitions = blocks.get(instance?.type);
          if (!definitions) {
            error(
              file,
              "unknown-block-type",
              `${where}: "${instance?.type}" is not a block type of this widget.${didYouMean(String(instance?.type), blocks.keys())}`,
            );
            return;
          }
          checkSettingValues(file, instance.settings, definitions, where);
          for (const [id, key] of Object.entries(instance.defaultKeys || {})) {
            if (!definitions.has(id))
              error(
                file,
                "unknown-setting",
                `${where}: defaultKeys "${id}" is not a setting of block "${instance.type}".`,
              );
            checkSiteKey(file, key, `${where} defaultKeys.${id}`);
          }
        });
      }
    }

    if (schema.collection !== undefined) {
      const declaration = schema.collection;
      if (!isObject(declaration) || typeof declaration.type !== "string") {
        error(file, "collection-listing", '"collection" must be { "type": "<collection type>" }.');
      } else {
        if (!theme.collections.has(declaration.type)) {
          error(
            file,
            "collection-listing",
            `"collection.type" is "${declaration.type}", but collection-types/${declaration.type}/ does not exist.${didYouMean(declaration.type, theme.collections.keys())}`,
          );
        }
        if (declaration.perPageSetting !== undefined) {
          const perPage = settings.get(declaration.perPageSetting);
          if (!perPage)
            error(
              file,
              "collection-listing",
              `"collection.perPageSetting" names "${declaration.perPageSetting}", which is not a setting of this widget.`,
            );
          else if (!["number", "range"].includes(perPage.type))
            error(
              file,
              "collection-listing",
              `"collection.perPageSetting" must name a number setting; "${declaration.perPageSetting}" is ${perPage.type}.`,
            );
        }
        for (const id of Object.keys(INJECTED_LISTING_SETTINGS)) {
          if (settings.has(id))
            warn(
              file,
              "collection-listing",
              `Do not define "${id}" yourself; the editor adds it to a collection widget.`,
            );
        }
      }
    }

    checkLabelKeys(file, schema);
    theme.widgets.set(folder, { dir, file, template, schema, settings, blocks, isGlobal, enqueued: new Set() });
  }

  function loadWidgets() {
    const root = path.join(themeRoot, "widgets");
    for (const folder of listDirs(root)) {
      if (folder === "global") continue;
      loadWidget(path.join(root, folder), folder, false);
    }
    for (const folder of listDirs(path.join(root, "global"))) {
      if (folder !== "header" && folder !== "footer") {
        warn(
          path.join(root, "global", folder),
          "widget-type",
          `widgets/global/ only holds "header" and "footer"; "${folder}" will not be used.`,
        );
        continue;
      }
      loadWidget(path.join(root, "global", folder), folder, true);
    }
  }

  function checkWidgetAssets() {
    // Export copies widget CSS/JS into one shared assets/ folder by file name.
    const owners = new Map();
    for (const name of theme.assets) {
      if (!name.includes("/") && /\.(css|js)$/.test(name)) owners.set(name, "assets/");
    }
    for (const [type, widget] of theme.widgets) {
      for (const name of listFiles(widget.dir).filter((file) => /\.(css|js)$/.test(file))) {
        const where = `widgets/${widget.isGlobal ? "global/" : ""}${type}/`;
        if (owners.has(name)) {
          error(
            path.join(widget.dir, name),
            "asset-name-collision",
            `"${name}" also exists in ${owners.get(name)}. Export copies widget files by name into one folder, so names must be unique (e.g. ${type}-${name}).`,
          );
        } else {
          owners.set(name, where);
        }
        if (!widget.enqueued.has(name)) {
          warn(
            path.join(widget.dir, name),
            "unused-widget-asset",
            `"${name}" is never enqueued by this widget's template, so it will not load or export.`,
          );
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Menus and starter pages
  // ---------------------------------------------------------------------------

  function checkMenus(dir) {
    const ids = new Set();
    for (const name of listFiles(dir, ".json")) {
      const file = path.join(dir, name);
      const menu = readJson(file);
      if (!isObject(menu)) continue;
      const id = name.replace(/\.json$/, "");
      ids.add(id);
      theme.menuIds.add(id);
      if (menu.id !== id) warn(file, "menu", `"id" should be "${id}" to match the file name.`);
      if (typeof menu.name !== "string" || menu.name === "")
        warn(file, "menu", 'Add a "name"; the editor lists menus by it.');
      if (!Array.isArray(menu.items)) {
        error(file, "menu", '"items" must be an array.');
        continue;
      }
      const walk = (items, depth) => {
        for (const item of items) {
          if (!isObject(item) || typeof item.label !== "string" || typeof item.link !== "string") {
            error(
              file,
              "menu",
              'Every menu item needs "label" and "link" strings (a link *setting* uses "text" and "href"; a menu item does not).',
            );
            continue;
          }
          if (depth === 4)
            warn(file, "menu", `"${item.label}" is a fourth level; the core menu snippet renders three.`);
          // The page at address 404 is the site's not-found page: it answers 404
          // wherever it is linked, so a starter menu must not link it.
          if (linksNotFoundPage(item.link))
            error(
              file,
              "menu",
              `"${item.label}" links the "404 - Not found" page, which always answers 404. Remove it from the menu.`,
            );
          if (item.items !== undefined && !Array.isArray(item.items))
            error(file, "menu", `"${item.label}": "items" must be an array.`);
          else if (item.items) walk(item.items, depth + 1);
        }
      };
      walk(menu.items, 1);
    }
    return ids;
  }

  function definitionsForInstance(type) {
    const widget = theme.widgets.get(type);
    if (widget)
      return {
        settings: widget.settings,
        blocks: widget.blocks,
        maxBlocks: widget.schema.maxBlocks,
        collection: widget.schema.collection,
      };
    if (Object.hasOwn(CORE_WIDGETS, type)) {
      if (theme.manifest?.useCoreWidgets === false) return null;
      if (!coreWidgetSchemas.has(type)) {
        coreWidgetSchemas.set(
          type,
          JSON.parse(fs.readFileSync(path.join(coreWidgetsDir, type, "schema.json"), "utf8")),
        );
      }
      const core = coreWidgetSchemas.get(type);
      const asMap = (settings = []) =>
        new Map(settings.filter((setting) => setting.type !== "header").map((setting) => [setting.id, setting]));
      return {
        settings: asMap(core.settings),
        blocks: new Map((core.blocks || []).map((block) => [block.type, asMap(block.settings)])),
        maxBlocks: core.maxBlocks,
        core: true,
      };
    }
    return null;
  }

  function checkLinkTargets(file, where, definitions, values, pageSlugs, menuIds) {
    for (const [id, value] of Object.entries(isObject(values) ? values : {})) {
      const setting = definitions.get(id);
      if (!setting) continue;
      if (pageSlugs && setting.type === "link" && isObject(value) && typeof value.href === "string") {
        const page = value.href.match(/^([a-z0-9-]+)\.html(?:[#?].*)?$/);
        if (page && !pageSlugs.has(page[1])) {
          warn(
            file,
            "broken-link",
            `${where}: "${id}" links to ${value.href}, but there is no ${page[1]}.json page in this templates folder.`,
          );
        }
      }
      if (menuIds && setting.type === "menu" && typeof value === "string" && value !== "" && !menuIds.has(value)) {
        warn(file, "missing-menu", `${where}: "${id}" names menu "${value}", but menus/${value}.json does not exist.`);
      }
    }
  }

  function checkWidgetInstance(file, key, instance, pageSlugs, menuIds, { global = false, where = `widget "${key}"` } = {}) {
    if (!isObject(instance) || typeof instance.type !== "string") {
      error(file, "template-shape", `${where} needs a "type".`);
      return;
    }
    if (!global && (instance.type === "header" || instance.type === "footer")) {
      error(
        file,
        "template-shape",
        `${where}: "${instance.type}" is a global widget and belongs in templates/global/${instance.type}.json, not on a page.`,
      );
      return;
    }
    const definitions = definitionsForInstance(instance.type);
    if (!definitions) {
      const candidates = [...theme.widgets.keys(), ...Object.keys(CORE_WIDGETS)];
      error(
        file,
        "unknown-widget-type",
        `${where}: there is no widget "${instance.type}" in this theme${theme.manifest?.useCoreWidgets === false ? " (core widgets are switched off)" : ""}.${didYouMean(instance.type, candidates)}`,
      );
      return;
    }

    const settingDefinitions = new Map(definitions.settings);
    // The same listing controls the editor and the assistant offer this widget.
    for (const setting of listingSettingsFor({ collection: definitions.collection })) settingDefinitions.set(setting.id, setting);
    checkSettingValues(file, instance.settings, settingDefinitions, where);
    checkLinkTargets(file, where, settingDefinitions, instance.settings, pageSlugs, menuIds);

    const blocks = instance.blocks;
    const order = instance.blocksOrder;
    if (blocks === undefined && order === undefined) return;
    if (!isObject(blocks ?? {}) || !Array.isArray(order ?? [])) {
      error(
        file,
        "template-shape",
        `${where}: "blocks" must be an object keyed by block id and "blocksOrder" an array of those ids.`,
      );
      return;
    }
    const blockMap = blocks ?? {};
    const orderList = order ?? [];
    checkIds(file, `${where}: block`, [...Object.keys(blockMap), ...orderList], isValidBlockId);
    if (new Set(orderList).size !== orderList.length)
      error(file, "template-shape", `${where}: blocksOrder contains duplicate ids.`);
    for (const id of orderList) {
      if (typeof id === "string" && !Object.hasOwn(blockMap, id))
        error(file, "template-shape", `${where}: blocksOrder lists "${id}", which is not in "blocks".`);
    }
    for (const [id, block] of Object.entries(blockMap)) {
      if (!orderList.includes(id))
        warn(file, "template-shape", `${where}: block "${id}" is not in blocksOrder, so it will not render.`);
      const blockWhere = `${where} block "${id}"`;
      const blockDefinitions = definitions.blocks.get(block?.type);
      if (!blockDefinitions) {
        error(
          file,
          "unknown-block-type",
          `${blockWhere}: "${block?.type}" is not a block type of widget "${instance.type}".${didYouMean(String(block?.type), definitions.blocks.keys())}`,
        );
        continue;
      }
      checkSettingValues(file, block.settings, blockDefinitions, blockWhere);
      checkLinkTargets(file, blockWhere, blockDefinitions, block.settings, pageSlugs, menuIds);
    }
    if (
      typeof definitions.maxBlocks === "number" &&
      definitions.maxBlocks > 0 &&
      orderList.length > definitions.maxBlocks
    ) {
      warn(
        file,
        "template-shape",
        `${where} has ${orderList.length} blocks; the widget's maxBlocks is ${definitions.maxBlocks}.`,
      );
    }
  }

  /**
   * Report each id in `ids` that breaks the id rule (see @widgetizer/core/widgetOrder),
   * once: widget and block ids become HTML ids, the editor's data-widget-id lookups
   * and text in a theme's own CSS and scripts.
   */
  function checkIds(file, label, ids, isValid) {
    for (const id of new Set(ids)) {
      if (isValid(id)) continue;
      let why = `must start with a letter or digit and use only letters, digits, "_" and "-" (${WIDGET_ID_RE})`;
      if (typeof id !== "string") why = "must be a string";
      else if (RESERVED_WIDGET_IDS.includes(id) && isValid === isValidWidgetId)
        why = `names the site's ${id}, which renders as its own; a page or area widget renders nowhere under it`;
      else if (id.length > WIDGET_ID_MAX_LENGTH) why = `is longer than ${WIDGET_ID_MAX_LENGTH} characters`;
      else if (WIDGET_ID_RE.test(id)) why = "is a built-in JavaScript property name";
      error(file, "widget-id", `${label} id ${JSON.stringify(id)} ${why}.`);
    }
  }

  /**
   * A page's or area's widgets and their order: the shape, ids, repeats, and what
   * renders. A missing order renders the widgets as written; an empty one renders
   * none. Returns false when the shape is unusable.
   */
  function checkWidgetList(file, widgets, order, holder) {
    if (!isObject(widgets) || (order !== undefined && !Array.isArray(order))) {
      error(
        file,
        "template-shape",
        `${holder} hold "widgets" (an object keyed by widget id) and "widgetsOrder" (an array of those ids).`,
      );
      return false;
    }
    checkIds(file, "Widget", [...Object.keys(widgets), ...(order ?? [])], isValidWidgetId);
    if (order === undefined) {
      if (Object.keys(widgets).length > 0)
        warn(
          file,
          "template-shape",
          'There is no "widgetsOrder", so the widgets render in the order they are written; list their ids in "widgetsOrder" to set it.',
        );
      return true;
    }
    // A repeated id would render the same widget again.
    if (new Set(order).size !== order.length) error(file, "template-shape", "widgetsOrder contains duplicate ids.");
    // An entry that isn't a string was reported above.
    for (const id of order) {
      if (typeof id === "string" && !Object.hasOwn(widgets, id))
        error(file, "template-shape", `widgetsOrder lists "${id}", which is not in "widgets".`);
    }
    for (const id of Object.keys(widgets)) {
      if (!order.includes(id))
        warn(file, "template-shape", `Widget "${id}" is not in widgetsOrder, so it will not render.`);
    }
    return true;
  }

  /** Widget ids of an area template, or none when it isn't one. */
  function areaWidgetIds(file) {
    const area = readJson(file);
    return isObject(area) && isObject(area.widgets) ? Object.keys(area.widgets) : [];
  }

  /**
   * @param {string} dir - the templates/ folder checked
   * @param {Set<string>} menuIds
   * @param {{ inheritedAreasDir?: string }} [options] - for a preset with its own
   *   templates: the theme's area templates, used for each area the preset doesn't supply
   */
  function checkTemplates(dir, menuIds, { inheritedAreasDir } = {}) {
    const pageFiles = listFiles(dir, ".json");
    const pageSlugs = new Set(pageFiles.map((name) => name.replace(/\.json$/, "")));
    for (const slug of pageSlugs) theme.pageSlugs.add(slug);
    // Widget id → the page templates that use it, for the clash check below.
    const pageWidgetIds = new Map();

    for (const name of pageFiles) {
      const file = path.join(dir, name);
      const page = readJson(file);
      if (!isObject(page)) continue;
      const slug = name.replace(/\.json$/, "");

      if (typeof page.name !== "string" || page.name === "")
        error(
          file,
          "template-shape",
          'A page needs a "name" (it is the page title source; there is no "title" property).',
        );
      if (page.slug !== slug)
        error(
          file,
          "template-shape",
          `"slug" is ${JSON.stringify(page.slug)} but the file is ${name}; they must match.`,
        );
      if (!SLUG_RE.test(slug) || slug === "page")
        error(file, "template-shape", `Page slug "${slug}" must match ${SLUG_RE} and cannot be "page".`);
      if (slug === "404" && typeof page.seo?.robots === "string" && !page.seo.robots.includes("noindex"))
        warn(
          file,
          "template-shape",
          'The "404 - Not found" page is always hidden from search engines; its robots setting is ignored.',
        );
      for (const foreign of ["sections", "order", "title", "layout"]) {
        if (foreign in page)
          error(
            file,
            "template-shape",
            `"${foreign}" is not a page property. Pages use "name", "slug", "widgets" and "widgetsOrder".`,
          );
      }

      const widgets = page.widgets ?? {};
      if (!checkWidgetList(file, widgets, page.widgetsOrder, "Pages")) continue;
      for (const [id, instance] of Object.entries(widgets)) {
        checkWidgetInstance(file, id, instance, pageSlugs, menuIds);
        pageWidgetIds.set(id, [...(pageWidgetIds.get(id) ?? []), file]);
      }
      const paginating = renderedWidgetOrder(widgets, page.widgetsOrder).filter(
        (id) => widgets[id]?.settings?.paginate === true,
      );
      if (paginating.length > 1) error(file, "pagination", "Only one widget per page may paginate.");
    }

    for (const type of ["header", "footer"]) {
      const file = path.join(dir, "global", `${type}.json`);
      if (!isFile(file)) continue;
      const instance = readJson(file);
      if (!isObject(instance)) continue;
      if ("widgets" in instance || "widgetsOrder" in instance) {
        error(
          file,
          "template-shape",
          `templates/global/${type}.json holds one widget instance ("type", "settings", optional "blocks"/"blocksOrder"), not a page's "widgets" map.`,
        );
        continue;
      }
      if (instance.type !== type) error(file, "template-shape", `"type" must be "${type}".`);
      else if (!theme.widgets.get(type)?.isGlobal)
        error(file, "unknown-widget-type", `There is no widgets/global/${type}/ to render this.`);
      else checkWidgetInstance(file, type, instance, pageSlugs, menuIds, { global: true });
    }

    // Starting content for shared areas: one ordered widget list per area.
    const areasDir = path.join(dir, "global", "areas");
    for (const name of listFiles(areasDir, ".json")) {
      const file = path.join(areasDir, name);
      const id = name.replace(/\.json$/, "");
      if (!theme.areas.has(id))
        warn(
          file,
          "shared-areas",
          `theme.json declares no shared area "${id}", so this starting content is never used.${didYouMean(id, theme.areas)}`,
        );
      const area = readJson(file);
      if (!isObject(area)) continue;
      const widgets = area.widgets ?? {};
      if (!checkWidgetList(file, widgets, area.widgetsOrder, "Shared areas")) continue;
      for (const [widgetId, instance] of Object.entries(widgets)) {
        const problem = areaWidgetProblem(instance);
        if (problem) error(file, "shared-areas", `widget "${widgetId}": ${problem}`);
        else checkWidgetInstance(file, widgetId, instance, pageSlugs, menuIds);
      }
    }

    // Every area renders on every page, so an id an area uses must not be a page's
    // or another area's: the page would hold two widgets with one HTML id, and the
    // editor would mix them up. A preset's own area replaces the theme's.
    const areaFiles = new Map(listFiles(areasDir, ".json").map((name) => [name, path.join(areasDir, name)]));
    if (inheritedAreasDir) {
      for (const name of listFiles(inheritedAreasDir, ".json"))
        if (!areaFiles.has(name)) areaFiles.set(name, path.join(inheritedAreasDir, name));
    }
    const areaWidgetOwner = new Map();
    for (const [name, file] of areaFiles) {
      const areaId = name.replace(/\.json$/, "");
      for (const widgetId of areaWidgetIds(file)) {
        for (const pageFile of pageWidgetIds.get(widgetId) ?? [])
          error(
            pageFile,
            "widget-id",
            `Widget id ${JSON.stringify(widgetId)} is also a widget of the shared area "${areaId}", which renders on every page; give one of them another id.`,
          );
        const otherArea = areaWidgetOwner.get(widgetId);
        if (otherArea)
          error(
            file,
            "widget-id",
            `Widget id ${JSON.stringify(widgetId)} is also a widget of the shared area "${otherArea}"; both render on every page, so give one of them another id.`,
          );
        else areaWidgetOwner.set(widgetId, areaId);
      }
    }
    return pageSlugs;
  }

  // ---------------------------------------------------------------------------
  // Guidance files (insights.md): what the AI assistant reads about the theme
  // ---------------------------------------------------------------------------

  const NAME_RE = /^[a-z][a-z0-9_-]{2,}$/;
  const RECIPE_MEDIA_TYPES = new Set(["image", "gallery", "file", "video"]);

  /**
   * Every name a guidance file may put in backticks: section and block types,
   * setting ids and option values, collection types and fields, starter pages,
   * menus and presets. Prose-looking tokens (spaces, dots, capitals) are not checked.
   */
  // Value words guidance writes in backticks that are not names of anything.
  const GUIDANCE_LITERALS = ["true", "false", "null", "yes", "no", "href", "text", "target", "stack", "weight"];

  function knownNames() {
    const names = new Set([
      ...GUIDANCE_LITERALS,
      ...theme.pageSlugs,
      ...theme.menuIds,
      ...theme.presetIds,
      ...theme.collections.keys(),
    ]);
    const addSettings = (settings) => {
      for (const setting of settings.values()) {
        names.add(setting.id);
        for (const option of Array.isArray(setting.options) ? setting.options : []) {
          const value = isObject(option) ? option.value : option;
          if (typeof value === "string") names.add(value);
        }
      }
    };
    for (const settings of theme.groups.values()) addSettings(settings);
    for (const [type, widget] of theme.widgets) {
      names.add(type);
      addSettings(widget.settings);
      for (const [blockType, settings] of widget.blocks) {
        names.add(blockType);
        addSettings(settings);
      }
    }
    for (const collection of theme.collections.values()) addSettings(collection.fields);
    for (const type of Object.keys(CORE_WIDGETS)) {
      names.add(type);
      const definitions = definitionsForInstance(type);
      if (!definitions) continue;
      addSettings(definitions.settings);
      for (const [blockType, settings] of definitions.blocks) {
        names.add(blockType);
        addSettings(settings);
      }
    }
    for (const id of Object.keys(INJECTED_LISTING_SETTINGS)) names.add(id);
    return names;
  }

  function checkGuideReferences(file, markdown, extra = []) {
    const names = knownNames();
    for (const name of extra) names.add(name);
    for (const name of backtickedNames(markdown)) {
      if (!NAME_RE.test(name) || names.has(name)) continue;
      warn(
        file,
        "guidance-reference",
        `\`${name}\` is not a section type, block type, setting, option, page, menu, collection or preset of this theme.${didYouMean(name, names)}`,
      );
    }
  }

  /** A recipe's example is a section as the editor stores it, minus ids: it must fit the widget's schema. */
  function checkRecipe(file, type, widget, recipe) {
    const where = `recipe "${recipe.name}"`;
    if (recipe.error) {
      error(file, "guidance-recipe", `${where}: ${recipe.error}.`);
      return;
    }
    const example = recipe.example;
    if (example.type !== undefined && example.type !== type)
      error(file, "guidance-recipe", `${where}: "type" is ${JSON.stringify(example.type)}; this file belongs to "${type}".`);
    for (const key of Object.keys(example)) {
      if (!["type", "settings", "blocks"].includes(key))
        warn(file, "guidance-recipe", `${where}: "${key}" is not part of a section; an example holds "type", "settings" and "blocks".`);
    }
    if (example.blocks !== undefined && !Array.isArray(example.blocks)) {
      error(file, "guidance-recipe", `${where}: "blocks" must be an array of { "type", "settings" } in order.`);
      return;
    }
    // A recipe is applied to any site, and uploads belong to one site's library:
    // the recipe's notes name the images it needs instead.
    const definitions = definitionsForInstance(type);
    const rejectMedia = (values, settings, at) => {
      for (const id of Object.keys(isObject(values) ? values : {})) {
        const settingType = settings?.get(id)?.type;
        if (RECIPE_MEDIA_TYPES.has(settingType))
          error(
            file,
            "guidance-recipe",
            `${where}${at}: "${id}" is ${settingType === "image" ? "an" : "a"} ${settingType} setting. Leave uploads out of examples and name the needed ${settingType === "gallery" ? "images" : settingType} in the recipe's notes.`,
          );
      }
    };
    rejectMedia(example.settings, definitions?.settings, "");
    (Array.isArray(example.blocks) ? example.blocks : []).forEach((block, index) =>
      rejectMedia(block?.settings, definitions?.blocks.get(block?.type), ` block ${index + 1}`),
    );

    const blocks = {};
    const blocksOrder = [];
    (example.blocks ?? []).forEach((block, index) => {
      const id = `block-${index + 1}`;
      blocks[id] = isObject(block) ? { type: block.type, settings: block.settings } : block;
      blocksOrder.push(id);
    });
    const instance = { type, settings: example.settings, ...(example.blocks ? { blocks, blocksOrder } : {}) };
    checkWidgetInstance(file, recipe.name, instance, null, null, { global: widget.isGlobal, where });
  }

  function checkWidgetGuides() {
    for (const [type, widget] of theme.widgets) {
      const file = path.join(widget.dir, GUIDANCE_FILE);
      if (!isFile(file)) continue;
      const guide = parseWidgetGuide(fs.readFileSync(file, "utf8"));
      checkGuideReferences(file, guide.text);
      if (!guide.structured) {
        warn(
          file,
          "guidance-structure",
          `Older free-form guidance: only its first paragraph is served as the section's purpose. Restructure it under ${WIDGET_GUIDE_HEADINGS.map((heading) => `## ${heading}`).join(", ")}.`,
        );
        continue;
      }
      if (guide.missing.length)
        warn(file, "guidance-structure", `Missing ${guide.missing.map((heading) => `## ${heading}`).join(" and ")}.`);
      if (guide.extraHeadings.length)
        warn(
          file,
          "guidance-structure",
          `${guide.extraHeadings.map((heading) => `## ${heading}`).join(", ")} will not be served. Keys, options and defaults come from schema.json; put what a schema cannot say under the fixed headings.`,
        );
      const names = new Set();
      for (const recipe of guide.recipes) {
        if (names.has(recipe.name)) error(file, "guidance-recipe", `Two recipes are named "${recipe.name}".`);
        names.add(recipe.name);
        checkRecipe(file, type, widget, recipe);
      }
    }
  }

  function checkThemeGuide() {
    const file = path.join(themeRoot, GUIDANCE_FILE);
    if (!isFile(file)) return;
    const text = fs.readFileSync(file, "utf8");
    if (!text.trim()) {
      warn(file, "guidance-structure", "The theme guide is empty.");
      return;
    }
    checkGuideReferences(file, text);
  }

  function checkPresetGuide(file, pageSlugs, menuIds) {
    const guide = parsePresetGuide(fs.readFileSync(file, "utf8"));
    if (!guide.title) warn(file, "guidance-structure", "Start with a # heading naming the preset.");
    if (guide.missing.length)
      error(
        file,
        "guidance-structure",
        `A preset guide needs ${PRESET_GUIDE_HEADINGS.map((heading) => `## ${heading}`).join(", ")}; missing ${guide.missing.map((heading) => `## ${heading}`).join(" and ")}.`,
      );
    if (guide.extraHeadings.length)
      warn(file, "guidance-structure", `${guide.extraHeadings.map((heading) => `## ${heading}`).join(", ")} will not be served.`);
    checkGuideReferences(file, guide.text, [...pageSlugs, ...menuIds]);
  }

  // ---------------------------------------------------------------------------
  // Layout, presets, updates, package
  // ---------------------------------------------------------------------------

  function checkLayout() {
    const file = path.join(themeRoot, "layout.liquid");
    if (!isFile(file)) {
      error(file, "required-file", "layout.liquid is required.");
      return;
    }
    const parsed = checkLiquid(file, { kind: "layout" });
    if (!parsed) return;
    const { tags, outputs } = parsed;
    const hasTag = (name) => tags.some((tag) => tag.name === name);
    const prints = (name) => outputs.some((output) => maskStrings(output.body).split("|")[0].trim() === name);

    if (!prints("main_content"))
      error(file, "layout", "The layout must print {{ main_content | raw }} or pages render empty.");
    for (const type of ["header", "footer"]) {
      if (theme.widgets.get(type)?.isGlobal && !prints(type))
        warn(file, "layout", `The theme has a global ${type} but the layout never prints {{ ${type} | raw }}.`);
    }
    if (!prints("body_class"))
      warn(file, "layout", 'Add class="{{ body_class }}" to <body>; the app uses it for page and state classes.');
    const printedAreas = new Set(
      outputs
        .map((output) => maskStrings(output.body).split("|")[0].trim().match(/^shared_areas\.(\w+)$/)?.[1])
        .filter(Boolean),
    );
    for (const id of theme.areas) {
      if (!printedAreas.has(id))
        warn(
          file,
          "shared-areas",
          `theme.json declares the shared area "${id}" but the layout never prints {{ shared_areas.${id} | raw }}, so its content never shows.`,
        );
    }
    for (const id of printedAreas) {
      if (!theme.areas.has(id))
        warn(
          file,
          "shared-areas",
          `The layout prints shared_areas.${id}, but theme.json declares no such area, so it is always empty.${didYouMean(id, theme.areas)}`,
        );
    }
    if (!hasTag("seo"))
      warn(file, "layout", "Add {% seo %} in <head>; it prints the title, meta, canonical and structured data.");
    if (!hasTag("header_assets") || !hasTag("footer_assets")) {
      const message =
        "The layout needs both {% header_assets %} (in <head>) and {% footer_assets %} (before </body>) to print enqueued CSS and JS.";
      if (theme.usesEnqueue) error(file, "layout", message);
      else warn(file, "layout", message);
    }
    const hasCssVars = [...theme.groups.values()].some((group) =>
      [...group.values()].some((setting) => setting.outputAsCssVar || setting.type === "font_picker"),
    );
    if (hasCssVars && !hasTag("theme_settings"))
      warn(
        file,
        "layout",
        "Settings use outputAsCssVar or font pickers, but the layout has no {% theme_settings %} to print them.",
      );
    if (
      [...theme.groups.values()].some((group) => [...group.values()].some((setting) => setting.type === "font_picker")) &&
      !hasTag("fonts")
    ) {
      warn(file, "layout", "The theme has font pickers, but the layout has no {% fonts %} to load the chosen fonts.");
    }
    for (const [tag, id] of [
      ["custom_css", "custom_css"],
      ["custom_head_scripts", "custom_head_scripts"],
      ["custom_footer_scripts", "custom_footer_scripts"],
    ]) {
      if (theme.globalSettingsById.has(id) && !hasTag(tag))
        warn(file, "layout", `theme.json defines "${id}" but the layout has no {% ${tag} %}, so it does nothing.`);
    }
  }

  /** Theme and preset screenshots share one 4:5 portrait WebP spec (720×900). */
  function checkScreenshot(file, width, height) {
    if (!isFile(file)) return;
    const size = webpSize(file);
    if (!size) error(file, "screenshot", "screenshot.webp is not a valid WebP file.");
    else if (size.width !== width || size.height !== height) {
      warn(file, "screenshot", `screenshot.webp is ${size.width}×${size.height}; use ${width}×${height}.`);
    }
  }

  /** @returns {Set<string>} the preset ids presets.json lists (none when it can't be read) */
  function checkPresets(rootMenuIds) {
    const root = path.join(themeRoot, "presets");
    if (!isDir(root)) return new Set();
    const file = path.join(root, "presets.json");
    if (!isFile(file)) {
      error(file, "required-file", "presets/ needs a presets.json registry.");
      return new Set();
    }
    const registry = readJson(file);
    if (!isObject(registry) || !Array.isArray(registry.presets)) {
      error(file, "presets", '"presets" must be an array of { "id", "name", "description" }.');
      return new Set();
    }
    const ids = new Set();
    for (const preset of registry.presets) {
      if (!isObject(preset) || typeof preset.id !== "string" || isAbsent(preset.name)) {
        error(file, "presets", 'Every preset needs an "id" and a "name".');
        continue;
      }
      if (ids.has(preset.id)) error(file, "presets", `Preset id "${preset.id}" is listed twice.`);
      ids.add(preset.id);
      theme.presetIds.add(preset.id);
    }
    if (registry.default !== undefined && !ids.has(registry.default))
      error(file, "presets", `"default" is "${registry.default}", which is not a listed preset.`);

    for (const folder of listDirs(root)) {
      if (!ids.has(folder))
        warn(
          path.join(root, folder),
          "presets",
          `presets/${folder}/ is not listed in presets.json, so it cannot be chosen.`,
        );
    }
    for (const id of ids) {
      const dir = path.join(root, id);
      if (!isDir(dir)) {
        if (id !== registry.default)
          warn(
            file,
            "presets",
            `Preset "${id}" has no presets/${id}/ folder; it silently falls back to the theme's own templates and settings.`,
          );
        continue;
      }
      if (isDir(path.join(dir, "collection-types")))
        error(
          path.join(dir, "collection-types"),
          "presets",
          "A preset cannot contain collection-types/; collection definitions belong to the theme.",
        );

      checkScreenshot(path.join(dir, "screenshot.webp"), 720, 900);

      const overridesFile = path.join(dir, "preset.json");
      if (isFile(overridesFile)) {
        const overrides = readJson(overridesFile);
        if (isObject(overrides)) {
          if (!isObject(overrides.settings ?? {}))
            error(overridesFile, "presets", '"settings" must be a flat object of global setting id → value.');
          for (const [settingId, value] of Object.entries(isObject(overrides.settings) ? overrides.settings : {})) {
            const definitions = theme.globalSettingsById.get(settingId);
            if (!definitions) {
              warn(
                overridesFile,
                "unknown-setting",
                `"${settingId}" is not a global setting in theme.json, so this override does nothing.${didYouMean(settingId, theme.globalSettingsById.keys())}`,
              );
              continue;
            }
            for (const problem of valueProblems(definitions[0], value))
              error(overridesFile, "setting-value", `"${settingId}" ${problem}.`);
          }
        }
      }

      const menuIds = isDir(path.join(dir, "menus")) ? checkMenus(path.join(dir, "menus")) : rootMenuIds;
      // A preset with its own templates replaces the theme's pages and inherits
      // each area it doesn't supply.
      const pageSlugs = isDir(path.join(dir, "templates"))
        ? checkTemplates(path.join(dir, "templates"), menuIds, {
            inheritedAreasDir: path.join(themeRoot, "templates", "global", "areas"),
          })
        : checkTemplates(path.join(themeRoot, "templates"), menuIds);
      if (isFile(path.join(dir, GUIDANCE_FILE))) checkPresetGuide(path.join(dir, GUIDANCE_FILE), pageSlugs, menuIds);

      for (const type of listDirs(path.join(dir, "collections"))) {
        const collection = theme.collections.get(type);
        const itemsDir = path.join(dir, "collections", type);
        if (!collection) {
          error(itemsDir, "presets", `Preset items for "${type}", but collection-types/${type}/ does not exist.`);
          continue;
        }
        for (const name of listFiles(itemsDir, ".json")) {
          if (name.startsWith("_")) continue;
          const itemFile = path.join(itemsDir, name);
          const item = readJson(itemFile);
          if (!isObject(item)) continue;
          if (item.slug !== name.replace(/\.json$/, ""))
            error(
              itemFile,
              "collection-item",
              `"slug" must be "${name.replace(/\.json$/, "")}" to match the file name.`,
            );
          checkSettingValues(itemFile, item.settings, collection.fields, "item");
          for (const field of collection.fields.values()) {
            const value = item.settings?.[field.id];
            if (field.required && (value === undefined || value === ""))
              error(itemFile, "collection-item", `Required field "${field.id}" is missing.`);
          }
        }
      }
    }
    return ids;
  }

  // A preset's starter images: binaries under media/images/ and a manifest,
  // media/manifest.json, that project creation registers in the new project's
  // media library. It lives in presets/<id>/media/ or preset-media/<id>/. A
  // manifest that can't be read, or whose entries don't match the images, makes
  // creating a project from that preset fail or leaves images missing.
  function checkPresetMedia(presetIds) {
    const places = [];
    for (const id of presetIds) {
      const dir = path.join(themeRoot, "presets", id, "media");
      if (isDir(dir)) places.push(dir);
    }
    const shared = path.join(themeRoot, "preset-media");
    for (const folder of listDirs(shared)) {
      const dir = path.join(shared, folder);
      if (!presetIds.has(folder)) {
        warn(dir, "preset-media", `preset-media/${folder}/ matches no preset in presets.json, so no project uses it.`);
      } else if (!isDir(path.join(themeRoot, "presets", folder))) {
        warn(dir, "preset-media", `preset-media/${folder}/ is not used: the preset has no presets/${folder}/ folder.`);
      } else if (isDir(path.join(themeRoot, "presets", folder, "media"))) {
        warn(dir, "preset-media", `preset-media/${folder}/ is not used: presets/${folder}/media/ comes first.`);
      } else {
        places.push(dir);
      }
    }
    for (const dir of places) {
      const imagesDir = path.join(dir, "images");
      const manifestFile = path.join(dir, "manifest.json");
      if (!isFile(manifestFile)) {
        if (isDir(imagesDir))
          warn(
            imagesDir,
            "preset-media",
            "These images have no manifest.json beside them: they are copied into new projects but not listed in the media library.",
          );
        continue;
      }
      const manifest = readJson(manifestFile);
      if (!isObject(manifest)) continue;
      if (!Array.isArray(manifest.files)) {
        error(manifestFile, "preset-media", '"files" must be an array, one entry per image.');
        continue;
      }
      const imageFile = (uploadPath) => path.resolve(imagesDir, uploadPath.slice("/uploads/images/".length));
      const insideImages = (file) => file.startsWith(`${path.resolve(imagesDir)}${path.sep}`);
      manifest.files.forEach((entry, index) => {
        const where = `files[${index}]`;
        if (!isObject(entry)) {
          error(manifestFile, "preset-media", `${where} must be an object describing one image.`);
          return;
        }
        if (typeof entry.filename !== "string" || entry.filename === "") {
          error(manifestFile, "preset-media", `${where} needs a "filename"; without one the image is not registered.`);
          return;
        }
        const own = entry.path || `/uploads/images/${entry.filename}`;
        const paths = [[where, own]];
        if (entry.sizes !== undefined) {
          if (!isObject(entry.sizes)) error(manifestFile, "preset-media", `${where}.sizes must be an object of size variants.`);
          else
            for (const [size, variant] of Object.entries(entry.sizes)) {
              // Seeding stores a size without a path as it is, so it doesn't break a project.
              if (variant?.path) paths.push([`${where}.sizes.${size}`, variant.path]);
              else warn(manifestFile, "preset-media", `${where}.sizes.${size} has no path, so this size can't be used.`);
            }
        }
        for (const [label, uploadPath] of paths) {
          if (typeof uploadPath !== "string" || !uploadPath.startsWith("/uploads/images/")) {
            error(manifestFile, "preset-media", `${label} path must start with /uploads/images/.`);
          } else if (!insideImages(imageFile(uploadPath))) {
            error(manifestFile, "preset-media", `${label} path ${uploadPath} leaves images/.`);
          } else if (!isFile(imageFile(uploadPath))) {
            error(
              manifestFile,
              "preset-media",
              `${label} names ${uploadPath}, but images/${uploadPath.slice("/uploads/images/".length)} is not there.`,
            );
          }
        }
      });
    }
  }

  function checkUpdates() {
    const root = path.join(themeRoot, "updates");
    for (const version of listDirs(root)) {
      const file = path.join(root, version, "theme.json");
      if (!VERSION_RE.test(version))
        error(path.join(root, version), "updates", `Update folder "${version}" must be named digits.digits.digits.`);
      if (!isFile(file)) {
        error(file, "updates", "Every update folder needs its own full theme.json.");
        continue;
      }
      const manifest = readJson(file);
      if (isObject(manifest) && manifest.version !== version)
        error(file, "updates", `"version" is "${manifest.version}" but the folder is "${version}"; they must match.`);
    }
    if (isDir(path.join(themeRoot, "latest"))) {
      warn(
        path.join(themeRoot, "latest"),
        "updates",
        "latest/ is generated by the app from updates/. Do not author or ship it in the theme source.",
      );
    }
  }

  /**
   * The paths a version's deleted/ folder removes, as the app reads it: a file is
   * a placeholder for that file, an empty folder removes that whole folder, and a
   * folder with contents only holds deeper paths.
   */
  function deletedPaths(dir, relative = "") {
    const paths = [];
    const entries = readFolder(path.join(dir, relative));
    for (const entry of entries ?? []) {
      const entryPath = relative ? `${relative}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) {
        paths.push(entryPath);
        continue;
      }
      const children = readFolder(path.join(dir, entryPath));
      if (children?.length === 0) paths.push(entryPath);
      else if (children) paths.push(...deletedPaths(dir, entryPath));
    }
    return paths;
  }

  /** A folder's entries, or null (reported) when it cannot be read. */
  function readFolder(folder) {
    try {
      return fs.readdirSync(folder, { withFileTypes: true });
    } catch (cause) {
      error(folder, "unreadable-file", `Cannot read folder: ${cause.message}`);
      return null;
    }
  }

  /**
   * The collections and English strings a project gets once `versions` (ascending)
   * are layered over the theme, as the app builds its latest snapshot: each
   * version's files overwrite, then its deleted/ markers remove. A collection
   * folder stays until its whole folder is deleted, keeping the schema and
   * template files it ends up with (null when there is none), whether any version
   * changed it, and the update path that last changed it or its template.
   */
  function layerCollections(versions) {
    const collections = new Map();
    for (const [folder, { dir }] of theme.collections) {
      const template = path.join(dir, "template.liquid");
      collections.set(folder, {
        schema: path.join(dir, "schema.json"),
        schemaFromUpdate: false,
        template: isFile(template) ? template : null,
        changedAt: dir,
        templateChangedAt: null,
        touched: false,
      });
    }
    const english = path.join(themeRoot, "locales", "en.json");
    const localeState = { file: isFile(english) ? english : null, changedAt: null };

    for (const version of versions) {
      const versionDir = path.join(themeRoot, "updates", version);
      const typesDir = path.join(versionDir, "collection-types");
      // The app copies an update over the theme file by file, and a file cannot
      // replace a folder, so such an update fails to apply.
      if (exists(typesDir) && !isDir(typesDir)) {
        if (isDir(path.join(themeRoot, "collection-types")))
          error(
            typesDir,
            "updates",
            "This is a file where the theme has a collection-types/ folder; the update cannot apply.",
          );
        continue;
      }
      for (const entry of isDir(typesDir) ? fs.readdirSync(typesDir, { withFileTypes: true }) : []) {
        const dir = path.join(typesDir, entry.name);
        if (!entry.isDirectory()) {
          if (collections.has(entry.name))
            error(
              dir,
              "updates",
              `This is a file where collection-types/${entry.name}/ is a folder; the update cannot apply.`,
            );
          continue;
        }
        const current = collections.get(entry.name) ?? { schema: null, template: null, templateChangedAt: null };
        const schema = path.join(dir, "schema.json");
        const template = path.join(dir, "template.liquid");
        for (const [name, file] of [
          ["schema.json", schema],
          ["template.liquid", template],
        ]) {
          if (isDir(file))
            error(
              file,
              "updates",
              `This is a folder where collection-types/${entry.name}/${name} is a file; the update cannot apply.`,
            );
        }
        collections.set(entry.name, {
          schema: isFile(schema) ? schema : current.schema,
          schemaFromUpdate: isFile(schema) || Boolean(current.schemaFromUpdate),
          template: isFile(template) ? template : current.template,
          changedAt: dir,
          templateChangedAt: isFile(template) ? template : current.templateChangedAt,
          touched: true,
        });
      }
      const updatedEnglish = path.join(versionDir, "locales", "en.json");
      if (isFile(updatedEnglish)) Object.assign(localeState, { file: updatedEnglish, changedAt: updatedEnglish });

      const deletedDir = path.join(versionDir, "deleted");
      for (const removed of isDir(deletedDir) ? deletedPaths(deletedDir) : []) {
        const marker = path.join(deletedDir, removed);
        const parts = removed.split("/");
        if (removed === "locales" || removed === "locales/en.json")
          Object.assign(localeState, { file: null, changedAt: marker });
        if (parts[0] !== "collection-types") continue;
        if (parts.length === 1) {
          collections.clear();
        } else if (parts.length === 2) {
          collections.delete(parts[1]);
        } else if (parts.length === 3 && collections.has(parts[1])) {
          const current = collections.get(parts[1]);
          if (parts[2] === "schema.json")
            collections.set(parts[1], { ...current, schema: null, changedAt: marker, touched: true });
          if (parts[2] === "template.liquid")
            collections.set(parts[1], { ...current, template: null, templateChangedAt: marker, touched: true });
        }
      }
    }
    return { collections, localeState };
  }

  /**
   * The collection checks, run on what the updates newer than the base leave
   * behind, reported against the update that caused each problem. The theme's own
   * collections are already checked, so an untouched one is only rechecked for
   * labels that updated English strings no longer have; a folder at or below the
   * base is never applied.
   */
  function checkUpdatedCollections() {
    const base = theme.manifest?.version;
    if (typeof base !== "string" || !VERSION_RE.test(base)) return;
    const root = path.join(themeRoot, "updates");
    const versions = sortVersions(
      listDirs(root).filter(
        (version) =>
          VERSION_RE.test(version) && isFile(path.join(root, version, "theme.json")) && isNewerVersion(base, version),
      ),
    );
    if (versions.length === 0) return;

    const { collections, localeState } = layerCollections(versions);
    // Only the English file the updates end with is read, so one a later version
    // replaces is never reported. When it cannot be read, its own finding says so
    // and labels are not checked against it.
    let locale = theme.locale;
    if (localeState.changedAt) locale = localeState.file ? readJson(localeState.file) : {};
    const localeUnreadable = Boolean(localeState.changedAt) && locale === undefined;

    // The prefixes of the theme's own collections that survive the updates, so an
    // updated one that repeats them is reported against the update.
    const prefixes = new Map();
    for (const [folder, entry] of collections) {
      const schema = theme.collections.get(folder)?.schema;
      if (!entry.schemaFromUpdate && entry.schema && schema?.hasItemPages)
        prefixes.set(schema.slugPrefix ?? schema.type, folder);
    }

    for (const [folder, entry] of collections) {
      if (entry.template && entry.template === entry.templateChangedAt)
        checkLiquid(entry.template, { kind: "item-template" });
      if (!entry.schema) {
        error(
          entry.changedAt,
          "required-file",
          `Once the updates are applied, collection-types/${folder}/ has no schema.json.`,
        );
        continue;
      }
      if (!entry.schemaFromUpdate) {
        // The theme's own schema, checked already: only what the updates changed
        // around it can break it.
        const schema = theme.collections.get(folder)?.schema;
        if (entry.touched && schema?.hasItemPages && !entry.template)
          error(
            entry.templateChangedAt ?? entry.changedAt,
            "required-file",
            `Once the updates are applied, "${folder}" has item pages but no template.liquid.`,
          );
        if (localeState.changedAt && !localeUnreadable) {
          walkStrings(schema, (value) => {
            if (!value.startsWith("tTheme:")) return;
            const key = value.slice("tTheme:".length);
            if (typeof valueAt(theme.locale, key) === "string" && typeof valueAt(locale, key) !== "string")
              error(
                localeState.changedAt,
                "unknown-label-key",
                `Collection "${folder}" uses "${value}", which the updated locales/en.json no longer has.`,
              );
          });
        }
        continue;
      }
      if (!entry.touched) continue;
      const schema = readJson(entry.schema);
      if (!isObject(schema)) continue;
      checkCollectionSchema(entry.schema, folder, schema, {
        hasTemplate: Boolean(entry.template),
        templateFile: entry.templateChangedAt ?? path.join(path.dirname(entry.schema), "template.liquid"),
        prefixes,
        locale,
        skipLabels: localeUnreadable,
      });
    }
  }

  /** The names and labels the app shows, in the theme and in the updates it would apply. */
  function checkText() {
    const base = String(theme.manifest?.version);
    const updates = listDirs(path.join(themeRoot, "updates"))
      .filter((version) => VERSION_RE.test(version) && (!VERSION_RE.test(base) || isNewerVersion(base, version)))
      .map((version) => path.join(themeRoot, "updates", version));
    for (const dir of [themeRoot, ...updates]) {
      for (const { file, field, message } of findThemeTextProblems(dir))
        error(path.join(dir, file), "theme-text", `"${field}" ${message}.`);
    }
  }

  function checkPackage() {
    for (const name of ["layout.liquid", "screenshot.webp"]) {
      if (!isFile(path.join(themeRoot, name)))
        error(path.join(themeRoot, name), "required-file", `${name} is required.`);
    }
    for (const name of ["assets", "templates", "widgets"]) {
      if (!isDir(path.join(themeRoot, name)))
        error(path.join(themeRoot, name), "required-file", `The ${name}/ folder is required.`);
    }
    checkScreenshot(path.join(themeRoot, "screenshot.webp"), 720, 900);
    for (const name of ["node_modules", "package.json", ".git"]) {
      if (exists(path.join(themeRoot, name))) {
        warn(
          path.join(themeRoot, name),
          "package",
          `${name} is inside the theme folder; everything here is copied into every project. Keep build tooling outside the theme.`,
        );
      }
    }
    const usesIcons = [...theme.widgets.values()].some((widget) =>
      [...widget.settings.values(), ...[...widget.blocks.values()].flatMap((block) => [...block.values()])].some(
        (setting) => setting.type === "icon",
      ),
    );
    if (usesIcons && !theme.icons) {
      error(
        path.join(themeRoot, "assets", "icons.json"),
        "icons",
        "A widget has an icon setting, but assets/icons.json does not exist, so the picker is empty.",
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------------------

  function runChecks() {
    // Locales first: every schema check resolves its tTheme: labels against them.
    loadLocales();
    loadIcons();
    loadManifest();
    loadAssets();
    loadSnippets();
    loadCollections();
    loadWidgets();
    checkGroupNames();

    // Widget, snippet and item templates first: the layout check needs to know whether anything is enqueued.
    for (const widget of theme.widgets.values()) {
      if (isFile(widget.template)) checkLiquid(widget.template, { kind: "widget", widget });
    }
    for (const name of theme.snippets)
      checkLiquid(path.join(themeRoot, "snippets", `${name}.liquid`), { kind: "snippet" });
    for (const collection of theme.collections.values()) {
      const template = path.join(collection.dir, "template.liquid");
      if (isFile(template)) checkLiquid(template, { kind: "item-template" });
    }
    checkLayout();
    checkWidgetAssets();

    const menuIds = checkMenus(path.join(themeRoot, "menus"));
    // Menu defaults in schemas point at starter menus too.
    for (const widget of theme.widgets.values()) {
      for (const setting of widget.settings.values()) {
        if (
          setting.type === "menu" &&
          typeof setting.default === "string" &&
          setting.default !== "" &&
          !menuIds.has(setting.default)
        ) {
          const presetHasIt = listDirs(path.join(themeRoot, "presets")).some((preset) =>
            isFile(path.join(themeRoot, "presets", preset, "menus", `${setting.default}.json`)),
          );
          if (!presetHasIt)
            warn(
              widget.file,
              "missing-menu",
              `Setting "${setting.id}" defaults to menu "${setting.default}", but menus/${setting.default}.json does not exist.`,
            );
        }
      }
    }
    checkTemplates(path.join(themeRoot, "templates"), menuIds);
    checkPresetMedia(checkPresets(menuIds));
    // After presets, so guidance may name any starter page or menu.
    checkWidgetGuides();
    checkThemeGuide();
    checkUpdates();
    checkUpdatedCollections();
    checkText();
    checkPackage();
  }

  runChecks();
  return {
    theme: themeRoot,
    name: themeDisplayName(theme.manifest, path.basename(themeRoot)),
    appVersion: contract.appVersion,
    errors: findings.filter((finding) => finding.level === "error").length,
    warnings: findings.filter((finding) => finding.level === "warning").length,
    findings,
  };
}

function main() {
  const args = process.argv.slice(2);
  const target = args.find((arg) => !arg.startsWith("--"));
  const asJson = args.includes("--json");
  const strict = args.includes("--strict");
  if (!target) {
    console.error("Usage: npm run validate:theme -- <theme-folder> [--json] [--strict]");
    process.exit(2);
  }
  const dir = path.resolve(target);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`Not a folder: ${dir}`);
    process.exit(2);
  }

  let result;
  try {
    result = validateTheme(dir);
  } catch (cause) {
    result = {
      theme: dir,
      errors: 1,
      warnings: 0,
      findings: [{ level: "error", file: ".", rule: "validation-failed", message: cause.message }],
    };
  }
  const { errors, warnings, findings } = result;

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Widgetizer theme check: ${result.name ?? path.basename(dir)} (${dir})`);
    console.log(`Checked against Widgetizer ${result.appVersion ?? "current source"}.\n`);
    const byFile = new Map();
    for (const finding of findings) {
      if (!byFile.has(finding.file)) byFile.set(finding.file, []);
      byFile.get(finding.file).push(finding);
    }
    for (const [file, list] of byFile) {
      console.log(file);
      for (const finding of list) {
        console.log(`  ${finding.level === "error" ? "ERROR" : "warn "}  [${finding.rule}] ${finding.message}`);
      }
      console.log("");
    }
    console.log(
      errors === 0 && warnings === 0
        ? "No problems found. This checks the rules only: still open the theme in the editor and export it."
        : `${errors} error(s), ${warnings} warning(s).`,
    );
  }
  process.exit(errors > 0 || (strict && warnings > 0) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
