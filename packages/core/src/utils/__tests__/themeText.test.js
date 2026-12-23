import { describe, expect, it } from "vitest";
import { dropNonText, themeTextProblems } from "../themeText.js";

const BOTH = { en: "Label", el: "Ετικέτα" };
const problems = (kind, data) => themeTextProblems(kind, data).map((problem) => `${problem.field}: ${problem.message}`);

// One bad value in each place the app shows a theme's words: [kind, field, file contents, contents once cleaned].
const setting = (extra) => ({ settings: [{ id: "a", type: "text", ...extra }] });
const CASES = [
  ["theme", "name", { name: BOTH, version: "1.0.0" }, { version: "1.0.0" }],
  ["theme", "author", { author: BOTH }, {}],
  ["theme", "description", { description: BOTH }, {}],
  [
    "theme",
    "settings.global.colors[0].label",
    { settings: { global: { colors: [{ id: "bg", label: BOTH }] } } },
    { settings: { global: { colors: [{ id: "bg" }] } } },
  ],
  ["widget", "displayName", { type: "hero", displayName: BOTH }, { type: "hero" }],
  ["widget", "aliases[1]", { aliases: ["banner", BOTH] }, { aliases: ["banner"] }],
  ["widget", "aliases[0]", { aliases: [null, "banner"] }, { aliases: ["banner"] }],
  ["widget", "aliases", { aliases: "banner" }, {}],
  ["widget", "blocks[0].displayName", { blocks: [{ type: "row", displayName: BOTH }] }, { blocks: [{ type: "row" }] }],
  ["widget", "blocks[0].settings[0].label", { blocks: [setting({ label: BOTH })] }, { blocks: [setting({})] }],
  ["widget", "settings[0].label", setting({ label: BOTH }), setting({})],
  ["widget", "settings[0].description", setting({ description: BOTH }), setting({})],
  ["widget", "settings[0].unit", setting({ unit: 5 }), setting({})],
  [
    "widget",
    "settings[0].options[1].label",
    setting({ options: ["s", { value: "m", label: BOTH }] }),
    setting({ options: ["s", { value: "m" }] }),
  ],
  [
    "widget",
    "settings[0].columns[0].label",
    setting({ columns: [{ id: "day", label: BOTH }] }),
    setting({ columns: [{ id: "day" }] }),
  ],
  ["collection", "displayName", { displayName: BOTH }, {}],
  ["collection", "displayNamePlural", { displayNamePlural: true }, {}],
  ["collection", "settings[0].label", setting({ label: BOTH }), setting({})],
  ["presets", "presets[0].name", { presets: [{ id: "x", name: BOTH }] }, { presets: [{ id: "x" }] }],
  ["presets", "presets[0].description", { presets: [{ id: "x", description: BOTH }] }, { presets: [{ id: "x" }] }],
];

describe("a theme's names and labels", () => {
  it.each(CASES)("%s: %s is reported, and dropped when read", (kind, field, data, cleaned) => {
    const before = structuredClone(data);
    expect(problems(kind, data)).toEqual([`${field}: must be ${field === "aliases" ? "a list" : "text"}`]);
    expect(dropNonText(kind, data)).toEqual(cleaned);
    expect(data).toEqual(before);
  });

  it("are left as they are when each is text or missing", () => {
    const widget = {
      type: "hero",
      displayName: "tTheme:hero.name",
      aliases: ["banner"],
      settings: [{ id: "a", type: "text", label: "A", description: null, default: { any: "value" } }],
      blocks: [{ type: "row", settings: [] }],
    };
    expect(themeTextProblems("widget", widget)).toEqual([]);
    expect(dropNonText("widget", widget)).toBe(widget);
  });

  it("survive a file whose lists and objects have the wrong shape", () => {
    for (const data of [null, [], "text", { settings: {}, blocks: "x", presets: 3 }, { settings: [null, 4], blocks: [null], presets: [null] }]) {
      for (const kind of ["theme", "widget", "collection", "presets"]) {
        expect(themeTextProblems(kind, data)).toEqual([]);
        expect(dropNonText(kind, data)).toEqual(data);
      }
    }
  });
});
