import { describe, it, expect } from "vitest";
import { MAX_IMAGE_SIZES, readThemeImageSizes, themeDisplayName } from "../themeManifest.js";

const read = (imageSizes) => readThemeImageSizes({ settings: { imageSizes } });

describe("readThemeImageSizes", () => {
  it("reads a theme's sizes", () => {
    expect(read({ hero: { width: 1600, enabled: true, quality: 90 }, card_2: { width: 500 } })).toEqual({
      sizes: { hero: { enabled: true, width: 1600, quality: 90 }, card_2: { enabled: true, width: 500 } },
      problems: [],
    });
  });

  it("accepts a size that is turned off and has no width", () => {
    expect(read({ large: { enabled: false } })).toEqual({ sizes: { large: { enabled: false } }, problems: [] });
  });

  it("has no sizes when the theme declares none, without a problem", () => {
    for (const theme of [null, undefined, {}, { settings: null }, { settings: { imageSizes: {} } }]) {
      expect(readThemeImageSizes(theme)).toEqual({ sizes: null, problems: [] });
    }
  });

  it("has no sizes when the list isn't an object", () => {
    for (const list of [null, "big", 5, [{ width: 100 }]]) {
      const { sizes, problems } = read(list);
      expect(sizes).toBeNull();
      expect(problems).toHaveLength(1);
    }
  });

  it("leaves out a size with an unusable name or width and keeps the rest", () => {
    const { sizes, problems } = read({
      "../../x": { width: 100 },
      "two words": { width: 100 },
      "": { width: 100 },
      nothing: null,
      text: { width: "500" },
      zero: { width: 0 },
      half: { width: 10.5 },
      huge: { width: 10001 },
      widest: { width: 10000 },
    });
    expect(Object.keys(sizes)).toEqual(["widest"]);
    expect(problems).toHaveLength(8);
  });

  it("does not let a size named __proto__ through", () => {
    const { sizes, problems } = readThemeImageSizes(JSON.parse('{"settings":{"imageSizes":{"__proto__":{"width":100}}}}'));
    expect(sizes).toBeNull();
    expect(problems).toHaveLength(1);
  });

  it("leaves out a name that differs only in capitals from an earlier one, or from thumb", () => {
    const { sizes, problems } = read({ Thumb: { width: 900 }, Hero: { width: 500 }, hero: { width: 1000 }, thumb: { width: 200 } });
    expect(sizes).toEqual({ Hero: { enabled: true, width: 500 }, thumb: { enabled: true, width: 200 } });
    expect(problems).toHaveLength(2);
    // A size that is itself left out takes no name.
    expect(Object.keys(read({ Hero: null, hero: { width: 1000 } }).sizes)).toEqual(["hero"]);
  });

  it("keeps a size whose quality is unusable, without the quality", () => {
    for (const quality of [0, 101, "90", null]) {
      const { sizes, problems } = read({ card: { width: 500, quality } });
      expect(sizes).toEqual({ card: { enabled: true, width: 500 } });
      expect(problems).toHaveLength(1);
    }
  });

  it("reads the first sizes up to the limit", () => {
    const many = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`s${i}`, { width: 100 + i }]));
    expect(read(many(MAX_IMAGE_SIZES)).problems).toEqual([]);
    const { sizes, problems } = read(many(MAX_IMAGE_SIZES + 5));
    expect(Object.keys(sizes)).toHaveLength(MAX_IMAGE_SIZES);
    expect(problems).toHaveLength(1);
  });
});

describe("themeDisplayName", () => {
  it("is the theme's name, or its folder name when the name isn't text", () => {
    expect(themeDisplayName({ name: "Meridian" }, "meridian")).toBe("Meridian");
    for (const theme of [null, {}, { name: "  " }, { name: { en: "Meridian" } }, { name: 5 }]) {
      expect(themeDisplayName(theme, "meridian")).toBe("meridian");
    }
  });
});
