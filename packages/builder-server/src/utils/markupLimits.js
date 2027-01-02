import { parse, defaultTreeAdapter } from "parse5";

// The most elements that may be open inside each other, `html` and `body` included.
const MAX_DEPTH = 50;
// Real content reaches a few hundred; ordinary markup at the ceiling cleans in about a second.
const MAX_WORK = 400_000;
const WORK_PER_CHARACTER = 10;
const BASE_WORK = 5_000;
// jsdom removes attributes one by one, each time copying the rest. Up to this many on a
// tag, the cost still follows the total number, which the work limit covers.
const MAX_ATTRIBUTES_PER_TAG = 200;
// The cost of ordinary tags grows with their number. That of some others (`slot`, `option`,
// table rows) grows with its square, so any HTML tag not listed here is held to a small count.
const ORDINARY_TAGS = new Set(
  "html head body p div span br a b i u s strong em code sub sup blockquote hr ul ol li h1 h2 h3 h4 h5 h6 img".split(" "),
);
const MAX_OTHER_TAGS = 500;
// DOMPurify moves a removed tag's children out one at a time, and jsdom lists them all
// again for each, so every further child of such a tag costs more than the one before it.
const CHILDREN_PER_EXTRA_WORK = 50;
// The page around the value, which DOMPurify never removes.
const PAGE_TAGS = new Set(["html", "head", "body"]);
const NO_TAGS = new Set();

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

class LimitExceeded extends Error {}

/** By namespace too: inside <svg>, <html> is an unknown drawing tag, which is removed. */
function isPageNode(node) {
  return node.nodeName === "#document" || (node.namespaceURI === HTML_NAMESPACE && PAGE_TAGS.has(node.nodeName));
}

/** Depth of the finished tree: repairs can wrap an element after it was closed. */
function isTreeTooDeep(document) {
  const stack = [[document, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop();
    if (depth > MAX_DEPTH) return true;
    for (const child of node.childNodes ?? []) stack.push([child, depth + 1]);
    if (node.content) stack.push([node.content, depth]);
  }
  return false;
}

/**
 * Whether cleaning this markup with DOMPurify could hold up the process.
 *
 * DOMPurify first builds the whole page, and a few KB can take it seconds: the HTML
 * rules reopen unclosed formatting tags in every later paragraph, and removing a tag
 * copies everything inside it. Neither shows in the source, so this runs the same parser
 * into a plain tree, which is cheap, and stops it at the first limit passed.
 *
 * It bounds one value, to a second or a few. It doesn't bound what many values add up to in one request.
 * @param {string} markup
 * @param {{ maxLength?: number, keptTags?: Set<string> }} [options] - `maxLength` refuses
 *   anything longer unread. `keptTags` names the tags the caller's cleaning keeps; one left
 *   out only makes the check stricter about how many children it may have.
 * @returns {boolean}
 */
export function isMarkupTooComplex(markup, { maxLength = Infinity, keptTags = NO_TAGS } = {}) {
  if (markup.length > maxLength) return true;
  if (!markup.includes("<")) return false;

  const maxWork = Math.min(MAX_WORK, BASE_WORK + WORK_PER_CHARACTER * markup.length);
  let work = 0;
  let open = 0;
  let otherTags = 0;
  const spend = (amount) => {
    work += amount;
    if (work > maxWork) throw new LimitExceeded();
  };

  const spendOnChild = (parentNode) => {
    if (isPageNode(parentNode) || keptTags.has(parentNode.nodeName)) return;
    spend(parentNode.childNodes.length / CHILDREN_PER_EXTRA_WORK);
  };

  const treeAdapter = {
    ...defaultTreeAdapter,
    // Also called for every formatting tag the parser reopens, with a copy of its attributes.
    createElement(tagName, namespaceURI, attrs) {
      if (attrs.length > MAX_ATTRIBUTES_PER_TAG) throw new LimitExceeded();
      if (namespaceURI === HTML_NAMESPACE && !ORDINARY_TAGS.has(tagName) && ++otherTags > MAX_OTHER_TAGS) {
        throw new LimitExceeded();
      }
      spend(open + 1 + attrs.length);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      spend(open + 1);
      return defaultTreeAdapter.createCommentNode(data);
    },
    appendChild(parentNode, newNode) {
      defaultTreeAdapter.appendChild(parentNode, newNode);
      spendOnChild(parentNode);
    },
    insertBefore(parentNode, newNode, referenceNode) {
      defaultTreeAdapter.insertBefore(parentNode, newNode, referenceNode);
      spendOnChild(parentNode);
    },
    // Text joins the text before it, so only a new node adds work.
    insertText(parentNode, text) {
      const before = parentNode.childNodes.length;
      defaultTreeAdapter.insertText(parentNode, text);
      if (parentNode.childNodes.length === before) return;
      spend(open + 1);
      spendOnChild(parentNode);
    },
    insertTextBefore(parentNode, text, referenceNode) {
      const before = parentNode.childNodes.length;
      defaultTreeAdapter.insertTextBefore(parentNode, text, referenceNode);
      if (parentNode.childNodes.length === before) return;
      spend(open + 1);
      spendOnChild(parentNode);
    },
    // A repeated <html> or <body> adds its attributes to the first one.
    adoptAttributes(recipient, attrs) {
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
      if (recipient.attrs.length > MAX_ATTRIBUTES_PER_TAG) throw new LimitExceeded();
    },
    onItemPush() {
      if (++open > MAX_DEPTH) throw new LimitExceeded();
    },
    onItemPop() {
      open--;
    },
  };

  try {
    // jsdom parses for DOMPurify with scripting off, where <noscript> content is markup.
    return isTreeTooDeep(parse(markup, { treeAdapter, scriptingEnabled: false }));
  } catch (error) {
    if (error instanceof LimitExceeded) return true;
    throw error;
  }
}
