import { describe, it, expect } from "vitest";
import { normalize, outputPathPrefixFor, prefixInternalHref } from "../linkPrefixer.js";

describe("outputPathPrefixFor", () => {
  it("climbs one level per folder in the output path", () => {
    expect(outputPathPrefixFor("index.html")).toBe("");
    expect(outputPathPrefixFor("about.html")).toBe("");
    expect(outputPathPrefixFor("news/alpha.html")).toBe("../");
    expect(outputPathPrefixFor("blog/page/2.html")).toBe("../../");
    expect(outputPathPrefixFor("page/2.html")).toBe("../");
  });
});

describe("normalize", () => {
  it("drops spaces and control characters around an address, and tabs and line breaks inside it", () => {
    expect(normalize("\u0000 \t about.html \n\u001f")).toBe("about.html");
    expect(normalize("java\tscr\nipt:x")).toBe("javascript:x");
    expect(normalize("a \u0001 b")).toBe("a \u0001 b");
    expect(normalize("\u00a0a\u00a0")).toBe("\u00a0a\u00a0");
    expect(normalize(" \n ")).toBe("");
    expect(normalize("")).toBe("");
  });

  it("stays fast on an address with a very long run of spaces", () => {
    const href = `a${" ".repeat(100_000)}b`;
    const start = performance.now();
    expect(prefixInternalHref(href, "../")).toBe(`../${href}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
