// @vitest-environment jsdom
/**
 * Every control in the media library has a name a screen reader can say, and
 * the ones that hold a state report it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal()),
  useTranslation: () => ({ t: (key, values) => (values?.name ? `${key} ${values.name}` : key) }),
}));

const { default: MediaList } = await import("../MediaList.jsx");
const { default: MediaGrid } = await import("../MediaGrid.jsx");
const { default: MediaToolbar } = await import("../MediaToolbar.jsx");
const { default: MediaDrawer } = await import("../MediaDrawer.jsx");

const FILES = [
  { id: "a", type: "image/png", filename: "sunset.png", path: "/uploads/images/sunset.png", size: 1, uploaded: "2026-01-01" },
  { id: "b", type: "application/pdf", filename: "menu.pdf", path: "/uploads/files/menu.pdf", size: 1, uploaded: "2026-01-01" },
];
const ACTIVE_PROJECT = { id: "proj-1" };

const listProps = (overrides) => ({
  files: FILES,
  selectedFiles: [],
  onFileSelect: vi.fn(),
  onSelectAll: vi.fn(),
  onFileDelete: vi.fn(),
  onFileView: vi.fn(),
  onFileEdit: vi.fn(),
  onCopyUrl: vi.fn(),
  activeProject: ACTIVE_PROJECT,
  usageTitleMap: {},
  ...overrides,
});

const unnamedControls = () =>
  ["button", "checkbox", "combobox", "textbox", "link"].flatMap((role) => {
    const named = new Set(screen.queryAllByRole(role, { name: /\S/ }));
    return screen.queryAllByRole(role).filter((element) => !named.has(element));
  });

const checkedState = (name) => screen.getByRole("checkbox", { name }).getAttribute("aria-checked");
const SELECT_ALL = "components.mediaList.selectAll";
const selectFile = (name) => `components.mediaList.selectFile ${name}`;

afterEach(() => {
  vi.clearAllMocks();
});

describe("media library controls", () => {
  it("all have names in the list, the grid and the toolbar", () => {
    const { unmount } = render(<MediaList {...listProps()} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(unnamedControls()).toEqual([]);
    unmount();

    render(<MediaGrid {...listProps()} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(unnamedControls()).toEqual([]);

    render(
      <MediaToolbar
        viewMode="list"
        onViewModeChange={vi.fn()}
        searchTerm=""
        onSearchChange={vi.fn()}
        selectedFiles={["a"]}
        onBulkDelete={vi.fn()}
        onRefreshUsage={vi.fn()}
        filterType="all"
        onFilterTypeChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("combobox", { name: "components.mediaToolbar.typeFilter" })).toBeTruthy();
    expect(unnamedControls()).toEqual([]);
  });

  it("report which files are selected", () => {
    const { rerender } = render(<MediaList {...listProps()} />);
    expect(checkedState(SELECT_ALL)).toBe("false");
    expect(checkedState(selectFile("sunset.png"))).toBe("false");

    rerender(<MediaList {...listProps({ selectedFiles: ["a"] })} />);
    expect(checkedState(SELECT_ALL)).toBe("mixed");
    expect(checkedState(selectFile("sunset.png"))).toBe("true");
    expect(checkedState(selectFile("menu.pdf"))).toBe("false");

    rerender(<MediaList {...listProps({ selectedFiles: ["a", "b"] })} />);
    expect(checkedState(SELECT_ALL)).toBe("true");
  });

  it("count only the files a filter leaves on screen for Select all", () => {
    render(<MediaList {...listProps({ files: [FILES[1]], selectedFiles: ["a"] })} />);
    expect(checkedState(SELECT_ALL)).toBe("false");
  });

  it("report which files are selected in the grid", () => {
    render(<MediaGrid {...listProps({ selectedFiles: ["b"] })} />);
    expect(checkedState(selectFile("sunset.png"))).toBe("false");
    expect(checkedState(selectFile("menu.pdf"))).toBe("true");
  });

  it("open a file from its thumbnail with Enter and with Space", async () => {
    const user = userEvent.setup();
    const props = listProps();
    render(<MediaList {...props} />);
    screen.getByRole("button", { name: "components.mediaList.viewFile menu.pdf" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(props.onFileView).toHaveBeenCalledTimes(2);
  });
});

describe("the alt text field", () => {
  it("is marked invalid and points at its message while the error shows", async () => {
    render(
      <MediaDrawer
        visible
        onClose={vi.fn()}
        selectedFile={{ ...FILES[0], metadata: { alt: "Sunset" } }}
        onSave={vi.fn()}
        loading={false}
        activeProject={ACTIVE_PROJECT}
      />,
    );
    const dialog = within(screen.getByRole("dialog"));
    const alt = document.getElementById("alt");
    expect(alt).not.toBeInvalid();
    expect(alt).not.toHaveAttribute("aria-describedby");

    fireEvent.change(alt, { target: { value: "" } });
    fireEvent.click(dialog.getByRole("button", { name: "forms.media.save" }));
    await dialog.findByText("forms.media.altRequired");
    expect(alt).toBeInvalid();
    expect(alt).toHaveAccessibleDescription("forms.media.altRequired");

    fireEvent.change(alt, { target: { value: "Sunset over the bay" } });
    await vi.waitFor(() => expect(alt).not.toBeInvalid());
    expect(alt).not.toHaveAttribute("aria-describedby");
  });
});
