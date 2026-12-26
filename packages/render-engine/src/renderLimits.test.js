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

  it("isn't stopped before that", async () => {
    const deps = makeDeps();
    const sharedGlobals = globals(deps);
    slowClock(0.01);
    const html = await renderWidget(deps, "w", { type: "slow", settings: {} }, {}, "publish", sharedGlobals, 1);
    expect(html.match(/<i>/g)).toHaveLength(10_000);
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
