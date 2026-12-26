// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import BlockCounter from "../BlockCounter";

const textFor = (props) => render(<BlockCounter {...props} />).container.textContent;

describe("BlockCounter", () => {
  it("counts against the schema's own limit", () => {
    expect(textFor({ count: 3, widgetSchema: { maxBlocks: 5 }, atMaxBlocks: false })).toBe("3/5");
  });

  it("shows nothing without one, until the limit for every widget is reached", () => {
    expect(textFor({ count: 3, widgetSchema: {}, atMaxBlocks: false })).toBe("");
    expect(textFor({ count: 500, widgetSchema: {}, atMaxBlocks: true })).toBe("500/500");
  });

  it("never shows a limit that can't be reached", () => {
    expect(textFor({ count: 500, widgetSchema: { maxBlocks: 9999 }, atMaxBlocks: true })).toBe("500/500");
  });
});
