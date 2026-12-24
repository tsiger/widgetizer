// Regression tests for render-context caching (#298): invariant inputs
// (media metadata, preprocessed/resolved theme settings, flattened icons,
// runtime site icons, menus, site strings) are computed once per render pass
// or export rather than once per widget and layout.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  renderWidget,
  renderPageLayout,
  renderCollectionItemPage,
  createRenderResources,
  attachRenderResources,
  forgetProjectRenderCaches,
} from "./renderEngine.js";

let root;
let projectDir;
let projectCounter = 0;

function preprocessThemeSettings(raw) {
  const processed = {};
  for (const [group, items] of Object.entries(raw?.settings?.global || {})) {
    if (!Array.isArray(items)) continue;
    processed[group] = {};
    for (const item of items) {
      if (item.id) processed[group][item.id] = item.value ?? item.default ?? null;
    }
  }
  return processed;
}

function makeDeps(overrides = {}) {
  projectCounter += 1;
  return {
    projectId: `proj-cache-${projectCounter}`,
    projectDir,
    coreWidgetsDir: path.join(root, "core-widgets"),
    coreSnippetsDir: path.join(root, "core-snippets"),
    getProjectData: () => ({ id: "p", cleanUrls: false, defaultLanguage: "en", languages: ["el"] }),
    getMediaFiles: vi.fn(async () => ({
      files: [{ filename: "hero.jpg", path: "/uploads/images/hero.jpg", sizes: {} }],
    })),
    listPages: vi.fn(async () => [{ uuid: "page-about", slug: "about", id: "about", name: "About" }]),
    loadSiteStrings: vi.fn(async () => ({ en: { cta: "Go" }, el: { cta: "Πάμε" } })),
    sanitizeWidgetData: () => {},
    preprocessThemeSettings: vi.fn(preprocessThemeSettings),
    buildRuntimeSiteIcons: vi.fn((src, _media, imageBase) => ({ legacyIconHref: src ? `${imageBase}/${src}` : "" })),
    ...overrides,
  };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "wz-render-context-cache-"));
  projectDir = path.join(root, "project");
  for (const dir of [
    "project/snippets",
    "project/assets",
    "project/menus",
    "project/menus/el",
    "project/widgets/card",
    "project/widgets/global/header",
    "core-widgets",
    "core-snippets",
  ]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  writeFileSync(
    path.join(projectDir, "widgets/card/schema.json"),
    JSON.stringify({ type: "card", settings: [{ id: "label", type: "text", default: "Card" }] }),
  );
  writeFileSync(
    path.join(projectDir, "widgets/card/widget.liquid"),
    "<div data-icon=\"{{ icons.star | raw }}\" data-media=\"{{ mediaFiles['hero.jpg'].filename }}\" data-link=\"{{ theme.nav.cta.href }}\">{{ widget.settings.label }}</div>",
  );
  writeFileSync(
    path.join(projectDir, "widgets/global/header/schema.json"),
    JSON.stringify({ type: "header", settings: [] }),
  );
  writeFileSync(
    path.join(projectDir, "widgets/global/header/widget.liquid"),
    "<header data-menu=\"{{ theme.nav.main.items[0].label }}\">{{ icons.star | raw }}</header>",
  );
  writeFileSync(
    path.join(projectDir, "layout.liquid"),
    "<!doctype html><html><body data-prefix=\"{{ globals.outputPathPrefix }}\" data-link=\"{{ theme.nav.cta.href }}\" data-icon=\"{{ icons.star | raw }}\">{{ header | raw }}{{ main_content | raw }}</body></html>",
  );
  writeFileSync(
    path.join(projectDir, "assets/icons.json"),
    JSON.stringify({ prefix: "ic-", groups: { Basic: { star: "STAR-V1" } } }),
  );
  writeFileSync(
    path.join(projectDir, "menus/main.json"),
    JSON.stringify({ uuid: "menu-en", items: [{ label: "English Home", link: "index.html" }] }),
  );
  writeFileSync(
    path.join(projectDir, "menus/el/main.json"),
    JSON.stringify({ uuid: "menu-el", items: [{ label: "Greek Home", link: "el/index.html" }] }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  forgetProjectRenderCaches(projectDir);
  rmSync(root, { recursive: true, force: true });
});

describe("render context caching (#298)", () => {
  it("loads media, theme settings, site icons and icons.json once across a multi-widget preview pass", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: {
        global: {
          general: [{ id: "favicon", type: "image", value: "hero.jpg" }],
          nav: [{ id: "cta", type: "link", value: { pageUuid: "page-about", href: "old.html", text: "About" } }],
        },
      },
    };
    const iconsPath = path.join(projectDir, "assets/icons.json");
    const realStat = fs.stat.bind(fs);
    const statSpy = vi.spyOn(fs, "stat").mockImplementation((target, ...rest) => realStat(target, ...rest));

    // Seed global.iconsCache via a warm first render so the preview mtime path is exercised.
    await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, rawTheme, "preview", {
      projectId: deps.projectId,
      renderMode: "preview",
      enqueuedStyles: new Map(),
      enqueuedScripts: new Map(),
    });

    deps.getMediaFiles.mockClear();
    deps.preprocessThemeSettings.mockClear();
    deps.buildRuntimeSiteIcons.mockClear();
    deps.loadSiteStrings.mockClear();
    statSpy.mockClear();

    const sharedGlobals = {
      projectId: deps.projectId,
      renderMode: "preview",
      enqueuedStyles: new Map(),
      enqueuedScripts: new Map(),
    };

    const widgetsHtml = [];
    for (let i = 1; i <= 5; i += 1) {
      widgetsHtml.push(
        await renderWidget(
          deps,
          `card-${i}`,
          { type: "card", settings: { label: `Card ${i}` } },
          rawTheme,
          "preview",
          sharedGlobals,
          i,
        ),
      );
    }
    const html = await renderPageLayout(
      deps,
      { mainContent: widgetsHtml.join("") },
      { slug: "index" },
      rawTheme,
      "preview",
      sharedGlobals,
    );

    expect(deps.getMediaFiles).toHaveBeenCalledTimes(1);
    expect(deps.preprocessThemeSettings).toHaveBeenCalledTimes(1);
    expect(deps.buildRuntimeSiteIcons).toHaveBeenCalledTimes(1);
    expect(deps.loadSiteStrings).toHaveBeenCalledTimes(1);
    const iconStatCalls = statSpy.mock.calls.filter(([p]) => p === iconsPath);
    expect(iconStatCalls).toHaveLength(1);
    expect(html).toContain('data-icon="STAR-V1"');
    expect(html).toContain('data-media="hero.jpg"');
    expect(html).toContain('data-link="about.html"');
  });

  it("still detects icons.json edits between separate preview renders", async () => {
    const deps = makeDeps();
    const iconsPath = path.join(projectDir, "assets/icons.json");

    const first = await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "preview", {});
    expect(first).toContain('data-icon="STAR-V1"');

    writeFileSync(iconsPath, JSON.stringify({ prefix: "ic-", groups: { Basic: { star: "STAR-V2" } } }));
    const future = new Date(Date.now() + 5000);
    utimesSync(iconsPath, future, future);

    const second = await renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "preview", {});
    expect(second).toContain('data-icon="STAR-V2"');
  });

  it("shares export resources across mixed depths without leaking root vs nested prefixes", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: {
        global: {
          nav: [{ id: "cta", type: "link", value: { pageUuid: "page-about", href: "old.html", text: "About" } }],
        },
      },
    };
    const pagesByUuid = new Map([["page-about", { uuid: "page-about", slug: "about", id: "about", name: "About" }]]);
    const mediaData = await deps.getMediaFiles();
    deps.getMediaFiles.mockClear();

    const resources = createRenderResources({
      projectId: deps.projectId,
      projectDir: deps.projectDir,
      mediaData,
    });

    const rootGlobals = attachRenderResources(
      {
        projectId: deps.projectId,
        renderMode: "publish",
        outputPathPrefix: "",
        pagesByUuid,
        enqueuedStyles: new Map(),
        enqueuedScripts: new Map(),
      },
      resources,
    );
    const nestedGlobals = attachRenderResources(
      {
        projectId: deps.projectId,
        renderMode: "publish",
        outputPathPrefix: "../",
        pagesByUuid,
        enqueuedStyles: new Map(),
        enqueuedScripts: new Map(),
      },
      resources,
    );

    const rootCard = await renderWidget(deps, "c1", { type: "card", settings: {} }, rawTheme, "publish", rootGlobals, 1);
    const rootHtml = await renderPageLayout(deps, { mainContent: rootCard }, { slug: "index" }, rawTheme, "publish", rootGlobals);

    const nestedCard = await renderWidget(deps, "c2", { type: "card", settings: {} }, rawTheme, "publish", nestedGlobals, 1);
    const nestedHtml = await renderPageLayout(
      deps,
      { mainContent: nestedCard },
      { slug: "blog/post" },
      rawTheme,
      "publish",
      nestedGlobals,
    );

    expect(deps.getMediaFiles).toHaveBeenCalledTimes(0);
    expect(deps.preprocessThemeSettings).toHaveBeenCalledTimes(1);
    expect(deps.loadSiteStrings).toHaveBeenCalledTimes(1);
    expect(rootHtml).toContain('data-link="about.html"');
    expect(nestedHtml).toContain('data-link="../about.html"');
  });

  it("resolves theme-level menus using the item language on collection item pages", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: {
        global: {
          nav: [{ id: "main", type: "menu", value: "main" }],
        },
      },
    };
    const pagesByUuid = new Map();
    const sharedGlobals = {
      projectId: deps.projectId,
      renderMode: "publish",
      outputPathPrefix: "../../",
      pagesByUuid,
      enqueuedStyles: new Map(),
      enqueuedScripts: new Map(),
    };

    const { html, mainContentHtml } = await renderCollectionItemPage(deps, {
      schema: { type: "blog", slugPrefix: "blog", settings: [{ id: "title", type: "text", usedAsTitle: true }] },
      item: { uuid: "item-1", slug: "post", language: "el", settings: { title: "Post" } },
      template: "<article data-item-menu=\"{{ theme.nav.main.items[0].label }}\">{{ item.settings.title }}</article>",
      rawThemeSettings: rawTheme,
      renderMode: "publish",
      sharedGlobals,
      headerData: { type: "header", settings: {} },
      footerData: null,
      areasData: {},
      projectData: { id: deps.projectId, cleanUrls: false, defaultLanguage: "en", languages: ["el"] },
      siteUrl: "",
      prepareItem: (item) => item,
      buildItemPageData: (_schema, item) => ({ id: "blog-post", slug: "blog/post", name: "Post", language: item.language }),
    });

    expect(deps.getMediaFiles).toHaveBeenCalledTimes(1);
    expect(deps.preprocessThemeSettings).toHaveBeenCalledTimes(1);
    expect(mainContentHtml).toContain('data-item-menu="Greek Home"');
    expect(html).toContain('data-menu="Greek Home"');
  });

  it("isolates theme-level menu resolution across languages at the same depth sharing resources", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: {
        global: {
          nav: [{ id: "main", type: "menu", value: "main" }],
        },
      },
    };
    const resources = createRenderResources();
    const pagesByUuid = new Map();

    const enGlobals = attachRenderResources(
      {
        projectId: deps.projectId,
        renderMode: "publish",
        outputPathPrefix: "",
        pagesByUuid,
        currentPageData: { id: "index", slug: "index", language: "en" },
        enqueuedStyles: new Map(),
        enqueuedScripts: new Map(),
      },
      resources,
    );
    const elGlobals = attachRenderResources(
      {
        projectId: deps.projectId,
        renderMode: "publish",
        outputPathPrefix: "",
        pagesByUuid,
        currentPageData: { id: "index", slug: "index", language: "el" },
        enqueuedStyles: new Map(),
        enqueuedScripts: new Map(),
      },
      resources,
    );

    const enHeader = await renderWidget(deps, "header", { type: "header", settings: {} }, rawTheme, "publish", enGlobals, null);
    const elHeader = await renderWidget(deps, "header", { type: "header", settings: {} }, rawTheme, "publish", elGlobals, null);

    expect(deps.preprocessThemeSettings).toHaveBeenCalledTimes(1);
    expect(enHeader).toContain('data-menu="English Home"');
    expect(elHeader).toContain('data-menu="Greek Home"');
  });

  it("re-resolves theme links when callers share resources across different page maps", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: {
        global: {
          nav: [{ id: "cta", type: "link", value: { pageUuid: "page-about", href: "old.html", text: "About" } }],
        },
      },
    };
    const resources = createRenderResources();

    const renderWithPages = (pagesByUuid) =>
      renderPageLayout(
        deps,
        { mainContent: "" },
        { slug: "index" },
        rawTheme,
        "publish",
        attachRenderResources(
          {
            projectId: deps.projectId,
            renderMode: "publish",
            outputPathPrefix: "",
            pagesByUuid,
            enqueuedStyles: new Map(),
            enqueuedScripts: new Map(),
          },
          resources,
        ),
      );

    const present = await renderWithPages(
      new Map([["page-about", { uuid: "page-about", slug: "about", id: "about", name: "About" }]]),
    );
    const absent = await renderWithPages(new Map());
    const renamed = await renderWithPages(
      new Map([["page-about", { uuid: "page-about", slug: "company", id: "company", name: "Company" }]]),
    );

    expect(present).toContain('data-link="about.html"');
    expect(absent).toContain('data-link=""');
    expect(renamed).toContain('data-link="company.html"');
  });

  // Globals as `generateSite` makes them: fresh for each page, sharing one set of resources.
  const exportGlobals = (deps, resources, extra = {}) =>
    attachRenderResources(
      {
        projectId: deps.projectId,
        renderMode: "publish",
        outputPathPrefix: "",
        enqueuedStyles: new Map(),
        enqueuedScripts: new Map(),
        ...extra,
      },
      resources,
    );

  it("points the site icon at the images from every folder depth when the export makes no icons", async () => {
    writeFileSync(path.join(projectDir, "layout.liquid"), '<html><body data-icon="{{ site_icons.legacyIconHref }}"></body></html>');
    const deps = makeDeps();
    const rawTheme = { settings: { global: { general: [{ id: "favicon", type: "image", value: "hero.jpg" }] } } };
    const resources = createRenderResources();
    const render = (outputPathPrefix) =>
      renderPageLayout(
        deps,
        { mainContent: "" },
        { slug: "index" },
        rawTheme,
        "publish",
        exportGlobals(deps, resources, { outputPathPrefix }),
      );

    expect(await render("")).toContain('data-icon="assets/images/hero.jpg"');
    expect(await render("../")).toContain('data-icon="../assets/images/hero.jpg"');
  });

  it("follows Clean URLs when renders sharing resources differ on it", async () => {
    const deps = makeDeps();
    const rawTheme = {
      settings: { global: { nav: [{ id: "cta", type: "link", value: { pageUuid: "page-about", href: "old.html" } }] } },
    };
    const pagesByUuid = new Map([["page-about", { uuid: "page-about", slug: "about", id: "about", name: "About" }]]);
    const resources = createRenderResources();
    const render = (cleanUrls) =>
      renderPageLayout(
        deps,
        { mainContent: "" },
        { slug: "index" },
        rawTheme,
        "publish",
        exportGlobals(deps, resources, { pagesByUuid, cleanUrls }),
      );

    expect(await render(false)).toContain('data-link="about.html"');
    expect(await render(true)).toContain('data-link="about"');
  });

  it("reads icons.json again when the project's render caches are dropped during an export", async () => {
    const deps = makeDeps();
    const resources = createRenderResources();
    const render = () =>
      renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "publish", exportGlobals(deps, resources));

    expect(await render()).toContain('data-icon="STAR-V1"');
    writeFileSync(
      path.join(projectDir, "assets/icons.json"),
      JSON.stringify({ prefix: "ic-", groups: { Basic: { star: "STAR-V2" } } }),
    );
    forgetProjectRenderCaches(projectDir);
    expect(await render()).toContain('data-icon="STAR-V2"');
  });

  it("asks for a media list that can't be read once per preview, and still renders", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = makeDeps({
      getMediaFiles: vi.fn(async () => {
        throw new Error("db unavailable");
      }),
    });
    const sharedGlobals = { projectId: deps.projectId, enqueuedStyles: new Map(), enqueuedScripts: new Map() };

    for (let i = 1; i <= 3; i += 1) {
      const card = { type: "card", settings: { label: `Card ${i}` } };
      expect(await renderWidget(deps, `card-${i}`, card, {}, "preview", sharedGlobals, i)).toContain(`Card ${i}`);
    }
    expect(deps.getMediaFiles).toHaveBeenCalledTimes(1);
  });
});
