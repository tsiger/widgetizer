// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  resolveRichtextLinkRefs,
  resolveRichtextLinksInWidgetData,
  schemaHasRichtextSetting,
  cleanupRichtextLinkRefs,
  remapRichtextLinkRefs,
  enrichRichtextLinkRefs,
  stripRichtextLinkRefs,
} from "../richtextLinks";

const pagesByUuid = new Map([["page-1", { slug: "about-us" }]]);
const collectionItemsByUuid = new Map([["item-1", { slugPrefix: "news", slug: "hello-world" }]]);
const deps = { pagesByUuid, collectionItemsByUuid, outputPathPrefix: "" };
const depsNested = { pagesByUuid, collectionItemsByUuid, outputPathPrefix: "../" };

describe("resolveRichtextLinkRefs", () => {
  it("rewrites a page link href from its uuid (root depth)", () => {
    const html = '<p><a href="stale.html" data-page-uuid="page-1">x</a></p>';
    expect(resolveRichtextLinkRefs(html, deps)).toBe('<p><a href="about-us.html" data-page-uuid="page-1">x</a></p>');
  });

  it("rewrites a collection-item link href from its uuid", () => {
    const html = '<a data-collection-item-uuid="item-1" href="old/old.html">y</a>';
    expect(resolveRichtextLinkRefs(html, deps)).toBe('<a data-collection-item-uuid="item-1" href="news/hello-world.html">y</a>');
  });

  it("depth-prefixes hrefs for nested item pages", () => {
    const page = '<a href="x.html" data-page-uuid="page-1">x</a>';
    expect(resolveRichtextLinkRefs(page, depsNested)).toBe('<a href="../about-us.html" data-page-uuid="page-1">x</a>');
    const item = '<a href="x.html" data-collection-item-uuid="item-1">y</a>';
    expect(resolveRichtextLinkRefs(item, depsNested)).toBe('<a href="../news/hello-world.html" data-collection-item-uuid="item-1">y</a>');
  });

  it("neutralizes a dangling uuid when the map is loaded but the target is gone", () => {
    const page = '<a href="about-us.html" data-page-uuid="deleted">x</a>';
    expect(resolveRichtextLinkRefs(page, deps)).toBe("<a>x</a>");
    const item = '<a href="news/x.html" data-collection-item-uuid="deleted">y</a>';
    expect(resolveRichtextLinkRefs(item, deps)).toBe("<a>y</a>");
  });

  it("clears against a loaded-but-EMPTY map (availability is presence, not size)", () => {
    const html = '<a href="about-us.html" data-page-uuid="page-1">x</a>';
    expect(resolveRichtextLinkRefs(html, { pagesByUuid: new Map(), outputPathPrefix: "" })).toBe("<a>x</a>");
  });

  it("falls back to the stored href when the map is unavailable (undefined)", () => {
    const html = '<a href="about-us.html" data-page-uuid="page-1">x</a>';
    expect(resolveRichtextLinkRefs(html, { outputPathPrefix: "" })).toBe(html);
    const item = '<a href="news/hello-world.html" data-collection-item-uuid="item-1">y</a>';
    expect(resolveRichtextLinkRefs(item, { pagesByUuid, outputPathPrefix: "" })).toBe(item);
  });

  it("leaves external anchors (no data-uuid) untouched", () => {
    const html = '<a href="https://example.com" target="_blank">ext</a>';
    expect(resolveRichtextLinkRefs(html, deps)).toBe(html);
  });

  it("resolves regardless of attribute order and inserts href when missing", () => {
    const html = '<a class="c" data-page-uuid="page-1">x</a>';
    expect(resolveRichtextLinkRefs(html, deps)).toBe('<a href="about-us.html" class="c" data-page-uuid="page-1">x</a>');
  });

  it("passes through non-string / empty / ref-less values", () => {
    expect(resolveRichtextLinkRefs("", deps)).toBe("");
    expect(resolveRichtextLinkRefs(null, deps)).toBe(null);
    expect(resolveRichtextLinkRefs("<p>no links</p>", deps)).toBe("<p>no links</p>");
  });

  it("emits extensionless hrefs when deps.cleanUrls is true (page, item, home, depth)", () => {
    const pages = new Map([["page-1", { slug: "about-us" }], ["page-home", { slug: "index" }]]);
    const on = { pagesByUuid: pages, collectionItemsByUuid, outputPathPrefix: "", cleanUrls: true };
    const onNested = { ...on, outputPathPrefix: "../" };
    expect(resolveRichtextLinkRefs('<a href="x.html" data-page-uuid="page-1">x</a>', on)).toBe('<a href="about-us" data-page-uuid="page-1">x</a>');
    expect(resolveRichtextLinkRefs('<a href="x.html" data-collection-item-uuid="item-1">y</a>', on)).toBe('<a href="news/hello-world" data-collection-item-uuid="item-1">y</a>');
    expect(resolveRichtextLinkRefs('<a href="index.html" data-page-uuid="page-home">h</a>', on)).toBe('<a href="./" data-page-uuid="page-home">h</a>');
    expect(resolveRichtextLinkRefs('<a href="index.html" data-page-uuid="page-home">h</a>', onNested)).toBe('<a href="../" data-page-uuid="page-home">h</a>');
    expect(resolveRichtextLinkRefs('<a href="x.html" data-page-uuid="page-1">x</a>', onNested)).toBe('<a href="../about-us" data-page-uuid="page-1">x</a>');
  });

  it("still neutralises deleted refs and leaves external anchors alone with cleanUrls on", () => {
    const on = { pagesByUuid, collectionItemsByUuid, outputPathPrefix: "", cleanUrls: true };
    expect(resolveRichtextLinkRefs('<a href="gone.html" data-page-uuid="nope">x</a>', on)).toBe("<a>x</a>");
    expect(resolveRichtextLinkRefs('<a href="https://e.com/a.html">x</a>', on)).toBe('<a href="https://e.com/a.html">x</a>');
  });
});

