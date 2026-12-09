// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import Combobox from "../Combobox.jsx";

// The link-picker options carry a `group` field (useLinkTargets seeds a "Pages"
// group + one per collection). The shared <Combobox> must render an uppercase
// section header whenever the group changes between consecutive options, and
// those headers must not be selectable. Ungrouped options (other consumers)
// render flat with no header.

const GROUPED = [
  { value: "p1", label: "About", group: "Pages" },
  { value: "i1", label: "Project Alpha", group: "Projects" },
  { value: "i2", label: "Project Beta", group: "Projects" },
];

// ui/Combobox owns its open state (no isOpen prop) — focus the input to open it.
function renderOpen(options, onChange = vi.fn()) {
  render(<Combobox options={options} value="" onChange={onChange} placeholder="Select…" />);
  fireEvent.focus(screen.getByPlaceholderText("Select…"));
  return { onChange };
}

afterEach(cleanup);

describe("Combobox — grouped options", () => {
  it("renders a header when the group changes", () => {
    renderOpen(GROUPED);
    expect(screen.getByText("Pages")).toBeTruthy();
    expect(screen.getByText("Projects")).toBeTruthy();
  });

  it("does not repeat the header for consecutive same-group options", () => {
    renderOpen(GROUPED);
    expect(screen.getAllByText("Projects")).toHaveLength(1);
  });

  it("renders one header per group above its first option (3 options + 2 headers)", () => {
    renderOpen(GROUPED);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });

  it("selects an option on click", () => {
    const { onChange } = renderOpen(GROUPED);
    fireEvent.click(screen.getByText("Project Alpha"));
    expect(onChange).toHaveBeenCalledWith("i1");
  });

  it("does not treat a group header as a selectable option", () => {
    const { onChange } = renderOpen(GROUPED);
    fireEvent.click(screen.getByText("Pages"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders ungrouped options flat with no header", () => {
    renderOpen([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    // Two options, no headers -> exactly two list items.
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Alpha")).toBeTruthy();
  });
});

describe("Combobox — a notice about the list", () => {
  const notice = (onRetry) => (
    <div role="alert">
      list incomplete <button onClick={onRetry}>retry</button>
    </div>
  );

  it("takes the place of the no-matches text when the list is empty", () => {
    render(<Combobox options={[]} value="" onChange={vi.fn()} placeholder="Select…" notice={notice(vi.fn())} />);
    fireEvent.focus(screen.getByPlaceholderText("Select…"));
    expect(screen.getByRole("alert")).toHaveTextContent("list incomplete");
    expect(screen.queryByText(/No matching pages found/)).toBeNull();
  });

  it("sits above the options it did get, and its button works with the list open", () => {
    const onRetry = vi.fn();
    render(<Combobox options={GROUPED} value="" onChange={vi.fn()} placeholder="Select…" notice={notice(onRetry)} />);
    fireEvent.focus(screen.getByPlaceholderText("Select…"));
    const alert = screen.getByRole("alert");
    expect(alert.compareDocumentPosition(screen.getByText("About")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByText("About")).toBeTruthy();
  });
});

// The link field turns an address that names a page into that page, so the value that
// comes back can differ from the text just typed.
describe("Combobox — text being typed", () => {
  function Field() {
    const [value, setValue] = useState("");
    return (
      <Combobox
        options={GROUPED}
        value={value === "about.html" ? "p1" : value}
        onChange={setValue}
        placeholder="Select…"
      />
    );
  }
  const type = (text) => fireEvent.change(screen.getByPlaceholderText("Select…"), { target: { value: text } });

  it("stays as typed while it names a page on the way to a longer address", () => {
    render(<Field />);
    const input = screen.getByPlaceholderText("Select…");
    fireEvent.focus(input);
    type("about.html");
    expect(input).toHaveValue("about.html");
    type("about.html#team");
    expect(input).toHaveValue("about.html#team");
    fireEvent.blur(input);
    expect(input).toHaveValue("about.html#team");
  });

  it("becomes the page's name once the field is left", () => {
    render(<Field />);
    const input = screen.getByPlaceholderText("Select…");
    fireEvent.focus(input);
    type("about.html");
    fireEvent.blur(input);
    expect(input).toHaveValue("About");
  });

  it("gives way to an option that is picked", () => {
    render(<Field />);
    const input = screen.getByPlaceholderText("Select…");
    fireEvent.focus(input);
    type("Project");
    fireEvent.click(screen.getByText("Project Beta"));
    expect(input).toHaveValue("Project Beta");
  });
});
