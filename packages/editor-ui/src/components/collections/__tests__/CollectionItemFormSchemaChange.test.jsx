// @vitest-environment jsdom
/**
 * A theme update can change a collection's fields while its form is open. The
 * form follows the new schema and keeps what was typed. It sends only fields the
 * schema has: the server keeps the stored value of a removed field only when the
 * save doesn't name it.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock("../../../hooks/useThemeLocale", () => ({ useThemeLocale: () => ({ tTheme: (value) => value }) }));
vi.mock("../../settings/SettingsRenderer", () => ({
  default: ({ setting, value, onChange }) => (
    <input aria-label={setting.id} value={value ?? ""} onChange={(e) => onChange(setting.id, e.target.value)} />
  ),
}));

import CollectionItemForm from "../CollectionItemForm.jsx";
import useProjectStore from "../../../stores/projectStore";

const schema = (...settings) => ({ type: "news", slugPrefix: "news", displayName: "Story", settings });
const TITLE = { type: "text", id: "title", label: "Title", usedAsTitle: true };
const OLD = { type: "text", id: "subtitle", label: "Subtitle" };
const NEW = { type: "text", id: "author", label: "Author" };
const ITEM = { id: "launch", slug: "launch", uuid: "u-1", settings: { title: "Launch", subtitle: "Stored" } };

beforeEach(() => useProjectStore.setState({ activeProject: { id: "p1", defaultLanguage: "en", languages: [] } }));
afterEach(cleanup);

it("shows the new field, keeps the typed one and doesn't send the removed one", async () => {
  const onSubmit = vi.fn(async () => false);
  const form = (s) => <CollectionItemForm schema={s} initialData={ITEM} onSubmit={onSubmit} isDirty />;
  const { container, rerender } = render(form(schema(TITLE, OLD)), { wrapper: MemoryRouter });
  fireEvent.change(screen.getByLabelText("title"), { target: { value: "Typed" } });

  rerender(form(schema(TITLE, NEW)));
  expect(screen.getByLabelText("title").value).toBe("Typed");
  expect(screen.queryByLabelText("subtitle")).toBeNull();
  fireEvent.change(screen.getByLabelText("author"), { target: { value: "Ada" } });
  fireEvent.submit(container.querySelector("form"));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(onSubmit.mock.calls[0][0].settings).toEqual({ title: "Typed", author: "Ada" });
});