describe("resolveRichtextLinkRefs keeps the stored href's #part", () => {
  it("on a page link and an item link, at any depth", () => {
    const html =
      '<a href="stale.html#team" data-page-uuid="page-1">x</a>' +
      '<a data-collection-item-uuid="item-1" href="old/old.html#photos">y</a>';
    expect(resolveRichtextLinkRefs(html, depsNested)).toBe(
      '<a href="../about-us.html#team" data-page-uuid="page-1">x</a>' +
        '<a data-collection-item-uuid="item-1" href="../news/hello-world.html#photos">y</a>',
    );
  });

  it("after an extensionless address, the homepage's included", () => {
    const pages = new Map([
      ["page-1", { slug: "about-us" }],
      ["home", { slug: "index" }],
    ]);
    const html = '<a href="about-us.html#team" data-page-uuid="page-1">x</a><a href="index.html#top" data-page-uuid="home">h</a>';
    expect(resolveRichtextLinkRefs(html, { pagesByUuid: pages, cleanUrls: true })).toBe(
      '<a href="about-us#team" data-page-uuid="page-1">x</a><a href="./#top" data-page-uuid="home">h</a>',
    );
  });

  it("drops it with the href when the target is gone", () => {
    const html = '<a href="gone.html#team" data-page-uuid="missing">x</a>';
    expect(resolveRichtextLinkRefs(html, deps)).toBe("<a>x</a>");
  });
});

