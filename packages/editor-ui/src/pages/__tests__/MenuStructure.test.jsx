// @vitest-environment jsdom
/**
 * The menu structure page with its real editor. Whatever is typed has to reach
 * the menu that Save sends, however fast it arrives and while a save is running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz";
const PAGE_OPTION = { value: "page-1", label: "About", slug: "about", isPage: true, group: "Pages" };

const getMenu = vi.fn();
const updateMenu = vi.fn();
const showToast = vi.fn();
const t = (key) => key;
const linkTargets = { options: [PAGE_OPTION], failed: false, retry: () => {} };
let params = { id: "main" };
let hasUnsavedChanges = false;

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal()),
  useParams: () => params,
  useNavigate: () => vi.fn(),
}));
vi.mock("../../queries/menuManager", () => ({
  getMenu: (...args) => getMenu(...args),
  updateMenu: (...args) => updateMenu(...args),
}));
vi.mock("../../stores/toastStore", () => ({ default: (selector) => selector({ showToast }) }));
vi.mock("../../hooks/useGuardedFormPage", () => ({
  default: (isDirty) => {
    hasUnsavedChanges = isDirty;
    return { getDirtyTitle: (title) => title };
  },
}));
vi.mock("../../hooks/useLinkTargets", () => ({ default: () => linkTargets }));
vi.mock("../../lib/routeBase.jsx", () => ({ useEditorPath: () => (path) => path }));

const { default: MenuStructure } = await import("../MenuStructure.jsx");

const item = (id, label, link = "", items = []) => ({ id, label, link, items });
const menuOf = (...items) => ({ id: "main", name: "Main", language: "en", items });

/** What the server answers to a save: the menu it was sent, with a new date. */
const saved = (menu) => ({ ...structuredClone(menu), updated: "2026-01-02T00:00:00.000Z" });

const labels = () => screen.getAllByPlaceholderText("Menu item label").map((input) => input.value);
const labelInput = (index = 0) => screen.getAllByPlaceholderText("Menu item label")[index];
const linkInput = (index = 0) => screen.getAllByPlaceholderText("Select page or type URL...")[index];
const saveButton = () => screen.getByRole("button", { name: /^menuStructure\.(save|saving)$/ });
const setText = (input, value) => fireEvent.change(input, { target: { value } });
const lastSent = () => updateMenu.mock.calls.at(-1)[1];

/** A row's buttons: expand (with children), the link box's arrow, add child, delete. */
const rowButtons = (id) => [...document.querySelectorAll(`[data-menu-sortable-id="${id}"] button`)];
const expandItem = (id) => fireEvent.click(rowButtons(id)[0]);
const deleteItem = (id) => fireEvent.click(rowButtons(id).at(-1));

async function open(menu) {
  getMenu.mockResolvedValue(menu);
  const view = render(<MenuStructure />, { wrapper: MemoryRouter });
  await screen.findByText("Menu Structure");
  return view;
}

/**
 * Runs `change` as a browser would, then returns every value `read` gives over
 * the next 100 ms. `act` would run React's effects after each step, which hides
 * lost letters, and would never return while the editor and the page keep
 * swapping two versions of the menu.
 */
async function withoutAct(change, read) {
  const seen = new Set();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    change();
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.add(read());
    }
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  }
  return [...seen];
}

/**
 * Starts a save that waits for the returned `reply` or `fail`. Both check that
 * the labels are then `expected`, and stay that way.
 */
async function startSave() {
  let reply;
  let fail;
  updateMenu.mockImplementationOnce(
    (_id, menu) =>
      new Promise((resolve, reject) => {
        const settle = async (answer, expected) =>
          expect(await withoutAct(answer, () => labels().join())).toEqual([expected.join()]);
        reply = (...expected) => settle(() => resolve(saved(menu)), expected);
        fail = (message, ...expected) => settle(() => reject(new Error(message)), expected);
      }),
  );
  await act(async () => fireEvent.click(saveButton()));
  return { reply, fail };
}

async function save() {
  await act(async () => fireEvent.click(saveButton()));
  return lastSent();
}

/**
 * Types the text into an empty field and leaves it, with no pause between the
 * letters, as text-expander apps do. Checks that the field then holds the text
 * and stays that way.
 */
