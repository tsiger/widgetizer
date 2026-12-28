// @vitest-environment jsdom
/**
 * Link targets cover every language (§4a): a page that exists only in Greek must
 * still be linkable from English. Pages arrive in one response; the collection
 * listing is per language, so it is asked once per language.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const getAllPages = vi.fn();
const getCollectionSchemas = vi.fn();
const getCollectionItems = vi.fn();

vi.mock("../../queries/pageManager", () => ({ getAllPages: (...args) => getAllPages(...args) }));
vi.mock("../../queries/collectionManager", () => ({
  getCollectionSchemas: (...args) => getCollectionSchemas(...args),
  getCollectionItems: (...args) => getCollectionItems(...args),
}));

const { default: useLinkTargets, invalidateLinkTargetsCache } = await import("../useLinkTargets");
const { default: useProjectStore } = await import("../../stores/projectStore");

function Probe() {
  const { options, loading, failed, retry } = useLinkTargets();
  if (loading) return <div>loading</div>;
  return (
    <>
      <div data-testid="targets">{options.map((o) => `${o.label}:${o.language}`).join("|")}</div>
      {failed && (
        <button type="button" onClick={retry}>
          failed
        </button>
      )}
    </>
  );
}

const targets = () => screen.getByTestId("targets").textContent.split("|");

const setSiteLanguages = (languages) =>
  useProjectStore.setState({ activeProject: { id: "p1", defaultLanguage: "en", languages } });

beforeEach(() => {
  invalidateLinkTargetsCache();
  getAllPages.mockReset().mockResolvedValue([
    { uuid: "u-about", name: "About", slug: "about", language: "en" },
    { uuid: "u-sxetika", name: "Sxetika", slug: "sxetika", language: "el" },
  ]);
  getCollectionSchemas.mockReset().mockResolvedValue([
    { type: "news", slugPrefix: "news", displayNamePlural: "News", hasItemPages: true },
  ]);
  getCollectionItems.mockReset().mockImplementation(async (type, params) =>
    params?.language === "el"
      ? [{ uuid: "i-el", title: "Kalimera", slug: "kalimera" }]
      : [{ uuid: "i-en", title: "Launch day", slug: "launch-day" }],
  );
});

afterEach(cleanup);

describe("useLinkTargets across languages", () => {
  it("offers every language's pages and items, stamped and grouped language-major", async () => {
    setSiteLanguages(["el"]);
    render(<Probe />);

    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(targets()).toEqual(["About:en", "Launch day:en", "Sxetika:el", "Kalimera:el"]);
  });

  it("asks the collection listing once per language, naming only the non-default ones", async () => {
    setSiteLanguages(["el"]);
    render(<Probe />);

    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(getCollectionItems.mock.calls).toEqual([
      ["news", { language: undefined }],
      ["news", { language: "el" }],
    ]);
  });

  it("asks exactly once, with no language, while the site has one", async () => {
    setSiteLanguages([]);
    getAllPages.mockResolvedValue([{ uuid: "u-about", name: "About", slug: "about", language: "en" }]);
    render(<Probe />);

    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(getCollectionItems.mock.calls).toEqual([["news", { language: undefined }]]);
    expect(targets()).toEqual(["About:en", "Launch day:en"]);
  });

  // The project id stays the same when a language is added or removed, so a cache
  // keyed by it alone would keep answering with the old set of languages.
  it("reloads when a language is added, inside the cache window", async () => {
    setSiteLanguages([]);
    getAllPages.mockResolvedValue([
      { uuid: "u-about", name: "About", slug: "about", language: "en" },
      { uuid: "u-sxetika", name: "Sxetika", slug: "sxetika", language: "el" },
    ]);
    const { rerender } = render(<Probe />);
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));

    setSiteLanguages(["el"]);
    rerender(<Probe />);
    await waitFor(() => expect(targets()).toContain("Sxetika:el"));
  });

  it("reloads when a language is removed, rather than keeping its targets selectable", async () => {
    setSiteLanguages(["el"]);
    render(<Probe />);
    await waitFor(() => expect(targets()).toContain("Sxetika:el"));

    cleanup();
    setSiteLanguages([]);
    render(<Probe />);
    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(targets()).toEqual(["About:en", "Launch day:en"]);
  });

  it("still serves one project's cache across a remount", async () => {
    setSiteLanguages(["el"]);
    render(<Probe />);
    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    const firstLoad = getAllPages.mock.calls.length;

    cleanup();
    render(<Probe />);
    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(getAllPages.mock.calls.length).toBe(firstLoad);
  });

  it("clears every language's entry for a project when it is invalidated", async () => {
    setSiteLanguages(["el"]);
    render(<Probe />);
    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());

    cleanup();
    invalidateLinkTargetsCache("p1");
    render(<Probe />);
    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(getAllPages.mock.calls.length).toBe(2);
  });

  it("does not cache a load that an invalidation overtook, nor drop the load that replaced it", async () => {
    setSiteLanguages([]);
    // The first load reads the page list from before the page was created, and
    // its reply is held until a second load is under way.
    let releaseStale;
    getAllPages
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseStale = () => resolve([{ uuid: "u-about", name: "About", slug: "about", language: "en" }]);
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise(() => {
            // Still loading when the stale reply lands.
          }),
      );
    const first = render(<Probe />);
    await waitFor(() => expect(getAllPages).toHaveBeenCalledTimes(1));
    first.unmount();

    // A page is created mid-load; a picker opened now starts a fresh load.
    invalidateLinkTargetsCache("p1");
    render(<Probe />);
    await waitFor(() => expect(getAllPages).toHaveBeenCalledTimes(2));

    await act(async () => releaseStale());

    // A third picker joins the newer load instead of reading the stale reply from
    // the cache or starting a load of its own.
    getAllPages.mockResolvedValue([
      { uuid: "u-about", name: "About", slug: "about", language: "en" },
      { uuid: "u-new", name: "New", slug: "new", language: "en" },
    ]);
    cleanup();
    render(<Probe />);
    expect(screen.getByText("loading")).toBeTruthy();
    expect(getAllPages).toHaveBeenCalledTimes(2);
  });

  // A theme update can add pages while a picker is on screen.
  it("reloads a mounted picker when its project is invalidated, keeping its options meanwhile", async () => {
    setSiteLanguages([]);
    render(<Probe />);
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));

    let release;
    getAllPages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ uuid: "u-new", name: "New", slug: "new", language: "en" }]);
        }),
    );
    act(() => invalidateLinkTargetsCache("p1"));
    expect(getAllPages).toHaveBeenCalledTimes(2);
    expect(targets()).toEqual(["About:en", "Launch day:en"]);

    await act(async () => release());
    await waitFor(() => expect(targets()).toEqual(["New:en", "Launch day:en"]));
  });

  it("a mounted picker shows the reload, not the load an invalidation overtook", async () => {
    setSiteLanguages([]);
    let releaseStale;
    getAllPages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseStale = () => resolve([{ uuid: "u-old", name: "Old", slug: "old", language: "en" }]);
        }),
    );
    render(<Probe />);
    act(() => invalidateLinkTargetsCache("p1"));
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));

    await act(async () => releaseStale());
    expect(targets()).toEqual(["About:en", "Launch day:en"]);
  });

  it("leaves a mounted picker alone when another project is invalidated", async () => {
    setSiteLanguages([]);
    render(<Probe />);
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));
    act(() => invalidateLinkTargetsCache("p2"));
    expect(getAllPages).toHaveBeenCalledTimes(1);
  });

  it("keeps the other languages when one language's items cannot be read", async () => {
    setSiteLanguages(["el"]);
    getCollectionItems.mockImplementation(async (type, params) => {
      if (params?.language === "el") throw new Error("boom");
      return [{ uuid: "i-en", title: "Launch day", slug: "launch-day" }];
    });
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Probe />);

    await waitFor(() => expect(screen.queryByTestId("targets")).toBeTruthy());
    expect(targets()).toEqual(["About:en", "Launch day:en", "Sxetika:el"]);
    consoleErrorSpy.mockRestore();
  });
});

describe("useLinkTargets when targets can't be loaded", () => {
  it("reports a page list that failed, and Try again loads it", async () => {
    setSiteLanguages([]);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getAllPages.mockRejectedValueOnce(Object.assign(new Error("Failed to get pages"), { code: "UNEXPECTED_REPLY" }));
    render(<Probe />);

    fireEvent.click(await screen.findByRole("button", { name: "failed" }));
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));
    expect(screen.queryByRole("button", { name: "failed" })).toBeNull();
    consoleErrorSpy.mockRestore();
  });

  it("reports a load that missed some items, and doesn't keep it for the next picker", async () => {
    setSiteLanguages([]);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getCollectionItems.mockRejectedValueOnce(new Error("boom"));
    const first = render(<Probe />);

    expect(await screen.findByRole("button", { name: "failed" })).toBeTruthy();
    expect(targets()).toEqual(["About:en"]);
    first.unmount();

    render(<Probe />);
    await waitFor(() => expect(targets()).toEqual(["About:en", "Launch day:en"]));
    expect(screen.queryByRole("button", { name: "failed" })).toBeNull();
    consoleErrorSpy.mockRestore();
  });

  it("Try again in one picker refreshes every picker on screen", async () => {
    setSiteLanguages([]);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getAllPages.mockRejectedValueOnce(new Error("Failed to get pages"));
    render(
      <>
        <Probe />
        <Probe />
      </>,
    );

    const buttons = await screen.findAllByRole("button", { name: "failed" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "failed" })).toHaveLength(0));
    expect(screen.getAllByTestId("targets").map((el) => el.textContent)).toEqual([
      "About:en|Launch day:en",
      "About:en|Launch day:en",
    ]);
    consoleErrorSpy.mockRestore();
  });
});