// Link resolution runs on richtext the sanitizer has already passed, so it must not turn
// the text inside an attribute's value into an attribute of its own.
describe("resolveRichtextLinkRefs leaves every other attribute as it was", () => {
  const attributesOf = (html) => {
    const element = new DOMParser().parseFromString(html, "text/html").body.querySelector("a, p");
    return Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value]));
  };

  it.each([
    [
      "an apostrophe in the href",
      `<a href="x.html'onmouseover=alert(1) '" data-page-uuid="page-1">x</a>`,
      { href: "about-us.html", "data-page-uuid": "page-1" },
    ],
    [
      "an apostrophe in the href's #part",
      `<a href="x.html#y'onmouseover=alert(1) '" data-page-uuid="page-1">x</a>`,
      { href: "about-us.html#y'onmouseover=alert(1) '", "data-page-uuid": "page-1" },
    ],
    [
      "a $ replacement pattern in the href's #part",
      '<a class="q onmouseover=alert(1) z" href="x.html#$`$&$$" data-page-uuid="page-1">x</a>',
      { class: "q onmouseover=alert(1) z", href: "about-us.html#$`$&$$", "data-page-uuid": "page-1" },
    ],
    [
      "an href inside another attribute's value",
      `<a class="q href='z' onmouseover=alert(1) w" href="x.html" data-page-uuid="page-1">x</a>`,
      { class: "q href='z' onmouseover=alert(1) w", href: "about-us.html", "data-page-uuid": "page-1" },
    ],
    [
      "a uuid inside another attribute's value",
      `<a class="q data-page-uuid='page-1'" href="https://example.com/">x</a>`,
      { class: "q data-page-uuid='page-1'", href: "https://example.com/" },
    ],
    [
      "a > inside another attribute's value",
      `<a class="q > href='z' onmouseover=alert(1) w" href="x.html" data-page-uuid="page-1">x</a>`,
      { class: "q > href='z' onmouseover=alert(1) w", href: "about-us.html", "data-page-uuid": "page-1" },
    ],
    [
      "a whole link inside another element's attribute",
      `<p class="<a data-page-uuid='page-1' href='x.html' onmouseover=alert(1) >">x</p>`,
      { class: "<a data-page-uuid='page-1' href='x.html' onmouseover=alert(1) >" },
    ],
  ])("with %s", (_name, html, expected) => {
    expect(attributesOf(resolveRichtextLinkRefs(html, deps))).toEqual(expected);
  });

  it("escapes a double quote a single-quoted href's #part carries", () => {
    const html = `<a href='x.html#"onmouseover=alert(1) "' data-page-uuid='page-1'>x</a>`;
    expect(attributesOf(resolveRichtextLinkRefs(html, deps))).toEqual({
      href: 'about-us.html#"onmouseover=alert(1) "',
      "data-page-uuid": "page-1",
    });
  });

  it("drops only the href and the ref of a deleted target", () => {
    const html = `<a class="q href='z' onmouseover=alert(1) w" href="x.html" data-page-uuid="deleted">x</a>`;
    expect(attributesOf(resolveRichtextLinkRefs(html, deps))).toEqual({ class: "q href='z' onmouseover=alert(1) w" });
  });
});

describe("resolveRichtextLinksInWidgetData", () => {
  it("resolves richtext in top-level settings and block settings", () => {
    const schema = {
      settings: [{ id: "body", type: "richtext" }],
      blocks: [{ type: "card", settings: [{ id: "text", type: "richtext" }] }],
    };
    const widgetData = {
      settings: { body: '<a href="x" data-page-uuid="page-1">p</a>' },
      blocks: { b1: { type: "card", settings: { text: '<a href="x" data-collection-item-uuid="item-1">i</a>' } } },
    };
    resolveRichtextLinksInWidgetData(widgetData, schema, deps);
    expect(widgetData.settings.body).toContain('href="about-us.html"');
    expect(widgetData.blocks.b1.settings.text).toContain('href="news/hello-world.html"');
  });
});