async function typeAllAtOnce(input, text) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const shown = await withoutAct(
    () => {
      for (const letter of text) {
        setValue.call(input, input.value + letter);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      // Until it is left, the link box shows what was typed even if the menu lost some.
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    },
    () => input.value,
  );
  expect(shown).toEqual([text]);
}

beforeEach(() => {
  params = { id: "main" };
  hasUnsavedChanges = false;
  showToast.mockReset();
  getMenu.mockReset();
  updateMenu.mockReset().mockImplementation(async (_id, menu) => saved(menu));
});
afterEach(cleanup);

describe("letters that arrive all at once", () => {
  it("all stay in a label, and are saved", async () => {
    await open(menuOf(item("a", "")));
    await typeAllAtOnce(labelInput(), ALPHABET);
    expect((await save()).items[0].label).toBe(ALPHABET);
  });

  it("all stay in a link, and are saved", async () => {
    await open(menuOf(item("a", "Home")));
    await typeAllAtOnce(linkInput(), ALPHABET);
    expect((await save()).items[0].link).toBe(ALPHABET);
  });

  it("all stay in a nested item's label", async () => {
    await open(menuOf(item("a", "Home", "", [item("b", "")])));
    expandItem("a");
    await typeAllAtOnce(labelInput(1), ALPHABET);
    expect((await save()).items[0].items[0].label).toBe(ALPHABET);
  });
});

describe("edits while the menu is being saved", () => {
  it("keeps a label typed since the save started, still unsaved", async () => {
    await open(menuOf(item("a", "Home")));
    setText(labelInput(), "First");
    const { reply } = await startSave();
    setText(labelInput(), "First and more");
    await reply("First and more");
    expect(hasUnsavedChanges).toBe(true);
    expect(saveButton()).toBeEnabled();

    expect(await save()).toMatchObject({
      updated: "2026-01-02T00:00:00.000Z",
      items: [{ id: "a", label: "First and more" }],
    });
    expect(hasUnsavedChanges).toBe(false);
  });

  it("keeps a link typed since the save started", async () => {
    await open(menuOf(item("a", "Home")));
    setText(linkInput(), "/first");
    const { reply } = await startSave();
    setText(linkInput(), "/first-and-more");
    fireEvent.blur(linkInput());
    await reply("Home");

    expect(linkInput()).toHaveValue("/first-and-more");
    expect(hasUnsavedChanges).toBe(true);
    expect((await save()).items[0].link).toBe("/first-and-more");
  });

  it("keeps an item added and an item deleted since the save started", async () => {
    await open(menuOf(item("a", "Home"), item("b", "Blog")));
    setText(labelInput(), "Start");
    const { reply } = await startSave();
    fireEvent.click(screen.getByRole("button", { name: "Add Item" }));
    deleteItem("b");
    await reply("Start", "New Item");
    expect(hasUnsavedChanges).toBe(true);
  });

  it("has unsaved changes when an edit that was sent is undone before the reply", async () => {
    await open(menuOf(item("a", "Home")));
    setText(labelInput(), "Start");
    const { reply } = await startSave();
    setText(labelInput(), "Home");
    await reply("Home");
    expect(hasUnsavedChanges).toBe(true);
  });

  it("shows the menu as the server stored it when nothing was edited since", async () => {
    await open(menuOf(item("a", "Home")));
    setText(labelInput(), "<b>Start</b>");
    updateMenu.mockResolvedValueOnce(saved(menuOf(item("a", "Start"))));
    await act(async () => fireEvent.click(saveButton()));

    expect(labels()).toEqual(["Start"]);
    expect(hasUnsavedChanges).toBe(false);
    expect(saveButton()).toBeDisabled();
  });

  it("keeps everything when the save fails, and it can be saved again", async () => {
    await open(menuOf(item("a", "Home")));
    setText(labelInput(), "First");
    const { fail } = await startSave();
    setText(labelInput(), "First and more");
    await fail("No connection", "First and more");

    expect(showToast).toHaveBeenLastCalledWith("No connection", "error");
    expect(hasUnsavedChanges).toBe(true);
    expect((await save()).items[0].label).toBe("First and more");
  });
});

