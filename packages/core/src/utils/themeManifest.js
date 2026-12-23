/**
 * What the app takes from a project's copy of `theme.json` besides its settings.
 * The file can come from someone else's backup, so nothing in it is trusted.
 */

const SIZE_NAME_RE = /^[a-zA-Z0-9_-]+$/;
const MAX_WIDTH = 10000;
const MAX_QUALITY = 100;
export const MAX_IMAGE_SIZES = 20;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isWholeNumber = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

/**
 * Read `settings.imageSizes`. A size's name becomes part of a file name and its
 * width goes to the image processor, so a size with an unusable name or width is
 * left out, as is every size past the first MAX_IMAGE_SIZES. So is one whose name
 * differs only in capitals from an earlier size's, or from the `thumb` every upload
 * makes: on Mac and Windows their files would be the same one. An unusable quality
 * is dropped, and the size uses the app's own. A size that is turned off needs no
 * width.
 * @param {object} theme - parsed `theme.json`
 * @returns {{ sizes: Record<string, {enabled: boolean, width?: number, quality?: number}>|null, problems: string[] }}
 *   `sizes` is null when the theme has none that can be used: the app's own sizes apply
 */
export function readThemeImageSizes(theme) {
  const declared = theme?.settings?.imageSizes;
  if (declared === undefined) return { sizes: null, problems: [] };
  if (!isPlainObject(declared)) return { sizes: null, problems: ['"settings.imageSizes" must be an object of size name → size.'] };

  const sizes = [];
  const problems = [];
  const namesTaken = new Map([["thumb", "thumb"]]); // lower case -> as written
  for (const [name, size] of Object.entries(declared)) {
    const label = `image size ${JSON.stringify(name)}`;
    if (sizes.length === MAX_IMAGE_SIZES) {
      problems.push(`more than ${MAX_IMAGE_SIZES} image sizes; ${label} and any after it are ignored.`);
      break;
    }
    if (!SIZE_NAME_RE.test(name) || name === "__proto__") {
      problems.push(`${label} is ignored: a name can hold only letters, numbers, dashes and underscores.`);
      continue;
    }
    const sameName = namesTaken.get(name.toLowerCase());
    if (sameName !== undefined && sameName !== name) {
      problems.push(`${label} is ignored: its name differs from "${sameName}" only in capitals.`);
      continue;
    }
    if (!isPlainObject(size)) {
      problems.push(`${label} is ignored: it must be an object with a "width".`);
      continue;
    }
    const enabled = size.enabled !== false;
    const hasWidth = isWholeNumber(size.width, MAX_WIDTH);
    if (enabled && !hasWidth) {
      problems.push(`${label} is ignored: its "width" must be a whole number from 1 to ${MAX_WIDTH}.`);
      continue;
    }
    const hasQuality = isWholeNumber(size.quality, MAX_QUALITY);
    if (size.quality !== undefined && !hasQuality) {
      problems.push(`${label} uses the app's quality: its "quality" must be a whole number from 1 to ${MAX_QUALITY}.`);
    }
    namesTaken.set(name.toLowerCase(), name);
    sizes.push([name, { enabled, ...(hasWidth && { width: size.width }), ...(hasQuality && { quality: size.quality }) }]);
  }
  return { sizes: sizes.length > 0 ? Object.fromEntries(sizes) : null, problems };
}

/**
 * The theme's name to show, or `fallback` (its folder name) when the theme has
 * none that is text.
 * @param {object} theme - parsed `theme.json`
 * @param {string} fallback
 * @returns {string}
 */
export function themeDisplayName(theme, fallback) {
  const name = theme?.name;
  return typeof name === "string" && name.trim() ? name : fallback;
}