describe("cleanupRichtextLinkRefs (delete → unwrap)", () => {
  it("unwraps a page anchor whose target was deleted, keeping the text", () => {
    const html = '<p>see <a href="x.html" data-page-uuid="p1">our page</a> now</p>';
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]) })).toBe("<p>see our page now</p>");
  });
  it("unwraps a collection-item anchor", () => {
    const html = '<a href="news/x.html" data-collection-item-uuid="i1">item</a>';
    expect(cleanupRichtextLinkRefs(html, { itemUuids: new Set(["i1"]) })).toBe("item");
  });
  it("leaves anchors for non-deleted targets untouched", () => {
    const html = '<a href="x.html" data-page-uuid="p1">keep</a>';
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["other"]) })).toBe(html);
  });
  it("unwraps only the deleted targets' anchors among several, of both kinds", () => {
    const html =
      '<p><a data-page-uuid="p1">one</a> <a data-page-uuid="p2">two</a> <a href="https://x.y">three</a> ' +
      '<a data-collection-item-uuid="i1"><strong>four</strong></a></p>';
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]), itemUuids: new Set(["i1"]) })).toBe(
      '<p>one <a data-page-uuid="p2">two</a> <a href="https://x.y">three</a> <strong>four</strong></p>',
    );
  });
  it("takes a ref only from the attribute itself, not from text inside another one", () => {
    const html = `<a title='data-page-uuid="p1"' href="x.html">keep</a>`;
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]) })).toBe(html);
  });
  it("unwraps an anchor whose title holds a >", () => {
    const html = '<a title="a > b" data-page-uuid="p1">t</a>';
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]) })).toBe("t");
  });
  it("keeps the closing tag of a link that follows an unclosed one", () => {
    const html = '<a data-page-uuid="p1">one <a data-page-uuid="p2">two</a>';
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]) })).toBe('one <a data-page-uuid="p2">two</a>');
  });
  it("stays fast on a very long run of unfinished links", () => {
    const start = performance.now();
    cleanupRichtextLinkRefs("<a ".repeat(65_000), { pageUuids: new Set(["p1"]) });
    cleanupRichtextLinkRefs('<a data-page-uuid="p1">'.repeat(8_000), { pageUuids: new Set(["p1"]) });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("remapRichtextLinkRefs (duplication / seed)", () => {
  it("rewrites page + item uuid attr values via maps", () => {
    const html = '<a data-page-uuid="old-p">a</a><a data-collection-item-uuid="old-i">b</a>';
    const out = remapRichtextLinkRefs(html, {
      pageMap: new Map([["old-p", "new-p"]]),
      itemMap: new Map([["old-i", "new-i"]]),
    });
    expect(out).toBe('<a data-page-uuid="new-p">a</a><a data-collection-item-uuid="new-i">b</a>');
  });
  it("leaves uuids not in the map unchanged", () => {
    const html = '<a data-page-uuid="keep">a</a>';
    expect(remapRichtextLinkRefs(html, { pageMap: new Map([["x", "y"]]) })).toBe(html);
  });
});

describe("enrichRichtextLinkRefs (href → stamp uuid)", () => {
  const pageSlugToUuid = new Map([["about-us", "p1"]]);
  const itemUuidBySlugPath = new Map([["news/hello-world", "i1"]]);
  it("stamps data-page-uuid from a page href", () => {
    const html = '<a href="about-us.html">x</a>';
    expect(enrichRichtextLinkRefs(html, { pageSlugToUuid })).toBe('<a data-page-uuid="p1" href="about-us.html">x</a>');
  });
  it("stamps data-collection-item-uuid from an item href", () => {
    const html = '<a href="news/hello-world.html">y</a>';
    expect(enrichRichtextLinkRefs(html, { itemUuidBySlugPath })).toBe(
      '<a data-collection-item-uuid="i1" href="news/hello-world.html">y</a>',
    );
  });
  it("re-derives (overwrites a stale attr) from the href", () => {
    const html = '<a href="about-us.html" data-page-uuid="stale">x</a>';
    expect(enrichRichtextLinkRefs(html, { pageSlugToUuid })).toBe('<a data-page-uuid="p1" href="about-us.html">x</a>');
  });
  it("leaves external / unresolved hrefs untouched", () => {
    expect(enrichRichtextLinkRefs('<a href="https://x.com">e</a>', { pageSlugToUuid })).toBe('<a href="https://x.com">e</a>');
    expect(enrichRichtextLinkRefs('<a href="unknown.html">u</a>', { pageSlugToUuid })).toBe('<a href="unknown.html">u</a>');
  });
});

describe("enrichRichtextLinkRefs with a #part at the end of the href", () => {
  const maps = {
    pageSlugToUuid: new Map([["about", "page-1"]]),
    itemUuidBySlugPath: new Map([["news/hello", "item-1"]]),
  };

  it("stamps the page or item the rest of the href names, and leaves the href whole", () => {
    expect(enrichRichtextLinkRefs('<a href="about.html#team">x</a>', maps)).toBe(
      '<a data-page-uuid="page-1" href="about.html#team">x</a>',
    );
    expect(enrichRichtextLinkRefs('<a href="news/hello.html#photos">y</a>', maps)).toBe(
      '<a data-collection-item-uuid="item-1" href="news/hello.html#photos">y</a>',
    );
  });

  it("leaves an unfinished tag alone, however much of it there is", () => {
    const html = `<a href="about.html">x</a>${"<p ".repeat(50_000)}`;
    const started = performance.now();
    expect(enrichRichtextLinkRefs(html, maps)).toContain("data-page-uuid");
    expect(performance.now() - started).toBeLessThan(1000);
    expect(enrichRichtextLinkRefs('<a href="about.html"', maps)).toBe('<a href="about.html"');
  });

  it("leaves a bare anchor and an unknown page alone", () => {
    const html = '<a href="#team">x</a><a href="nope.html#team">y</a>';
    expect(enrichRichtextLinkRefs(html, maps)).toBe(html);
  });
});

describe("single-quoted raw HTML (source-mode / imported / preset)", () => {
  it("resolves a single-quoted item link", () => {
    const html = "<a href='old.html' data-collection-item-uuid='item-1'>y</a>";
    expect(resolveRichtextLinkRefs(html, deps)).toContain('href="news/hello-world.html"');
  });
  it("cleanup unwraps a single-quoted anchor", () => {
    const html = "<a href='x.html' data-page-uuid='p1'>t</a>";
    expect(cleanupRichtextLinkRefs(html, { pageUuids: new Set(["p1"]) })).toBe("t");
  });
  it("remap rewrites a single-quoted uuid (preserving the quote style)", () => {
    const html = "<a data-page-uuid='old'>a</a>";
    expect(remapRichtextLinkRefs(html, { pageMap: new Map([["old", "new"]]) })).toBe("<a data-page-uuid='new'>a</a>");
  });
  it("enrich stamps from a single-quoted href", () => {
    const html = "<a href='about-us.html'>x</a>";
    expect(enrichRichtextLinkRefs(html, { pageSlugToUuid: new Map([["about-us", "p1"]]) })).toContain('data-page-uuid="p1"');
  });
  it("strip removes single-quoted ref attrs", () => {
    const html = "<a href='x.html' data-page-uuid='p1' data-collection-item-uuid='i1'>x</a>";
    const out = stripRichtextLinkRefs(html);
    expect(out).not.toContain("data-page-uuid");
    expect(out).not.toContain("data-collection-item-uuid");
  });
});

describe("schemaHasRichtextSetting", () => {
  it("detects a top-level richtext setting", () => {
    expect(schemaHasRichtextSetting({ settings: [{ id: "b", type: "richtext" }] })).toBe(true);
  });
  it("detects a block-level richtext setting", () => {
    expect(schemaHasRichtextSetting({ settings: [], blocks: [{ type: "c", settings: [{ id: "t", type: "richtext" }] }] })).toBe(true);
  });
  it("returns false when no richtext setting exists", () => {
    expect(schemaHasRichtextSetting({ settings: [{ id: "t", type: "text" }], blocks: [] })).toBe(false);
  });
});

describe("resolveRichtextLinkRefs — the target's language", () => {
  const pages = new Map([
    ["p-en", { slug: "about", language: "en" }],
    ["p-el", { slug: "sxetika", language: "el" }],
  ]);
  const itemsByUuid = new Map([
    ["i-en", { slugPrefix: "news", slug: "story", language: "en" }],
    ["i-el", { slugPrefix: "news", slug: "istoria", language: "el" }],
  ]);
  const html =
    '<a data-page-uuid="p-en" href="x.html">A</a><a data-page-uuid="p-el" href="x.html">B</a>' +
    '<a data-collection-item-uuid="i-en" href="x.html">C</a><a data-collection-item-uuid="i-el" href="x.html">D</a>';

  it("folders only the non-default language, at depth and under both shapes", () => {
    const off = resolveRichtextLinkRefs(html, {
      pagesByUuid: pages,
      collectionItemsByUuid: itemsByUuid,
      outputPathPrefix: "../",
      defaultLanguage: "en",
    });
    expect(off).toContain('href="../about.html"');
    expect(off).toContain('href="../el/sxetika.html"');
    expect(off).toContain('href="../news/story.html"');
    expect(off).toContain('href="../el/news/istoria.html"');

    const on = resolveRichtextLinkRefs(html, {
      pagesByUuid: pages,
      collectionItemsByUuid: itemsByUuid,
      cleanUrls: true,
      defaultLanguage: "en",
    });
    expect(on).toContain('href="about"');
    expect(on).toContain('href="el/sxetika"');
    expect(on).toContain('href="el/news/istoria"');
  });
});
