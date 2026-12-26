/**
 * What a theme setting may put into the page's `:root` rule as a CSS custom
 * property. A setting holds one value (a colour, a font, a size), and its value
 * is written into a declaration, so nothing in it may end that declaration or
 * leave the rule or the <style> tag, and nothing in it may run on into the
 * declarations written after it.
 */

// `;` ends a declaration, `{` `}` open and close a rule, `<` `>` can close the
// <style> tag, and a control character (a newline included) has no place in a value.
// eslint-disable-next-line no-control-regex
const CSS_VALUE_BREAKERS = /[;{}<>\u0000-\u001f\u007f]/g;

// A character before `url` that makes it part of another token, so the `(` after
// it is an ordinary bracket: a name character continues a longer name (`xurl(`,
// `-url(`, `1url(`), and `#` or `@` starts a name of its own (`#url`, `@url`).
const BEFORE_OTHER_TOKEN = /[A-Za-z0-9_\-#@]/;

/**
 * How the `(` at `index` is read: "url" when it is the `url(` function's,
 * "unclear" when `url` follows a non-ASCII character, "bracket" otherwise.
 * Browsers disagree on which non-ASCII characters continue a name (Chrome takes
 * them all; the current CSS Syntax draft only some, not the no-break space), so
 * the same `url(` is the function to one and a bracket to another.
 */
function readParen(value, index) {
  if (value.slice(index - 3, index).toLowerCase() !== "url") return "bracket";
  const before = value[index - 4] ?? "";
  if (before > "\u007f") return "unclear";
  return BEFORE_OTHER_TOKEN.test(before) ? "bracket" : "url";
}

/**
 * Where an unquoted `url(` that opens at `index` ends: the index of its `)`, or
 * -1 when it never closes or is a broken address. CSS reads everything up to
 * that `)` as the address, quotes and `/*` included. An address holding a
 * quote, a `(` or a space between two parts is broken, and CSS then reads on to
 * the next `)` wherever it is; one holding a backslash may escape its own `)`.
 * The only whitespace is the space: tabs and line breaks are stripped or refused
 * first, and a no-break space (which JavaScript's `\s` would take) is an
 * ordinary character to CSS. The spaces around the address are skipped by index:
 * a pattern for the trailing ones is tried again from every space of a long run.
 */
function unquotedUrlEnd(value, index) {
  const close = value.indexOf(")", index + 1);
  if (close === -1) return -1;
  let start = index + 1;
  let end = close;
  while (start < end && value[start] === " ") start += 1;
  while (end > start && value[end - 1] === " ") end -= 1;
  return /["'(\\ ]/.test(value.slice(start, end)) ? -1 : close;
}

/**
 * True when a value closes everything it opens. CSS reads a declaration's value
 * on past its `;` while a comment (`/*`), a quoted string, a bracket (`(` `[`)
 * or an unquoted `url(` is still open, or when the `;` is escaped by a
 * backslash, so a value that ends with one of those open takes the declarations
 * after it into itself.
 * Refused too: a closing bracket with nothing to close, never part of a sensible
 * value; and a backslash outside a quoted string. A backslash there escapes the
 * next character, which also lets a name be spelled in other ways (`u\72l(` is
 * `url(`); a colour, size or font has no use for one.
 */
function closesWhatItOpens(value) {
  const brackets = [];
  let quote = null;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quote) {
      if (char === "\\") {
        // An escape takes the next character as it is; one at the end escapes the `;`.
        if (i === value.length - 1) return false;
        i++;
      } else if (char === quote) {
        quote = null;
      }
    } else if (char === "\\") {
      return false;
    } else if (char === "(") {
      const paren = readParen(value, i);
      if (paren === "unclear") return false;
      // A quote after `url(` makes it an ordinary function holding a string.
      if (paren === "url" && !/^ *["']/.test(value.slice(i + 1))) {
        i = unquotedUrlEnd(value, i);
        if (i === -1) return false;
      } else {
        brackets.push(")");
      }
    } else if (char === "/" && value[i + 1] === "*") {
      const end = value.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 1;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[") {
      brackets.push("]");
    } else if (char === ")" || char === "]") {
      if (brackets.pop() !== char) return false;
    }
  }
  return quote === null && brackets.length === 0;
}

/**
 * True when a string value could end its declaration, or run on into the next:
 * it holds a breaking character, or leaves a comment, a string or a bracket open.
 */
export function hasCssValueBreaker(value) {
  if (typeof value !== "string") return false;
  CSS_VALUE_BREAKERS.lastIndex = 0;
  return CSS_VALUE_BREAKERS.test(value) || !closesWhatItOpens(value);
}

/**
 * A value as it is written into a declaration: the breaking characters removed.
 * Stripped, not dropped, so a value saved before the stricter checks keeps its
 * look and loses only what could never have been part of it. A value that still
 * leaves something open is not written at all (undefined): removing a quote or
 * a bracket could change what it means, and written as it is it would take the
 * declarations after it.
 * @param {*} value
 * @returns {string|undefined}
 */
export function cssVariableValue(value) {
  const written = String(value).replace(CSS_VALUE_BREAKERS, "");
  return closesWhatItOpens(written) ? written : undefined;
}

const CSS_VARIABLE_NAME_PART = /^[A-Za-z0-9_-]+$/;

/** True when a settings group and a setting id can form the name `--<group>-<id>`. */
export function isCssVariableName(group, id) {
  return typeof group === "string" && typeof id === "string" && CSS_VARIABLE_NAME_PART.test(group) && CSS_VARIABLE_NAME_PART.test(id);
}
