// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route, Outlet } from "react-router-dom";

// PagePreview is a headless child of SitePreviewLayout (C4 + one-shot #17): it no
// longer mounts the live-edit PreviewPanel. It loads the saved page, requests a
// standalone render token, and reports { src, loading, notFound } up to the layout
// via the outlet context. Two behaviours are pinned:
//   1. The boot-race gate (Electron + web): a freshly opened preview window
//      cold-boots and activeProject resolves a beat AFTER first render, so the
//      page must NOT load until activeProject is seeded (regression guard for the
//      did-fail-load -3 abort).
//   2. The one-shot resolve: once the page is loaded it fetches a token and
//      reports the iframe src — no PreviewPanel, no live-edit machinery.

const loadPage = vi.fn();
const fetchPreviewToken = vi.fn();
const getPage = vi.fn();

let projectState;
let pageState;
let themeState;

// pageStore is read both as a selector hook and via getState() (for globalWidgets
// inside the async resolve), so the mock supports both call shapes.
function makeStore(getState) {
  const hook = (selector) => (selector ? selector(getState()) : getState());
  hook.getState = getState;
  return hook;
}

vi.mock("@widgetizer/editor-ui/stores/projectStore", () => ({
  default: makeStore(() => projectState),
}));
vi.mock("@widgetizer/editor-ui/stores/pageStore", () => ({
  default: makeStore(() => pageState),
}));
vi.mock("@widgetizer/editor-ui/stores/themeStore", () => ({
  default: makeStore(() => themeState),
}));
vi.mock("@widgetizer/editor-ui/queries/previewManager", () => ({
  fetchPreviewToken: (...args) => fetchPreviewToken(...args),
}));
vi.mock("@widgetizer/editor-ui/queries/pageManager", () => ({
  getPage: (...args) => getPage(...args),
}));

import PagePreview from "../PagePreview.jsx";

// Capture every setPreview() the child reports so tests can assert the sequence.
let reports;
const setPreview = (s) => reports.push(s); // one identity, as the layout's own
function CaptureLayout() {
  return <Outlet context={{ setPreview }} />;
}

function renderPreview(entry = "/preview/contact") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/preview" element={<CaptureLayout />}>
          <Route path=":pageId" element={<PagePreview />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  loadPage.mockClear();
  fetchPreviewToken.mockReset();
  getPage.mockReset();
  reports = [];
  projectState = { activeProject: null };
  pageState = { page: null, loading: true, error: null, loadPage, globalWidgets: {} };
  themeState = { settings: {} };
});

describe("PagePreview — boot-race gate", () => {
  it("does not load the page until the active project is seeded", () => {
    projectState = { activeProject: null };
    renderPreview();
    expect(loadPage).not.toHaveBeenCalled();
  });

  it("loads the page once the active project is seeded", () => {
    projectState = { activeProject: { id: "p1" } };
    renderPreview();
    expect(loadPage).toHaveBeenCalledWith("contact", undefined);
  });

  it("reports a loading state (no notFound) while the project is unseeded", () => {
    projectState = { activeProject: null };
    renderPreview();
    expect(reports.at(-1)).toEqual({ src: null, loading: true, notFound: false });
  });
});

