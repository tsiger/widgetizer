/**
 * A second opinion on what a CSS variable may hold (@widgetizer/core/cssVariables).
 *
 * The check there is written by hand. Here generated values go through it and
 * through @csstools/css-tokenizer, which reads CSS as the CSS Syntax
 * specification says. A value the check keeps must be one the tokenizer reads
 * as self-contained: every comment, string, url and bracket closed, nothing
 * broken, no `;` `{` `}`. The check may refuse more, but only where it does on
 * purpose:
 * - a backslash outside a quoted string;
 * - `url(` straight after a non-ASCII character. Browsers disagree there:
 *   Chrome reads every non-ASCII character as part of a name, the
 *   specification only some (not the no-break space), so the tokenizer keeps
 *   values that run on in Chrome.
 * A disagreement of any other kind is a gap in the check, or a new rule to
 * understand before it is accepted.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tokenize, TokenType } from "@csstools/css-tokenizer";
import { cssVariableValue } from "@widgetizer/core/cssVariables";

// What cssVariableValue strips before it judges a value.
// eslint-disable-next-line no-control-regex
const STRIPPED = /[;{}<>\u0000-\u001f\u007f]/g;
const CLOSING = {
  [TokenType.OpenParen]: TokenType.CloseParen,
  [TokenType.Function]: TokenType.CloseParen,
  [TokenType.OpenSquare]: TokenType.CloseSquare,
};
const NEVER_IN_A_VALUE = new Set([TokenType.BadString, TokenType.BadURL, TokenType.Semicolon, TokenType.OpenCurly, TokenType.CloseCurly]);

/** True when the tokenizer reads `value` as one self-contained declaration value. */
function tokenizerKeeps(value) {
  let parseError = false;
  // A broken url (`url(a b)`) is a bad-url token without a parse error, so the
  // tokens are checked as well as the errors.
  const tokens = tokenize({ css: value }, { onParseError: () => (parseError = true) });
  if (parseError) return false;
  const open = [];
  for (const [type] of tokens) {
    if (NEVER_IN_A_VALUE.has(type)) return false;
    if (CLOSING[type]) open.push(CLOSING[type]);
    else if ((type === TokenType.CloseParen || type === TokenType.CloseSquare) && open.pop() !== type) return false;
  }
  return open.length === 0;
}

/**
 * True when the check refuses `value` on purpose (see the top of this file): a
 * backslash, or `url(` straight after a non-ASCII character, outside any string
 * or comment. Inside one, both are kept, so a refusal there is unexplained.
 */
function refusedOnPurpose(value) {
  return tokenize({ css: value }).some(([type, raw, start, end]) => {
    if (type === TokenType.String || type === TokenType.Comment) return false;
    if (raw.includes("\\")) return true;
    // Where this token's `(` is, if it has one.
    const paren = type === TokenType.Function ? end : type === TokenType.OpenParen ? start : type === TokenType.URL ? start + 3 : -1;
    return paren >= 4 && /[\u0080-\uffff]url$/i.test(value.slice(paren - 4, paren));
  });
}

// Pieces that matter to how CSS reads a value, and some that only fill space.
const PIECES = [
  "a", "e", "1", "72", " ", "(", ")", "[", "]", '"', "'", "/", "*", "/*", "*/", ",", "!", "%", ".", "+", "-", "--",
  "#", "@", "\\", "\\29", "\\31 ", "url(", "URL(", "uRl(", "var(", "calc(", "u+", "1px", "-2.5e3em", "!important",
  ";", "{", "}", "<", ">", "\t", "\n", "\r", "\f", "\u0000", "\u007f", '"a\\"b"',
  "\u00a0", "\u3000", "\u2028", "\ufeff", "\ufffd", "\u00e9", "\u00d7", "\ud83d\ude00", "\ud800",
];

/** The same values on every run: mulberry32 from a fixed seed. */
function generatedValues(count) {
  let seed = 228;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const values = new Set();
  for (let n = 0; n < count; n++) {
    let value = "";
    const length = 1 + Math.floor(random() * 12);
    for (let i = 0; i < length; i++) value += PIECES[Math.floor(random() * PIECES.length)];
    values.add(value);
  }
  return [...values];
}

const VALUES = generatedValues(100000);
const show = (list) => list.slice(0, 5).map((value) => JSON.stringify(value)).join(", ");

describe("cssVariableValue, checked against @csstools/css-tokenizer", () => {
  it("keeps ordinary values, as the tokenizer does", () => {
    for (const value of ["#DE1877", "16px", "-0.5rem", "calc(100% - (2rem + 1px))", "var(--x, 1px)", "rgba(0, 0, 0, .5)", '"Inter", sans-serif', "url(/img/a.png)", 'url("a(b.png")', "1px solid #000", '"\\29"', '"\u00e9url("', "/*\\*/", "/*\u00e9url(*/", "((((a))))"]) {
      assert.equal(cssVariableValue(value), value, JSON.stringify(value));
      assert.ok(tokenizerKeeps(value), JSON.stringify(value));
    }
  });

  it("writes only values the tokenizer reads as self-contained", () => {
    const gaps = VALUES.map((value) => cssVariableValue(value)).filter((written) => written !== undefined && !tokenizerKeeps(written));
    assert.deepEqual(gaps.length, 0, `the check writes values the tokenizer doesn't keep: ${show(gaps)}`);
  });

  it("refuses more than the tokenizer only where it does on purpose", () => {
    const unexplained = VALUES.filter((value) => {
      const stripped = value.replace(STRIPPED, "");
      return cssVariableValue(value) === undefined && tokenizerKeeps(stripped) && !refusedOnPurpose(stripped);
    });
    assert.equal(unexplained.length, 0, `the check refuses values the tokenizer keeps, for no known reason: ${show(unexplained)}`);
  });
});
