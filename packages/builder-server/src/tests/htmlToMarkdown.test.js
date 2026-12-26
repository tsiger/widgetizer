/**
 * The Markdown file an export writes next to a page.
 *
 * Run with: node --test packages/builder-server/src/tests/htmlToMarkdown.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { htmlToMarkdown } from "../utils/htmlToMarkdown.js";

describe("htmlToMarkdown", () => {
  it("keeps the content and leaves out styles, scripts, forms and placeholder images", () => {
    const html = `<style media="all">p { color: red }</style><h2>Title</h2><SCRIPT src="a.js">run("<p>no</p>")</script >
      <p>Hello <strong>there</strong></p><form action="/x"><p>Name</p><input></form>
      <img class="a" src="/img/Placeholder.svg" alt="none"><img src="/a.jpg" alt="A">`;
    assert.equal(htmlToMarkdown(html), "## Title\n\nHello **there**\n\n![A](/a.jpg)");
  });

  it("keeps an image whose text, not its address, says placeholder", () => {
    assert.equal(htmlToMarkdown('<img alt="placeholder" src="/a.jpg">'), "![placeholder](/a.jpg)");
  });

  it("keeps ordinary runs of spaces in code", () => {
    assert.equal(htmlToMarkdown("<pre><code>a\n\n\n    b</code></pre>"), "```\na\n\n\n    b\n```");
  });

  it("keeps everything of content that uses the old <dir> list", () => {
    assert.equal(htmlToMarkdown("<p>a</p><dir><p>b</p></dir><p>c</p></dir><p>d</p>"), "a\n\nb\n\nc\n\nd");
  });

  it("keeps content whatever its id", () => {
    const html = '<p>a</p><section id="markdown-content"><p>b</p></section><div id="turndown-root"><p>c</p></div>';
    assert.equal(htmlToMarkdown(html), "a\n\nb\n\nc");
  });

  // Each took from 1 to 17 seconds when the work grew with the square of the length.
  const large = {
    "unclosed scripts": "<script ".repeat(20_000),
    "unclosed images": "<img ".repeat(30_000),
    "unclosed image addresses": '<img src="'.repeat(20_000),
    "an image address naming placeholder over and over": `<img src="${"placeholder".repeat(9000)}`,
    "blank lines in code": `<pre><code>${"\n".repeat(100_000)}x</code></pre>`,
    "line breaks": `<p>a${"<br>".repeat(30_000)}b</p>`,
    "non-breaking spaces": `<p>a${"\u00a0".repeat(100_000)}b</p>`,
    "non-breaking spaces written as entities": `<p>a${"&nbsp;".repeat(60_000)}b</p>`,
  };
  for (const [name, html] of Object.entries(large)) {
    it(`is quick with ${name}`, () => {
      const started = performance.now();
      htmlToMarkdown(html);
      const took = performance.now() - started;
      assert.ok(took < 700, `took ${Math.round(took)} ms`);
    });
  }
});
