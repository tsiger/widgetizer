// A widget with a huge number of blocks, or a template that never seems to
// finish, must not hold up every other request: rendering is synchronous.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderWidget, renderPageLayout } from "./renderEngine.js";

let root;
let projectDir;
let count = 0;

function makeDeps() {
  count += 1;
  return {
    projectId: `proj-limits-${count}`,
    projectDir,
    coreWidgetsDir: path.join(root, "core-widgets"),
    coreSnippetsDir: path.join(root, "core-snippets"),
    getProjectData: () => ({ id: "p", cleanUrls: false, defaultLanguage: "en", languages: [] }),
    getMediaFiles: async () => ({ files: [] }),
    listPages: async () => [],
    loadSiteStrings: async () => ({ en: {} }),
    sanitizeWidgetData: () => {},
    preprocessThemeSettings: () => ({}),
    buildRuntimeSiteIcons: () => ({}),
  };
}

const globals = (deps) => ({ projectId: deps.projectId, enqueuedStyles: new Map(), enqueuedScripts: new Map(), renderErrors: [] });

function listWith(blockCount) {
  const blocksOrder = Array.from({ length: blockCount }, (_, i) => `b${i}`);
  return { type: "list", settings: {}, blocksOrder, blocks: Object.fromEntries(blocksOrder.map((id) => [id, { type: "row", settings: {} }])) };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "wz-render-limits-"));
  projectDir = path.join(root, "project");
  for (const dir of ["widgets/list", "widgets/slow", "snippets", "assets", "menus"]) mkdirSync(path.join(projectDir, dir), { recursive: true });
  const schema = (type) => JSON.stringify({ type, settings: [], blocks: [{ type: "row", settings: [] }] });
  writeFileSync(path.join(projectDir, "widgets/list/schema.json"), schema("list"));
  writeFileSync(path.join(projectDir, "widgets/list/widget.liquid"), "{% for id in widget.blocksOrder %}<i>{{ id }}</i>{% endfor %}");
  writeFileSync(path.join(projectDir, "widgets/slow/schema.json"), schema("slow"));
  const slow = "{% for a in (1..1000) %}{% for b in (1..10) %}<i>{{ b }}</i>{% endfor %}{% endfor %}";
  writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), slow);
  writeFileSync(path.join(projectDir, "layout.liquid"), slow);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** Every look at the clock finds `ms` more gone by, so a slow render needs no waiting for. */
function slowClock(ms) {
  let now = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => (now += ms));
}

describe("a widget with too many blocks", () => {
  it("renders with 500", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    const html = await renderWidget(deps, "w", listWith(500), {}, "publish", sharedGlobals, 1);
    expect(html.match(/<i>/g)).toHaveLength(500);
    expect(sharedGlobals.renderErrors).toEqual([]);
  });

  it("is shown as an error past that, and recorded so an export is refused", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    const html = await renderWidget(deps, "w", listWith(501), {}, "publish", sharedGlobals, 1);
    expect(html).toContain("widget-error");
    expect(html).not.toContain("<i>");
    expect(sharedGlobals.renderErrors).toEqual([
      { kind: "widget", widgetId: "w", type: "list", message: "This widget has 501 blocks. A widget can have up to 500." },
    ]);
  });

  it("counts blocks the order leaves out, which a template can still loop over", async () => {
    const deps = makeDeps();
    const widget = { ...listWith(501), blocksOrder: ["b0"] };
    expect(await renderWidget(deps, "w", widget, {}, "preview", globals(deps), 1)).toContain("This widget has 501 blocks");
  });

  it("isn't fooled by an order that is not a list, and gives the template an empty one", async () => {
    const deps = makeDeps();
    const { blocks } = listWith(501);
    for (const blocksOrder of [{ a: 1 }, 5, true, "b0"]) {
      const html = await renderWidget(deps, "w", { type: "list", settings: {}, blocks, blocksOrder }, {}, "preview", globals(deps), 1);
      expect(html).toContain("This widget has 501 blocks");
    }
    const blocksOrder = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [i, "b"]));
    const html = await renderWidget(deps, "w", { type: "list", settings: {}, blocks: {}, blocksOrder }, {}, "preview", globals(deps), 1);
    expect(html).not.toContain("<i>");
  });
});