describe("PagePreview — one-shot token resolve", () => {
  it("fetches a standalone token and reports the iframe src once the page is loaded", async () => {
    projectState = { activeProject: { id: "p1" } };
    // The page store's areas go with the page: a load can repair ids in them, and the
    // server renders its stored areas for any area not sent.
    pageState = {
      page: { id: "contact", widgets: {} },
      loading: false,
      error: null,
      loadPage,
      globalWidgets: { header: {} },
      sharedAreas: { before_footer: { widgets: {}, widgetsOrder: [] } },
    };
    fetchPreviewToken.mockResolvedValue({ token: "tok123" });

    renderPreview();

    await waitFor(() => expect(fetchPreviewToken).toHaveBeenCalled());
    // The page + its global widgets are sent with the standalone preview mode.
    expect(fetchPreviewToken).toHaveBeenCalledWith(
      {
        id: "contact",
        widgets: {},
        globalWidgets: { header: {} },
        sharedAreas: { before_footer: { widgets: {}, widgetsOrder: [] } },
      },
      {},
      "standalone",
      1,
    );
    await waitFor(() => {
      const last = reports.at(-1);
      expect(last.notFound).toBe(false);
      expect(last.loading).toBe(false);
      expect(last.src).toContain("/render/tok123");
    });
  });

  it("asks for the page number in the route", async () => {
    projectState = { activeProject: { id: "p1" } };
    pageState = { page: { id: "blog", widgets: {} }, loading: false, error: null, loadPage, globalWidgets: {} };
    fetchPreviewToken.mockResolvedValue({ token: "tok2" });

    render(
      <MemoryRouter initialEntries={["/preview/paged/blog/2"]}>
        <Routes>
          <Route path="/preview" element={<CaptureLayout />}>
            <Route path=":pageId" element={<PagePreview />} />
            <Route path="paged/:pageId/:pageNumber" element={<PagePreview />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(fetchPreviewToken).toHaveBeenCalled());
    expect(loadPage).toHaveBeenCalledWith("blog", undefined);
    expect(fetchPreviewToken.mock.calls.at(-1)[3]).toBe(2);
  });

  it("reports notFound when the page is missing", () => {
    projectState = { activeProject: { id: "p1" } };
    pageState = { page: null, loading: false, error: null, loadPage, globalWidgets: {} };
    renderPreview();
    expect(reports.at(-1)).toEqual({ src: null, loading: false, notFound: true });
  });

  it("reports notFound when the token request fails", async () => {
    projectState = { activeProject: { id: "p1" } };
    pageState = { page: { id: "contact", widgets: {} }, loading: false, error: null, loadPage, globalWidgets: {} };
    fetchPreviewToken.mockRejectedValue(new Error("boom"));

    renderPreview();

    await waitFor(() => expect(reports.at(-1)).toEqual({ src: null, loading: false, notFound: true }));
  });
});

// The published site serves a homepage stored as `home` at index.html, like
// `index`, so homepage links reach the preview as "index".
describe("PagePreview — homepage stored as home", () => {
  it("loads home when the project has no index page", async () => {
    projectState = { activeProject: { id: "p1" } };
    getPage.mockRejectedValue(Object.assign(new Error("Page not found"), { status: 404 }));
    renderPreview("/preview/index");
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("home", undefined));
  });

  it("keeps index when the check fails for another reason, so the real error shows", async () => {
    projectState = { activeProject: { id: "p1" } };
    getPage.mockRejectedValue(Object.assign(new Error("Server error"), { status: 500 }));
    renderPreview("/preview/index");
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("index", undefined));
    expect(loadPage).not.toHaveBeenCalledWith("home", undefined);
  });

  it("loads index when it exists", async () => {
    projectState = { activeProject: { id: "p1" } };
    getPage.mockResolvedValue({ slug: "index" });
    renderPreview("/preview/index");
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("index", undefined));
    expect(loadPage).not.toHaveBeenCalledWith("home", undefined);
  });
});

describe("PagePreview after a theme update applied in another tab", () => {
  const tree = () => (
    <MemoryRouter initialEntries={["/preview/contact"]}>
      <Routes>
        <Route path="/preview" element={<CaptureLayout />}>
          <Route path=":pageId" element={<PagePreview />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  async function shown() {
    projectState = { activeProject: { id: "p1" } };
    pageState = {
      page: { id: "contact", widgets: {} },
      loading: false,
      error: null,
      loadPage,
      globalWidgets: {},
      sharedAreas: {},
      themeRevision: 0,
    };
    fetchPreviewToken.mockResolvedValueOnce({ token: "t1" });
    const view = render(tree());
    await waitFor(() => expect(reports.at(-1).src).toContain("/render/t1"));
    reports = [];
    pageState = { ...pageState, themeRevision: 1 };
    return view;
  }

  it("shows the page again without a loader in between", async () => {
    const view = await shown();
    fetchPreviewToken.mockResolvedValueOnce({ token: "t2" });
    view.rerender(tree());
    await waitFor(() => expect(reports.at(-1)?.src).toContain("/render/t2"));
    expect(reports.every((report) => report.src && !report.loading)).toBe(true);
  });

  it("keeps the page on show when it can't be rendered again", async () => {
    const view = await shown();
    fetchPreviewToken.mockRejectedValueOnce(new Error("offline"));
    view.rerender(tree());
    await waitFor(() => expect(fetchPreviewToken).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reports.filter((report) => !report.src)).toEqual([]);
  });
});
