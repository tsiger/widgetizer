import { randomUUID } from "node:crypto";
import TurndownService from "turndown";

const LEFT_OUT = ["style", "script", "noscript", "form", "input", "button", "select", "textarea"];

// More than any layout uses. Turndown trims list items and quotes in the same slow way.
const MAX_WHITESPACE_RUN = 1000;
const WHITESPACE_RUN_RE = /(?:\s|&nbsp;|&#160;|&#xa0;)+/gi;

/**
 * Take out every `<name …>…</name>`. Searches forward from tag to tag, since one regular
 * expression for the whole element starts over at each opening tag that has no end.
 */
function withoutElements(html, name) {
  const opening = new RegExp(`<${name}`, "gi");
  const closing = new RegExp(`</${name}>`, "gi");
  let kept = "";
  let from = 0;
  for (let open = opening.exec(html); open; open = opening.exec(html)) {
    const contentStart = html.indexOf(">", opening.lastIndex);
    if (contentStart === -1) break;
    closing.lastIndex = contentStart + 1;
    if (!closing.test(html)) break;
    kept += html.slice(from, open.index);
    from = opening.lastIndex = closing.lastIndex;
  }
  return kept + html.slice(from);
}

/** Take out every image whose address names a placeholder. */
function withoutPlaceholderImages(html) {
  const image = /<img/gi;
  let kept = "";
  let from = 0;
  for (let open = image.exec(html); open; open = image.exec(html)) {
    const end = html.indexOf(">", image.lastIndex);
    if (end === -1) break;
    image.lastIndex = end + 1;
    const addresses = html.slice(open.index, end).matchAll(/src=["']([^"']*)["']/gi);
    if (!addresses.some(([, address]) => /placeholder/i.test(address))) continue;
    kept += html.slice(from, open.index);
    from = end + 1;
  }
  return kept + html.slice(from);
}

/** Content-only markdown of rendered widget HTML: scripts, forms and placeholder images have no place in it. */
export function htmlToMarkdown(html) {
  const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  turndown.remove(LEFT_OUT);
  // Around all the content, so that its Markdown can be taken before turndown trims the end
  // of the whole text, which takes the square of the longest run of whitespace in it. A tag
  // turndown knows as a block, and so old that content hardly ever closes it by mistake.
  const wrapperId = randomUUID();
  let markdown = "";
  turndown.addRule("wrapper", {
    filter: (node) => node.id === wrapperId,
    replacement: (converted) => {
      markdown = converted;
      return "";
    },
  });
  let content = html;
  for (const name of ["style", "script", "form"]) content = withoutElements(content, name);
  content = withoutPlaceholderImages(content).replace(WHITESPACE_RUN_RE, (run) =>
    // An entity cut in half goes too.
    run.length > MAX_WHITESPACE_RUN ? run.slice(0, MAX_WHITESPACE_RUN).replace(/&[^;]*$/, "") : run,
  );
  // What follows a stray end of the wrapper.
  const rest = turndown.turndown(`<dir id="${wrapperId}">${content}`);
  markdown = markdown.replace(/^[\t\r\n]+/, "").trimEnd();
  return markdown && rest ? `${markdown}\n\n${rest}` : markdown || rest;
}