describe("changing the items", () => {
  it("deletes an item right after typing, keeping the text", async () => {
    await open(menuOf(item("a", ""), item("b", "Blog")));
    await typeAllAtOnce(labelInput(), ALPHABET);
    deleteItem("b");

    expect(labels()).toEqual([ALPHABET]);
    expect(showToast).toHaveBeenLastCalledWith("menuStructure.toasts.itemDeleted", "success");
    expect((await save()).items).toEqual([item("a", ALPHABET)]);
  });

  it("deletes a nested item, and typing goes on in the right one", async () => {
    await open(menuOf(item("a", "Home", "", [item("b", "One"), item("c", "Two")])));
    expandItem("a");
    setText(labelInput(2), "Two!");
    deleteItem("b");
    setText(labelInput(1), "Two!!");

    expect((await save()).items).toEqual([item("a", "Home", "", [item("c", "Two!!")])]);
  });

  it("adds an item and a child item, with their text", async () => {
    await open(menuOf(item("a", "Home")));
    fireEvent.click(screen.getByRole("button", { name: "Add Item" }));
    setText(labelInput(1), "Blog");
    fireEvent.click(rowButtons("a").at(-2));
    setText(labelInput(1), "Child");

    expect((await save()).items).toMatchObject([
      { id: "a", label: "Home", items: [{ label: "Child" }] },
      { label: "Blog", items: [] },
    ]);
  });

  it("reorders items, and typing goes on in the moved one", async () => {
    await open(menuOf(item("a", "Home"), item("b", "Blog")));
    setText(labelInput(1), "News");
    // By keyboard: pick up the second item and drop it. Every row is at 0 in
    // jsdom, so it lands first.
    const handle = document.querySelector('[data-menu-sortable-id="b"] [aria-roledescription="sortable"]');
    handle.focus();
    await act(async () => {
      fireEvent.keyDown(handle, { code: "Space" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      fireEvent.keyDown(document, { code: "Space" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(labels()).toEqual(["News", "Home"]));
    setText(labelInput(0), "Latest news");

    expect((await save()).items).toEqual([item("b", "Latest news"), item("a", "Home")]);
  });
});

describe("loading a menu", () => {
  it("gives items without an id one, without counting that as a change", async () => {
    await open({ id: "main", name: "Main", items: [{ label: "Home", link: "" }] });
    expect(hasUnsavedChanges).toBe(false);
    expect(saveButton()).toBeDisabled();
    setText(labelInput(), "Start");
    expect(hasUnsavedChanges).toBe(true);
    setText(labelInput(), "Home");
    expect(hasUnsavedChanges).toBe(false);
  });

  it("opens another menu with its own items and no unsaved changes", async () => {
    const { rerender } = await open(menuOf(item("a", "Home")));
    setText(labelInput(), "Start");
    getMenu.mockResolvedValue({ id: "footer", name: "Footer", items: [item("a", "Terms")] });
    params = { id: "footer" };
    rerender(<MenuStructure />);
    await screen.findByDisplayValue("Terms");

    expect(labels()).toEqual(["Terms"]);
    expect(hasUnsavedChanges).toBe(false);
    setText(labelInput(), "Privacy");
    expect(await save()).toMatchObject({ id: "footer", items: [{ id: "a", label: "Privacy" }] });
  });

  it("leaves another menu alone when the previous menu's save answers late", async () => {
    const { rerender } = await open(menuOf(item("a", "Home")));
    setText(labelInput(), "Start");
    const { reply } = await startSave();
    getMenu.mockResolvedValue({ id: "footer", name: "Footer", items: [item("f", "Terms")] });
    params = { id: "footer" };
    rerender(<MenuStructure />);
    await screen.findByDisplayValue("Terms");
    await reply("Terms");
    expect(hasUnsavedChanges).toBe(false);
  });

  it("ignores a menu that arrives after a newer one, so it can't undo typing", async () => {
    const pending = {};
    getMenu.mockImplementation((id) => new Promise((resolve) => (pending[id] = resolve)));
    const { rerender } = render(<MenuStructure />, { wrapper: MemoryRouter });
    params = { id: "footer" };
    rerender(<MenuStructure />);
    await act(async () => pending.footer({ id: "footer", name: "Footer", items: [item("f", "Terms")] }));
    setText(labelInput(), "Privacy");
    await act(async () => pending.main(menuOf(item("a", "Home"))));

    expect(labels()).toEqual(["Privacy"]);
    expect(hasUnsavedChanges).toBe(true);
  });
});
