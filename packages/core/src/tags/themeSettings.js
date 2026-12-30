import fontDefinitions from "../config/fonts.json" with { type: "json" };
import { cssVariableValue, isCssVariableName } from "../utils/cssVariables.js";

const ALL_FONTS_LIST = [...fontDefinitions.system, ...fontDefinitions.google];

export const ThemeSettingsTag = {
  parse(tagToken) {
    this.tagName = tagToken.name;
  },

  render(context) {
    // Check context.globals for raw settings
    const rawSettings = context.globals?.themeSettingsRaw;

    if (!rawSettings || !rawSettings.settings || !rawSettings.settings.global) {
      return ""; // Return empty string if no settings found
    }

    const cssVariables = {};
    const globalSettings = rawSettings.settings.global;

    // Process each category (e.g., colors, typography)
    Object.entries(globalSettings).forEach(([category, items]) => {
      if (Array.isArray(items)) {
        items.forEach((item) => {
          // The name `--<group>-<id>` is written as it is, so both parts must be
          // plain names. A setting that isn't is left out, not repaired.
          if (!isCssVariableName(category, item?.id)) return;
          // Handle font_picker type specifically
          if (item.type === "font_picker") {
            const value = item.value !== undefined ? item.value : item.default;
            // Ensure value is the expected object { stack, weight }
            if (value && typeof value === "object" && value.stack && value.weight !== undefined) {
              const cssVarBase = `--${category}-${item.id}`;
              cssVariables[`${cssVarBase}-family`] = value.stack;
              cssVariables[`${cssVarBase}-weight`] = value.weight;

              // Smart bold weight calculation for body_font
              if (item.id === "body_font" && value.weight === 400) {
                const fontInfo = ALL_FONTS_LIST.find((f) => f.stack === value.stack);
                if (fontInfo && fontInfo.isGoogleFont) {
                  const availableWeights = fontInfo.availableWeights || [];

                  // Find best bold weight: 700 > 600 > 500
                  let boldWeight = 700; // Default fallback
                  if (availableWeights.includes(700)) boldWeight = 700;
                  else if (availableWeights.includes(600)) boldWeight = 600;
                  else if (availableWeights.includes(500)) boldWeight = 500;

                  cssVariables[`--${category}-${item.id}_bold-weight`] = boldWeight;
                }
              } else if (item.id === "body_font") {
                // For non-400 weights, use the selected weight as bold
                cssVariables[`--${category}-${item.id}_bold-weight`] = value.weight;
              }
            }
          }
          // Handle other types marked for CSS variable output
          // (A `code` setting holds markup or CSS of its own; it is never a single value.)
          else if (item.id && item.outputAsCssVar === true && item.type !== "code") {
            // Use value if present, otherwise use default
            let value = item.value !== undefined ? item.value : item.default;
            if (value !== undefined) {
              // For range inputs with units, append the unit to the value
              if (item.type === "range" && typeof item.unit === "string" && typeof value === "number") {
                value = `${value}${item.unit}`;
              }
              // Construct the CSS variable name
              cssVariables[`--${category}-${item.id}`] = value;
            }
          }
        });
      }
    });

    if (Object.keys(cssVariables).length === 0) {
      return "";
    }

    // Every value is stripped here whatever checked it on the way in: a value
    // saved before those checks, or copied across by a theme update, is still
    // written by this tag on every render. One that would still leave a comment,
    // string or bracket open is left out, so the variables after it are kept.
    // The tag is written even when every value is left out: the live preview
    // sets the variables on its `:root` rule, and needs the tag to find.
    const declarations = Object.entries(cssVariables)
      .map(([key, value]) => [key, cssVariableValue(value)])
      .filter(([, value]) => value !== undefined);

    const cssString = declarations.map(([key, value]) => `${key}: ${value};`).join("\n  ");

    const output = `<style id="theme-settings-styles">\n:root {\n  ${cssString}\n}\n</style>`;

    return output;
  },
};