describe("a template that takes too long", () => {
  it("is stopped after 3 seconds as a widget", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    slowClock(1);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(html).toContain("widget-error");
    expect(sharedGlobals.renderErrors).toEqual([
      { kind: "widget", widgetId: "w", type: "slow", message: "This took longer than 3 seconds to render, so it was stopped." },
    ]);
  });

  it("is stopped as a layout too", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    slowClock(1);
    await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "publish", sharedGlobals);
    expect(sharedGlobals.renderErrors).toEqual([
      { kind: "layout", message: "This took longer than 3 seconds to render, so it was stopped." },
    ]);
  });

  it("isn't stopped for time spent waiting for a collection's items", async () => {
    const deps = makeDeps();
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    deps.buildCollectionItemsLoader = () => async () => {
      await new Promise((resolve) => setImmediate(resolve));
      now += 10_000;
      return [{ id: "one" }];
    };
    writeFileSync(
      path.join(projectDir, "widgets/slow/widget.liquid"),
      "{% assign items = 'news' | collection %}{% for item in items %}<i>{{ item.id }}</i>{% endfor %}",
    );
    const sharedGlobals = globals(deps);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(sharedGlobals.renderErrors).toEqual([]);
    expect(html).toContain("<i>one</i>");
  });

  it("isn't stopped for time spent waiting for a snippet, while another request holds the server", async () => {
    const deps = makeDeps();
    writeFileSync(path.join(projectDir, "snippets/part.liquid"), "<i>part</i>");
    writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), "<b>start</b>{% render 'part' %}<b>end</b>");
    // Ten seconds go by each time the render stops to wait and others get a turn.
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let rendering = true;
    const otherRequests = () => rendering && setImmediate(() => ((now += 10_000), otherRequests()));
    otherRequests();
    const sharedGlobals = globals(deps);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    rendering = false;
    expect(sharedGlobals.renderErrors).toEqual([]);
    expect(html).toBe("<b>start</b><i>part</i><b>end</b>");
  });

  it("is stopped when a few steps take long, with no waiting in between", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), "{% assign a = 1 %}{% assign b = 2 %}{% assign c = 3 %}{% assign d = 4 %}");
    slowClock(1000);
    await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(sharedGlobals.renderErrors.map((problem) => problem.message)).toEqual([
      "This took longer than 3 seconds to render, so it was stopped.",
    ]);
  });

  it("isn't stopped when what it waits for arrives right after another request's long work", async () => {
    const deps = makeDeps();
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const arrive = {};
    deps.buildCollectionItemsLoader = () => (type) => new Promise((resolve) => (arrive[type] = () => resolve([{ id: type }])));
    writeFileSync(
      path.join(projectDir, "widgets/slow/widget.liquid"),
      "{% assign a = 'news' | collection %}{% assign b = 'events' | collection %}{{ a[0].id }} {{ b[0].id }}",
    );
    const sharedGlobals = globals(deps);
    const rendering = renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    await vi.waitFor(() => expect(arrive.news).toBeTypeOf("function"));
    // Both run in one turn of the event loop: the render goes on to its second
    // wait, and that ends straight after ten seconds of someone else's work.
    setImmediate(() => arrive.news());
    setImmediate(() => ((now += 10_000), arrive.events()));
    expect(await rendering).toBe("news events");
    expect(sharedGlobals.renderErrors).toEqual([]);
  });

  it("is stopped for slow work after a collection's items arrive, in the same step", async () => {
    const deps = makeDeps();
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    // Reading the title is the slow work: four seconds of it, with no waiting.
    const item = { get title() { return ((now += 4000), "one"); } };
    deps.buildCollectionItemsLoader = () => async () => {
      await new Promise((resolve) => setImmediate(resolve));
      now += 10_000;
      return [item];
    };
    writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), "{% assign titles = 'news' | collection | map: 'title' %}done");
    const sharedGlobals = globals(deps);
    await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(sharedGlobals.renderErrors.map((problem) => problem.message)).toEqual([
      "This took longer than 3 seconds to render, so it was stopped.",
    ]);
  });

  it("is stopped between the filters of one long chain", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), `{{ 'a' ${"| upcase ".repeat(5000)}}}`);
    slowClock(1);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(html).not.toBe("A");
    expect(sharedGlobals.renderErrors.map((problem) => problem.message)).toEqual([
      "This took longer than 3 seconds to render, so it was stopped.",
    ]);
  });

  it("isn't stopped before that", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    slowClock(0.01);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(html.match(/<i>/g)).toHaveLength(10_000);
  });
});

