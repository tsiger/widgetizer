/**
 * Depth-aware href prefixing for static export (docs-llms/core-collections.md §6).
 *
 * In publish mode, content one directory deep (e.g. a collection item page at
 * `{slugPrefix}/{slug}.html`) needs relative hrefs rewritten with an
 * `outputPathPrefix` (e.g. `../`) so they resolve from the nested location.
 * Only genuinely-relative internal links are rewritten; anything carrying a URI
 * scheme, protocol-relative `//`, an anchor, a query, or a root-absolute `/` is
 * left exactly as the user wrote it.
 */

// RFC 3986: scheme = ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ), anchored,
// case-insensitive. Matches any URI with a scheme regardless of what it is.
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// eslint-disable-next-line no-control-regex -- intentional control matching per WHATWG URL spec
const EMBEDDED_TAB_OR_NEWLINE = /[\x09\x0A\x0D]/g;

/**
 * Normalize an href the way a browser preprocesses one before parsing, so our
 * classification matches what the browser will actually do with it. The WHATWG
 * URL steps: strip leading and trailing C0 controls and spaces (U+0000–U+0020),
 * then remove every tab, LF and CR inside. The ends are found by index: a pattern
 * for the trailing ones is tried again from every space of a long run.
 * @param {string} href
 * @returns {string}
 */
export function normalize(href) {
  let start = 0;
  let end = href.length;
  while (start < end && href.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && href.charCodeAt(end - 1) <= 0x20) end -= 1;
  return href.slice(start, end).replace(EMBEDDED_TAB_OR_NEWLINE, "");
}

export function outputPathPrefixFor(outputPath) {
  return "../".repeat(outputPath.split("/").length - 1);
}

/**
 * Prefix a relative internal href with `outputPathPrefix`; pass everything else
 * through unchanged. Non-string input is returned as-is (never coerced).
 *
 * @param {*} href
 * @param {string} outputPathPrefix - "" at the export root, "../" one level deep
 * @returns {*}
 */
export function prefixInternalHref(href, outputPathPrefix) {
  if (typeof href !== "string") return href;
  const normalized = normalize(href);
  // Empty after normalize, or nothing to prefix (root pages): preserve original.
  if (!normalized || !outputPathPrefix) return href;

  if (URI_SCHEME.test(normalized)) return normalized; // any scheme (browser-normalized form)
  if (normalized.startsWith("//")) return normalized; // protocol-relative
  if (normalized.startsWith("#")) return normalized; // same-page anchor
  if (normalized.startsWith("?")) return normalized; // query-only
  if (normalized.startsWith("/")) return normalized; // root-absolute (user opted in)
  return `${outputPathPrefix}${normalized}`;
}

/**
 * Return a shallow copy of a site_icons object with every href field rewritten
 * for the given output depth. Export-generated site icons carry root-relative
 * filenames (e.g. `favicon.svg`), so when they are rendered into a nested item
 * page they must be depth-prefixed. Non-href fields (type/sizes) and empty
 * hrefs are left untouched; at the root (prefix "") the copy is byte-identical
 * to the input.
 *
 * @param {object} siteIcons
 * @param {string} outputPathPrefix - "" at the root, "../" one level deep
 * @returns {object}
 */
export function prefixSiteIcons(siteIcons, outputPathPrefix) {
  if (!siteIcons) return siteIcons;
  return {
    ...siteIcons,
    primaryIconHref: prefixInternalHref(siteIcons.primaryIconHref, outputPathPrefix),
    legacyIconHref: prefixInternalHref(siteIcons.legacyIconHref, outputPathPrefix),
    serpIconHref: prefixInternalHref(siteIcons.serpIconHref, outputPathPrefix),
    appleTouchIconHref: prefixInternalHref(siteIcons.appleTouchIconHref, outputPathPrefix),
    manifestHref: prefixInternalHref(siteIcons.manifestHref, outputPathPrefix),
  };
}
