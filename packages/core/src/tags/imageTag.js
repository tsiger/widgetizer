import path from "node:path";
import { Hash } from "liquidjs";
import { renderedLanguage, resolveMediaMetadata } from "../utils/mediaMetadata.js";

/**
 * The copy of a raster image to show: the size asked for, or when the image has
 * no such copy, the `large` one. A published site leaves the original out once
 * there is a `large` copy (see publicImageFilename), so the original is used
 * only when there is none.
 */
function imageCopy(mediaFile, size) {
  const copy = [mediaFile.sizes?.[size], mediaFile.sizes?.large].find((candidate) => candidate?.path);
  return copy || { path: mediaFile.path, width: mediaFile.width, height: mediaFile.height };
}

export const ImageTag = {
  parse(tagToken) {
    this.hash = new Hash(tagToken.args);
  },

  *render(context) {
    const options = yield this.hash.render(context);
    const {
      src,
      size = "medium",
      class: cssClass = "",
      lazy = true,
      alt = "",
      title = "",
      output,
      srcset: wantSrcset = false,
      sizes: sizesAttr,
    } = options;

    if (!src) return "";

    const filename = path.basename(src);
    const mediaFile = context.get(["mediaFiles", filename]);

    const imageBasePath = context.get(["imagePath"]);

    // Fallback: no media metadata — render a simple img tag
    if (!mediaFile) {
      if (output === "url" || output === "path") return `${imageBasePath}/${filename}`;
      const attrs = [`src="${imageBasePath}/${filename}"`];
      attrs.push(`alt="${String(alt ?? "").replace(/"/g, "&quot;")}"`);
      if (cssClass) attrs.push(`class="${cssClass}"`);
      if (options.loading) attrs.push(`loading="${options.loading}"`);
      else if (lazy) attrs.push('loading="lazy"');
      if (options.fetchpriority) attrs.push(`fetchpriority="${options.fetchpriority}"`);
      return `<img ${attrs.join(" ")}>`;
    }

    const isSvg = mediaFile.type === "image/svg+xml" || filename.toLowerCase().endsWith(".svg");

    // Return URL only if requested
    if (output === "url" || output === "path") {
      if (isSvg) {
        return `${imageBasePath}/${path.basename(mediaFile.path)}`;
      }

      return `${imageBasePath}/${path.basename(imageCopy(mediaFile, size).path)}`;
    }

    // Build full img tag
    let imageSize;
    if (isSvg) {
      imageSize = { path: mediaFile.path, width: null, height: null };
    } else {
      imageSize = imageCopy(mediaFile, size);
    }

    const attrs = [];
    attrs.push(`src="${imageBasePath}/${path.basename(imageSize.path)}"`);

    // The library is shared across languages; only alt/title/caption vary, and
    // only where someone translated them. An untranslated field inherits the
    // default language, a deliberately empty one stays empty.
    const metadata = resolveMediaMetadata(mediaFile, renderedLanguage(context));

    const finalAlt = alt || metadata.alt || "";
    attrs.push(`alt="${finalAlt.replace(/"/g, "&quot;")}"`);

    if (title || metadata.title) {
      const finalTitle = title || metadata.title;
      attrs.push(`title="${finalTitle.replace(/"/g, "&quot;")}"`);
    }

    if (cssClass) attrs.push(`class="${cssClass}"`);
    if (!isSvg && imageSize.width) attrs.push(`width="${imageSize.width}"`);
    if (!isSvg && imageSize.height) attrs.push(`height="${imageSize.height}"`);

    // Build srcset candidates (only for non-SVG with srcset: true)
    let srcsetValue = "";
    if (wantSrcset && !isSvg) {
      const candidates = [];
      const seenWidths = new Set();

      if (mediaFile.sizes) {
        for (const [sizeName, sizeData] of Object.entries(mediaFile.sizes)) {
          if (sizeName === "thumb") continue;
          if (!sizeData.path || typeof sizeData.width !== "number") continue;
          if (seenWidths.has(sizeData.width)) continue;
          seenWidths.add(sizeData.width);
          candidates.push({ path: sizeData.path, width: sizeData.width });
        }
      }

      const hasLargeVariant = Boolean(mediaFile.sizes?.large?.path);

      // Include original only when no public large variant exists.
      // Once a large variant is available, it becomes the delivery ceiling.
      const maxCandidateWidth = candidates.reduce((max, c) => Math.max(max, c.width), 0);
      if (
        !hasLargeVariant &&
        typeof mediaFile.width === "number" &&
        mediaFile.width > maxCandidateWidth &&
        !seenWidths.has(mediaFile.width)
      ) {
        candidates.push({ path: mediaFile.path, width: mediaFile.width });
      }

      candidates.sort((a, b) => a.width - b.width);

      if (candidates.length >= 2) {
        srcsetValue = candidates
          .map((c) => `${imageBasePath}/${path.basename(c.path)} ${c.width}w`)
          .join(", ");
      }
    }

    // Advanced performance attributes
    if (options.fetchpriority) attrs.push(`fetchpriority="${options.fetchpriority}"`);
    if (options.decoding) attrs.push(`decoding="${options.decoding}"`);

    // Loading strategy: explicit 'loading' attr takes precedence over 'lazy' boolean
    if (options.loading) {
      attrs.push(`loading="${options.loading}"`);
    } else if (lazy) {
      attrs.push('loading="lazy"');
    }

    // Responsive image attributes
    if (srcsetValue) {
      attrs.push(`srcset="${srcsetValue}"`);
      if (sizesAttr) {
        attrs.push(`sizes="${sizesAttr}"`);
      }
    }

    return `<img ${attrs.join(" ")}>`;
  },
};