describe("a template that needs too much memory", () => {
  it("is stopped before a huge range is made", async () => {
    const deps = makeDeps();
    const render = async (count) => {
      writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), "{% assign all = (1..widget.settings.count) %}<i>{{ all.size }}</i>");
      const sharedGlobals = globals(deps);
      const html = await renderWidget(deps, "w", { type: "slow", settings: { count } }, {}, "publish", sharedGlobals, 1);
      return { html, problems: sharedGlobals.renderErrors.map((problem) => problem.message) };
    };
    expect(await render(1000)).toEqual({ html: "<i>1000</i>", problems: [] });
    expect((await render(20_000_000)).problems).toEqual(["This needed too much memory to render, so it was stopped."]);
  });

  it("isn't stopped for many ordinary texts, however much they come to together", async () => {
    const deps = makeDeps();
    const items = Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}`, body: "word ".repeat(4000) }));
    deps.buildCollectionItemsLoader = () => async () => items;
    writeFileSync(
      path.join(projectDir, "widgets/slow/widget.liquid"),
      "{% assign items = 'news' | collection %}{% for item in items %}<i>{{ item.body | strip_html | truncate: 20 }}</i>{% endfor %}",
    );
    const sharedGlobals = globals(deps);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(sharedGlobals.renderErrors).toEqual([]);
    expect(html.match(/<i>/g)).toHaveLength(1000);
  });

  it("is stopped when several large steps add up", async () => {
    const deps = makeDeps();
    const render = async (steps) => {
      const ranges = Array.from({ length: steps }, (_, i) => `{% assign r${i} = (1..1000000) %}`).join("");
      writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), ranges);
      const sharedGlobals = globals(deps);
      await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
      return sharedGlobals.renderErrors.map((problem) => problem.message);
    };
    expect(await render(2)).toEqual([]);
    expect(await render(3)).toEqual(["This needed too much memory to render, so it was stopped."]);
  });
});

describe("a template file that is too large", () => {
  it("is refused before it is parsed, which has no time limit", async () => {
    const deps = makeDeps();
    const render = async (size) => {
      writeFileSync(path.join(projectDir, "widgets/slow/widget.liquid"), "x".repeat(size));
      const sharedGlobals = globals(deps);
      await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
      return sharedGlobals.renderErrors.map((problem) => problem.message);
    };
    expect(await render(200_000)).toEqual([]);
    expect(await render(200_001)).toEqual(["This template is longer than 200,000 characters, the most the app renders."]);
  });
});

describe("the error a widget shows in its place", () => {
  it("says what is wrong and where in the template, and leaves the technical lines to the log", async () => {
    writeFileSync(path.join(projectDir, "widgets/list/widget.liquid"), "<b>Prices</b>\n{% if widget.settings.title %}Hello");
    const deps = makeDeps();
    const html = await renderWidget(deps, "w", listWith(1), {}, "preview", globals(deps), 1);
    expect(html).toContain("widget-error");
    expect(html).toContain("not closed, line:2");
    expect(html).toContain("&gt;&gt; 2| {% if widget.settings.title %}Hello");
    expect(html).not.toMatch(/\bat .*renderEngine\.js/);
    expect(html).not.toContain("file://");
    const logged = console.error.mock.calls.flat().find((value) => value instanceof Error);
    expect(logged.stack).toContain("renderEngine.js");
  });

  it("names a missing snippet without the server folder it was looked for in", async () => {
    writeFileSync(path.join(projectDir, "widgets/list/widget.liquid"), "{% render 'badge' %}");
    const deps = makeDeps();
    const html = await renderWidget(deps, "w", listWith(1), {}, "preview", globals(deps), 1);
    expect(html).toContain("&quot;badge&quot; in &quot;snippets,");
    expect(html).not.toContain(root);
  });

  it("keeps only the file name of a path in any other folder", async () => {
    const deps = makeDeps();
    deps.sanitizeWidgetData = () => {
      throw new Error("open '/srv/asset-cache/missing.svg'");
    };
    const html = await renderWidget(deps, "w", listWith(1), {}, "preview", globals(deps), 1);
    expect(html).toContain("open &#039;missing.svg&#039;");
  });

  it("leaves the template's own text alone, paths included", async () => {
    writeFileSync(path.join(projectDir, "widgets/list/widget.liquid"), "<p>/home/docs/guide.html</p>\n{% if x %}");
    const deps = makeDeps();
    const html = await renderWidget(deps, "w", listWith(1), {}, "preview", globals(deps), 1);
    expect(html).toContain("/home/docs/guide.html");
  });

  it("leaves out the template around the mistake when its lines are very long", async () => {
    const long = `${"&".repeat(150_000)}{% if x %}`;
    writeFileSync(path.join(projectDir, "widgets/list/widget.liquid"), long);
    writeFileSync(path.join(projectDir, "layout.liquid"), long);
    const deps = makeDeps();
    const widget = await renderWidget(deps, "w", listWith(1), {}, "preview", globals(deps), 1);
    const layout = await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "preview", globals(deps));
    for (const html of [widget, layout]) {
      expect(html).toContain("not closed, line:1");
      expect(html.length).toBeLessThan(1000);
    }
  });

  it("does the same for the layout", async () => {
    writeFileSync(path.join(projectDir, "layout.liquid"), "{% render 'badge' %}");
    const deps = makeDeps();
    const html = await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "preview", globals(deps));
    expect(html).toContain("&quot;badge&quot; in &quot;snippets,");
    expect(html).not.toContain(root);
  });
});
