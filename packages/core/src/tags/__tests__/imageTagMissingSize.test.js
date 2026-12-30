import { describe, it, expect } from "vitest";
import { Liquid } from "liquidjs";
import { ImageTag } from "../imageTag.js";

/**
 * A size the picture has no copy of: turned off when it was uploaded, too wide
 * for it, or added to the theme later. A published site leaves the original out
 * once there is a `large` copy, so the tag must name the `large` one then.
 */
const engine = new Liquid();
engine.registerTag("image", ImageTag);

const LARGE = { path: "/uploads/images/dog-large.jpg", width: 1920, height: 1280 };
const MEDIUM = { path: "/uploads/images/dog-medium.jpg", width: 1024, height: 683 };
const picture = (sizes, extra = {}) => ({
  type: "image/jpeg",
  path: "/uploads/images/dog.jpg",
  width: 3000,
  height: 2000,
  sizes,
  ...extra,
});

const render = (file, args) =>
  engine.parseAndRender(`{% image src: "dog.jpg", ${args} %}`, {
    mediaFiles: { "dog.jpg": file },
    imagePath: "/images",
  });

describe("{% image %} asked for a size the picture doesn't have", () => {
  it("uses the large copy, with its dimensions", async () => {
    const html = await render(picture({ medium: MEDIUM, large: LARGE }), "size: 'small'");
    expect(html).toContain('src="/images/dog-large.jpg"');
    expect(html).toContain('width="1920"');
    expect(html).toContain('height="1280"');
  });

  it("uses the large copy when only the address is asked for", async () => {
    const file = picture({ medium: MEDIUM, large: LARGE });
    expect(await render(file, "size: 'small', output: 'url'")).toBe("/images/dog-large.jpg");
    expect(await render(file, "size: 'small', output: 'path'")).toBe("/images/dog-large.jpg");
  });

  it("uses the large copy as the src beside a srcset", async () => {
    const html = await render(picture({ medium: MEDIUM, large: LARGE }), "size: 'small', srcset: true");
    expect(html).toContain('src="/images/dog-large.jpg"');
    expect(html).toContain('srcset="/images/dog-medium.jpg 1024w, /images/dog-large.jpg 1920w"');
  });

  it("uses the original when there is no large copy", async () => {
    const file = picture({ medium: MEDIUM });
    const html = await render(file, "size: 'small'");
    expect(html).toContain('src="/images/dog.jpg"');
    expect(html).toContain('width="3000"');
    expect(await render(file, "size: 'small', output: 'url'")).toBe("/images/dog.jpg");
    expect(await render(picture(undefined), "size: 'small', output: 'url'")).toBe("/images/dog.jpg");
  });

  it("passes over a copy whose record names no file", async () => {
    expect(await render(picture({ large: {} }), "size: 'small', output: 'url'")).toBe("/images/dog.jpg");
    expect(await render(picture({ large: {} }), "size: 'small'")).toContain('src="/images/dog.jpg"');
    expect(await render(picture({ small: {}, large: LARGE }), "size: 'small', output: 'url'")).toBe(
      "/images/dog-large.jpg",
    );
  });

  it("still uses the size asked for when the picture has it", async () => {
    const file = picture({ medium: MEDIUM, large: LARGE });
    expect(await render(file, "size: 'medium', output: 'url'")).toBe("/images/dog-medium.jpg");
  });

  it("keeps an SVG's original", async () => {
    const file = picture({ large: LARGE }, { type: "image/svg+xml" });
    expect(await render(file, "size: 'small', output: 'url'")).toBe("/images/dog.jpg");
    expect(await render(file, "size: 'small'")).toContain('src="/images/dog.jpg"');
  });
});
