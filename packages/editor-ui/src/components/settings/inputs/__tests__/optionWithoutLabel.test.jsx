// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import RadioInput from "../RadioInput.jsx";
import SelectInput from "../SelectInput.jsx";

describe("an option without a label", () => {
  const props = { id: "size", value: "s", onChange: () => {}, options: [{ value: "s", label: "Small" }, { value: "wide" }] };

  it("shows its value in a dropdown", () => {
    render(<SelectInput {...props} />);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Small", "wide"]);
  });

  it("shows its value beside a radio button", () => {
    render(<RadioInput {...props} />);
    expect(screen.getByLabelText("wide")).toBeTruthy();
  });
});
