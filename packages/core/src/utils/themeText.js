/**
 * The names and labels in a theme's files that the app shows as text: which of
 * them aren't text, and the file without those. An upload and `validate:theme`
 * report them; reads leave them out, so a theme that is already installed, or
 * came with a backup, shows ids and types in their place. A missing one (absent
 * or null) is no problem.
 *
 * `kind` is the file: "theme" (theme.json), "widget" and "collection" (their
 * schema.json), "presets" (presets/presets.json).
 */

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const listOf = (value) => (Array.isArray(value) ? value : []);

/** The keys of `holder` that hold something other than text, as `{ holder, key, field, message }`. */
function nonText(holder, keys, path) {
  if (!isObject(holder)) return [];
  return keys
    .filter((key) => holder[key] !== undefined && holder[key] !== null && typeof holder[key] !== "string")
    .map((key) => ({ holder, key, field: `${path}${key}`, message: "must be text" }));
}

function inSettings(settings, path) {
  return listOf(settings).flatMap((setting, index) => {
    const at = `${path}[${index}].`;
    return [
      ...nonText(setting, ["label", "description", "unit"], at),
      ...["options", "columns"].flatMap((list) =>
        listOf(setting?.[list]).flatMap((entry, i) => nonText(entry, ["label"], `${at}${list}[${i}].`)),
      ),
    ];
  });
}

function inAliases(schema) {
  const { aliases } = schema;
  if (aliases === undefined || aliases === null) return [];
  if (!Array.isArray(aliases)) return [{ holder: schema, key: "aliases", field: "aliases", message: "must be a list" }];
  return aliases.flatMap((alias, i) =>
    typeof alias === "string" ? [] : [{ holder: aliases, key: i, field: `aliases[${i}]`, message: "must be text" }],
  );
}

const FIND = {
  theme: (theme) => [
    ...nonText(theme, ["name", "author", "description"], ""),
    ...Object.entries(isObject(theme.settings?.global) ? theme.settings.global : {}).flatMap(([group, settings]) =>
      inSettings(settings, `settings.global.${group}`),
    ),
  ],
  widget: (schema) => [
    ...nonText(schema, ["displayName"], ""),
    ...inAliases(schema),
    ...inSettings(schema.settings, "settings"),
    ...listOf(schema.blocks).flatMap((block, i) => [
      ...nonText(block, ["displayName"], `blocks[${i}].`),
      ...inSettings(block?.settings, `blocks[${i}].settings`),
    ]),
  ],
  collection: (schema) => [
    ...nonText(schema, ["displayName", "displayNamePlural"], ""),
    ...inSettings(schema.settings, "settings"),
  ],
  presets: (registry) =>
    listOf(registry.presets).flatMap((preset, i) => nonText(preset, ["name", "description"], `presets[${i}].`)),
};

const find = (kind, data) => (isObject(data) ? FIND[kind](data) : []);

/**
 * @param {"theme"|"widget"|"collection"|"presets"} kind
 * @param {*} data - the parsed file
 * @returns {{ field: string, message: string }[]}
 */
export function themeTextProblems(kind, data) {
  return find(kind, data).map(({ field, message }) => ({ field, message }));
}

/**
 * The file's contents without the names and labels that aren't text. `data`
 * itself is never changed, and is what comes back when there is nothing to drop.
 * @template T
 * @param {"theme"|"widget"|"collection"|"presets"} kind
 * @param {T} data - the parsed file
 * @returns {T}
 */
export function dropNonText(kind, data) {
  if (find(kind, data).length === 0) return data;
  const copy = structuredClone(data);
  for (const { holder, key } of find(kind, copy)) delete holder[key];
  // Deleting from a list leaves a hole in it.
  if (Array.isArray(copy.aliases)) copy.aliases = copy.aliases.filter((alias) => typeof alias === "string");
  return copy;
}
