// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import useMediaSelection from "../useMediaSelection.js";

vi.mock("../../queries/mediaManager", () => ({ deleteProjectMedia: vi.fn(), deleteMultipleMedia: vi.fn() }));

const PHOTO = { id: "photo" };
const MENU = { id: "menu" };

const renderSelection = (filteredFiles) =>
  renderHook((props) => useMediaSelection({ activeProject: { id: "p" }, showToast: vi.fn(), setFiles: vi.fn(), ...props }), {
    initialProps: { filteredFiles },
  });

describe("useMediaSelection — select all", () => {
  it("selects every file, then none", () => {
    const { result } = renderSelection([PHOTO, MENU]);
    act(() => result.current.handleSelectAll());
    expect(result.current.selectedFiles).toEqual(["photo", "menu"]);
    act(() => result.current.handleSelectAll());
    expect(result.current.selectedFiles).toEqual([]);
  });

  it("selects the files a filter shows, though as many hidden ones are selected", () => {
    const { result, rerender } = renderSelection([PHOTO, MENU]);
    act(() => result.current.handleFileSelect("photo"));
    rerender({ filteredFiles: [MENU] });
    act(() => result.current.handleSelectAll());
    expect(result.current.selectedFiles).toEqual(["menu"]);
  });
});
