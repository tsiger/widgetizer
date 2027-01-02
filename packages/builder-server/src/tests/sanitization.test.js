/**
 * Sanitization Service Test Suite
 *
 * Tests the three-layer sanitization defence:
 *  1. sanitizeRichText  — DOMPurify for richtext fields (output via | raw)
 *  2. sanitizeLink (via sanitizeWidgetData) — blocks dangerous protocols
 *  3. sanitizeWidgetData — walks widget + block settings using schema types
 *
 * Pure-logic service — no filesystem, no mock req/res needed.
 *
 * Run with: node --test server/tests/sanitization.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  sanitizeRichText,
  sanitizeWidgetData,
  sanitizeCollectionItemData,
  stripHtmlToText,
  sanitizeThemeSettingValue,
  sanitizeImagePath,
  sanitizeImageSettingValue,
  sanitizeVideoPath,
} from "../services/sanitizationService.js";
import * as sanitizers from "../services/sanitizationService.js";
import { cssVariableValue, hasCssValueBreaker, isCssVariableName } from "@widgetizer/core/cssVariables";

// The per-setting check applied to every setting of a theme that has a value,
// as a save applies it to each setting it changes and a preview to each value
// the editor sends. The input is not changed.
function sanitizeThemeSettings(themeData) {
  if (!themeData?.settings?.global) return { data: themeData, warnings: [] };
  const data = JSON.parse(JSON.stringify(themeData));
  const warnings = [];
  for (const items of Object.values(data.settings.global)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item.id || !item.type || item.type === "header" || item.value === undefined) continue;
      const result = sanitizeThemeSettingValue(item.value, item);
      if (result.corrected) warnings.push(`"${item.label || item.id}" contained an invalid value and was reset.`);
      item.value = result.value;
    }
  }
  return { data, warnings };
}

// ============================================================================
// sanitizeRichText
// ============================================================================

describe("sanitizeRichText", () => {
  // --- Allowed tags pass through ---

  it("allows <p> tags", () => {
    assert.equal(sanitizeRichText("<p>Hello world</p>"), "<p>Hello world</p>");
  });

  it("allows <strong> and <em> for bold/italic", () => {
    const input = "<p><strong>Bold</strong> and <em>italic</em></p>";
    assert.equal(sanitizeRichText(input), input);
  });

  it("allows <a> with href, target, and rel", () => {
    const input = '<a href="https://example.com" target="_blank" rel="noopener">Link</a>';
    assert.equal(sanitizeRichText(input), input);
  });

  it("allows <br> tags", () => {
    const input = "Line one<br>Line two";
    const result = sanitizeRichText(input);
    assert.ok(result.includes("<br>") || result.includes("<br />"));
  });

  it("allows <span> with class attribute", () => {
    const input = '<span class="highlight">Text</span>';
    assert.equal(sanitizeRichText(input), input);
  });

  it("allows <ul>, <ol>, <li> for lists", () => {
    const input = "<ul><li>Item 1</li><li>Item 2</li></ul>";
    assert.equal(sanitizeRichText(input), input);
  });

  it("keeps the stable internal-link data attrs on anchors", () => {
    const page = '<a href="about.html" data-page-uuid="p1">x</a>';
    assert.ok(sanitizeRichText(page).includes('data-page-uuid="p1"'));
    const item = '<a href="news/x.html" data-collection-item-uuid="i1">y</a>';
    assert.ok(sanitizeRichText(item).includes('data-collection-item-uuid="i1"'));
  });

  it("strips any other data-* attribute on anchors", () => {
    const result = sanitizeRichText('<a href="x.html" data-evil="1" data-page-uuid="p1">x</a>');
    assert.ok(!result.includes("data-evil"), "unknown data-* must be stripped");
    assert.ok(result.includes('data-page-uuid="p1"'), "known ref attr is kept");
  });

  it("allows ordered lists", () => {
    const input = "<ol><li>First</li><li>Second</li></ol>";
    assert.equal(sanitizeRichText(input), input);
  });

  // --- Dangerous tags are stripped ---

  it("strips <script> tags", () => {
    const result = sanitizeRichText('<p>Hello</p><script>alert("xss")</script>');
    assert.doesNotMatch(result, /<script/i);
    assert.match(result, /<p>Hello<\/p>/);
  });

  it("strips <iframe> tags", () => {
    const result = sanitizeRichText('<iframe src="https://evil.com"></iframe>');
    assert.doesNotMatch(result, /<iframe/i);
  });

  it("keeps <img> only when the field opts in (allow_images), with alt and stripped handlers", () => {
    const html = '<img src="/uploads/images/photo-large.jpg" alt="A cat" onerror="alert(1)">';
    const result = sanitizeRichText(html, { allowImages: true });
    assert.match(result, /<img/i);
    assert.match(result, /src="\/uploads\/images\/photo-large\.jpg"/);
    assert.match(result, /alt="A cat"/);
    assert.doesNotMatch(result, /onerror/i);
  });

  it("strips ALL <img> when the field does not allow images (default — the opt-in contract)", () => {
    // Same markup, no allow_images: <img> is not in the allowlist and is removed
    // regardless of src — so source-mode / imported / API content can't sneak images
    // into a field the theme author never opted into.
    const html = '<p>x</p><img src="/uploads/images/photo-large.jpg" alt="A cat"><p>y</p>';
    assert.doesNotMatch(sanitizeRichText(html), /<img/i);
    assert.doesNotMatch(sanitizeRichText(html, { allowImages: false }), /<img/i);
    assert.match(sanitizeRichText(html), /<p>x<\/p>/, "surrounding content is preserved");
  });

  it("with allow_images, drops <img> whose src is not a valid in-project upload path", () => {
    for (const src of [
      "https://evil.com/pixel.gif", // external
      "data:image/png;base64,AAAA", // data URI
      "javascript:alert(1)", // dangerous scheme
      "/etc/passwd", // non-upload absolute
      "/uploads/images/../secret.png", // directory traversal
      "/uploads/images/a b.png", // space
      "/uploads/images/a.png?x=1", // query string
    ]) {
      const result = sanitizeRichText(`<p>x</p><img src="${src}" alt="y">`, { allowImages: true });
      assert.doesNotMatch(result, /<img/i, `expected <img src="${src}"> to be dropped`);
      assert.match(result, /<p>x<\/p>/, "surrounding content is preserved");
    }
  });

  it("strips <style> tags", () => {
    const result = sanitizeRichText("<style>body { display:none }</style><p>Content</p>");
    assert.doesNotMatch(result, /<style/i);
    assert.match(result, /<p>Content<\/p>/);
  });

  it("strips <form> tags", () => {
    const result = sanitizeRichText('<form action="/steal"><input type="text"></form>');
    assert.doesNotMatch(result, /<form/i);
    assert.doesNotMatch(result, /<input/i);
  });

  it("strips <div> tags (not in allowed list)", () => {
    const result = sanitizeRichText("<div>Content inside div</div>");
    assert.doesNotMatch(result, /<div/i);
    assert.ok(result.includes("Content inside div"));
  });

  it("with allow_headings, keeps <h2>-<h4> and strips <h1>/<h5>/<h6>", () => {
    const result = sanitizeRichText(
      "<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>",
      { allowHeadings: true },
    );
    // h2-h4 are allowed (emitted by the allow_headings editor option).
    assert.match(result, /<h2>Two<\/h2>/);
    assert.match(result, /<h3>Three<\/h3>/);
    assert.match(result, /<h4>Four<\/h4>/);
    // h1 / h5 / h6 are never in the allowlist — tags stripped, text preserved.
    assert.doesNotMatch(result, /<h1|<h5|<h6/i);
    assert.ok(result.includes("One"));
    assert.ok(result.includes("Five"));
  });

  it("strips ALL headings when the field does not allow them (default — opt-in contract)", () => {
    // Same as images: allow_headings is enforced at the sanitizer, not just the UI.
    const html = "<h2>Two</h2><p>Body</p><h3>Three</h3>";
    const result = sanitizeRichText(html);
    assert.doesNotMatch(result, /<h2|<h3|<h4/i);
    assert.match(result, /<p>Body<\/p>/);
    assert.ok(result.includes("Two") && result.includes("Three"), "heading text is preserved");
  });

  // --- Dangerous attributes are stripped ---

  it("strips onerror attribute", () => {
    const result = sanitizeRichText('<p onerror="alert(1)">Text</p>');
    assert.doesNotMatch(result, /onerror/i);
    assert.match(result, /<p>Text<\/p>/);
  });

  it("strips onclick attribute", () => {
    const result = sanitizeRichText('<p onclick="alert(1)">Click me</p>');
    assert.doesNotMatch(result, /onclick/i);
  });

  it("strips style attribute", () => {
    const result = sanitizeRichText('<p style="background:url(evil)">Styled</p>');
    assert.doesNotMatch(result, /style=/i);
  });

  it("strips data-* attributes", () => {
    const result = sanitizeRichText('<p data-payload="malicious">Text</p>');
    assert.doesNotMatch(result, /data-/i);
  });

  it("strips id attribute", () => {
    const result = sanitizeRichText('<p id="injected">Text</p>');
    assert.doesNotMatch(result, /id=/i);
  });

  // --- XSS attack vectors ---

  it("blocks javascript: in href", () => {
    const result = sanitizeRichText('<a href="javascript:alert(1)">Click</a>');
    assert.doesNotMatch(result, /javascript:/i);
  });

  it("blocks data: protocol in href", () => {
    const result = sanitizeRichText('<a href="data:text/html,<script>alert(1)</script>">Click</a>');
    assert.doesNotMatch(result, /data:text/i);
  });

  it("blocks nested/encoded XSS in tags", () => {
    const result = sanitizeRichText('<p><<script>alert("xss")</script>>');
    assert.doesNotMatch(result, /<script/i);
  });

  it("blocks SVG-based XSS", () => {
    const result = sanitizeRichText('<svg onload="alert(1)"><circle r="50"/></svg>');
    assert.doesNotMatch(result, /<svg/i);
    assert.doesNotMatch(result, /onload/i);
  });

  it("blocks object/embed tags", () => {
    const result = sanitizeRichText('<object data="evil.swf"></object><embed src="evil.swf">');
    assert.doesNotMatch(result, /<object/i);
    assert.doesNotMatch(result, /<embed/i);
  });

  // --- Edge cases ---

  it("returns non-string values unchanged", () => {
    assert.equal(sanitizeRichText(null), null);
    assert.equal(sanitizeRichText(undefined), undefined);
    assert.equal(sanitizeRichText(42), 42);
    assert.equal(sanitizeRichText(true), true);
  });

  it("handles empty string", () => {
    assert.equal(sanitizeRichText(""), "");
  });

  it("handles plain text (no HTML)", () => {
    assert.equal(sanitizeRichText("Just plain text"), "Just plain text");
  });

  it("preserves nested allowed tags", () => {
    const input = '<ul><li><strong>Bold item</strong> with <a href="/about">link</a></li></ul>';
    assert.equal(sanitizeRichText(input), input);
  });
});

// ============================================================================
// sanitizeWidgetData — link sanitization (via sanitizeSettingValue)
// ============================================================================

describe("sanitizeWidgetData — link fields", () => {
  const schema = {
    settings: [
      { id: "cta_link", type: "link" },
      { id: "title", type: "text" },
    ],
    blocks: [],
  };

  it("passes through safe http links", async () => {
    const data = {
      settings: {
        cta_link: { text: "Click", href: "https://example.com", target: "_blank" },
        title: "Hello",
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "https://example.com");
  });

  it("passes through relative links", async () => {
    const data = {
      settings: {
        cta_link: { text: "About", href: "/about", target: "_self" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "/about");
  });

  it("passes through mailto links", async () => {
    const data = {
      settings: {
        cta_link: { text: "Email", href: "mailto:user@example.com" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "mailto:user@example.com");
  });

  it("passes through tel links", async () => {
    const data = {
      settings: {
        cta_link: { text: "Call", href: "tel:+1234567890" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "tel:+1234567890");
  });

  it("blocks javascript: protocol in link href", async () => {
    const data = {
      settings: {
        cta_link: { text: "Evil", href: "javascript:alert(1)" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "");
  });

  it("blocks JavaScript: with mixed case", async () => {
    const data = {
      settings: {
        cta_link: { text: "Evil", href: "JavaScript:alert(1)" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "");
  });

  it("blocks javascript: with leading whitespace", async () => {
    const data = {
      settings: {
        cta_link: { text: "Evil", href: "  javascript:void(0)" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "");
  });

  it("blocks data: protocol", async () => {
    const data = {
      settings: {
        cta_link: { text: "Evil", href: "data:text/html,<script>alert(1)</script>" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "");
  });

  it("blocks vbscript: protocol", async () => {
    const data = {
      settings: {
        cta_link: { text: "Evil", href: "vbscript:MsgBox('xss')" },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link.href, "");
  });

  it("blocks tab/newline/CR-obfuscated dangerous protocols", async () => {
    // Browsers strip these control chars while resolving the scheme, so each of
    // these executes as javascript:/vbscript: despite the interleaved char.
    const hrefs = [
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\rscript:alert(1)",
      "\tjavascript:alert(1)",
      "vb\rscript:MsgBox(1)",
    ];
    for (const href of hrefs) {
      const data = { settings: { cta_link: { text: "Evil", href } } };
      await sanitizeWidgetData(data, schema);
      assert.equal(data.settings.cta_link.href, "", `expected blocked for ${JSON.stringify(href)}`);
    }
  });

  it("blocks leading C0-control / null obfuscated protocols", async () => {
    // WHATWG URL preprocessing strips leading C0-or-space, so these resolve to
    // javascript: in a browser even though they are not contiguous schemes.
    const hrefs = ["\x01javascript:alert(1)", "\x00javascript:alert(1)", "\x1Fjavascript:alert(1)"];
    for (const href of hrefs) {
      const data = { settings: { cta_link: { text: "Evil", href } } };
      await sanitizeWidgetData(data, schema);
      assert.equal(data.settings.cta_link.href, "", `expected blocked for ${JSON.stringify(href)}`);
    }
  });

  it("preserves text field — does not sanitize (left for autoescape)", async () => {
    const data = {
      settings: {
        cta_link: { text: '<script>alert("xss")</script>', href: "https://safe.com" },
      },
    };
    await sanitizeWidgetData(data, schema);
    // text is left as-is — LiquidJS autoescape handles it at render time
    assert.equal(data.settings.cta_link.text, '<script>alert("xss")</script>');
    assert.equal(data.settings.cta_link.href, "https://safe.com");
  });

  it("handles null/undefined link values gracefully", async () => {
    const data = {
      settings: {
        cta_link: null,
        title: "Hello",
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link, null);
  });

  it("handles non-object link values gracefully", async () => {
    const data = {
      settings: {
        cta_link: "not-an-object",
        title: "Hello",
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.cta_link, "not-an-object");
  });
});

// ============================================================================
// sanitizeWidgetData — richtext fields in widget settings
// ============================================================================

describe("sanitizeWidgetData — richtext in settings", () => {
  const schema = {
    settings: [
      { id: "body", type: "richtext" },
      { id: "heading", type: "text" },
      { id: "embed_code", type: "code" },
    ],
    blocks: [],
  };

  it("sanitizes richtext setting values", async () => {
    const data = {
      settings: {
        body: '<p>Hello</p><script>alert("xss")</script>',
        heading: "Safe Title",
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.doesNotMatch(data.settings.body, /<script/i);
    assert.match(data.settings.body, /<p>Hello<\/p>/);
  });

  it("leaves text type settings untouched", async () => {
    const data = {
      settings: {
        body: "<p>Content</p>",
        heading: "<img src=x onerror=alert(1)>",
      },
    };
    await sanitizeWidgetData(data, schema);
    // text fields are NOT sanitized here — LiquidJS autoescape handles them
    assert.equal(data.settings.heading, "<img src=x onerror=alert(1)>");
  });

  it("leaves code type settings untouched (intentionally raw)", async () => {
    const data = {
      settings: {
        body: "<p>Content</p>",
        embed_code: '<iframe src="https://youtube.com/embed/123"></iframe>',
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.embed_code, '<iframe src="https://youtube.com/embed/123"></iframe>');
  });

  it("handles null settings value", async () => {
    const data = {
      settings: {
        body: null,
        heading: "Title",
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.body, null);
  });

  it("handles missing settings object", async () => {
    const data = {};
    // Should not throw
    await sanitizeWidgetData(data, schema);
    assert.ok(true);
  });
});

// ============================================================================
// sanitizeWidgetData — block settings
// ============================================================================

describe("sanitizeWidgetData — block settings", () => {
  const schema = {
    settings: [{ id: "heading", type: "text" }],
    blocks: [
      {
        type: "text_block",
        settings: [
          { id: "content", type: "richtext" },
          { id: "link", type: "link" },
          { id: "label", type: "text" },
        ],
      },
      {
        type: "image_block",
        settings: [
          { id: "caption", type: "richtext" },
          { id: "alt", type: "text" },
        ],
      },
    ],
  };

  it("sanitizes richtext in block settings", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          type: "text_block",
          settings: {
            content: "<p>Safe</p><script>evil()</script>",
            label: "My Label",
          },
        },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.doesNotMatch(data.blocks.block_1.settings.content, /<script/i);
    assert.match(data.blocks.block_1.settings.content, /<p>Safe<\/p>/);
  });

  it("sanitizes link fields in block settings", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          type: "text_block",
          settings: {
            content: "<p>Text</p>",
            link: { text: "Click", href: "javascript:alert(1)" },
            label: "Label",
          },
        },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.blocks.block_1.settings.link.href, "");
  });

  it("sanitizes different block types independently", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          type: "text_block",
          settings: {
            content: "<p>Safe</p><div>Removed</div>",
            label: "Label",
          },
        },
        block_2: {
          type: "image_block",
          settings: {
            caption: '<em>Nice</em><img src=x onerror="alert(1)">',
            alt: "Photo alt",
          },
        },
      },
    };
    await sanitizeWidgetData(data, schema);
    // text_block: div stripped
    assert.doesNotMatch(data.blocks.block_1.settings.content, /<div/i);
    assert.match(data.blocks.block_1.settings.content, /<p>Safe<\/p>/);
    // image_block: img stripped from caption
    assert.doesNotMatch(data.blocks.block_2.settings.caption, /<img/i);
    assert.match(data.blocks.block_2.settings.caption, /<em>Nice<\/em>/);
    // text field left untouched
    assert.equal(data.blocks.block_2.settings.alt, "Photo alt");
  });

  it("handles blocks with unknown type (not in schema)", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          type: "mystery_block",
          settings: {
            dangerous: '<script>alert("xss")</script>',
          },
        },
      },
    };
    await sanitizeWidgetData(data, schema);
    // Unknown block type — settings are left untouched (no schema match)
    assert.equal(data.blocks.block_1.settings.dangerous, '<script>alert("xss")</script>');
  });

  it("skips blocks with missing settings", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          type: "text_block",
          // no settings property
        },
      },
    };
    // Should not throw
    await sanitizeWidgetData(data, schema);
    assert.ok(true);
  });

  it("skips blocks with missing type", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: {
          settings: { content: "<p>Content</p>" },
        },
      },
    };
    // Should not throw
    await sanitizeWidgetData(data, schema);
    assert.ok(true);
  });

  it("handles null blocks gracefully", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {
        block_1: null,
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.blocks.block_1, null);
  });

  it("handles empty blocks object", async () => {
    const data = {
      settings: { heading: "Title" },
      blocks: {},
    };
    await sanitizeWidgetData(data, schema);
    assert.ok(true);
  });
});

// ============================================================================
// sanitizeWidgetData — number limits
// ============================================================================

describe("sanitizeWidgetData — number limits", () => {
  const schema = {
    settings: [
      { id: "count", type: "number", min: 0, max: 10 },
      { id: "free", type: "number" },
      { id: "size", type: "range", min: 1, max: 5 },
    ],
    blocks: [{ type: "stat", settings: [{ id: "value", type: "number", min: 0, max: 10 }] }],
  };

  it("keeps a stored value inside the schema's min and max", async () => {
    const data = {
      settings: { count: 99, free: 99, size: -3 },
      blocks: { b1: { type: "stat", settings: { value: -5 } } },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.count, 10);
    assert.equal(data.settings.free, 99);
    assert.equal(data.settings.size, 1);
    assert.equal(data.blocks.b1.settings.value, 0);
  });

  it("leaves an emptied field and a value within limits alone", async () => {
    const data = { settings: { count: "", size: 3 } };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.count, "");
    assert.equal(data.settings.size, 3);
  });

  it("applies to collection items too", async () => {
    const item = { settings: { count: 42 } };
    await sanitizeCollectionItemData(item, { settings: [{ id: "count", type: "number", min: 0, max: 10 }] });
    assert.equal(item.settings.count, 10);
  });
});

// ============================================================================
// sanitizeWidgetData — schema edge cases
// ============================================================================

describe("sanitizeWidgetData — schema edge cases", () => {
  it("handles empty schema settings array", async () => {
    const schema = { settings: [], blocks: [] };
    const data = {
      settings: { anything: '<script>alert("xss")</script>' },
    };
    await sanitizeWidgetData(data, schema);
    // No type map entries — value passes through untouched
    assert.equal(data.settings.anything, '<script>alert("xss")</script>');
  });

  it("handles missing schema settings", async () => {
    const schema = { blocks: [] };
    const data = {
      settings: { body: "<p>Content</p>" },
    };
    // Should not throw
    await sanitizeWidgetData(data, schema);
    assert.ok(true);
  });

  it("handles schema settings without id or type", async () => {
    const schema = {
      settings: [
        { id: "body", type: "richtext" },
        { id: "noType" }, // missing type
        { type: "text" }, // missing id
        {}, // both missing
      ],
      blocks: [],
    };
    const data = {
      settings: {
        body: "<p>Hello</p><script>bad()</script>",
        noType: "some value",
      },
    };
    await sanitizeWidgetData(data, schema);
    // Only body (which has id + type) gets sanitized
    assert.doesNotMatch(data.settings.body, /<script/i);
    assert.equal(data.settings.noType, "some value");
  });

  it("settings not in schema are left untouched", async () => {
    const schema = {
      settings: [{ id: "body", type: "richtext" }],
      blocks: [],
    };
    const data = {
      settings: {
        body: "<p>Clean</p>",
        extra_field: '<script>alert("xss")</script>',
      },
    };
    await sanitizeWidgetData(data, schema);
    // extra_field has no schema entry, so no sanitization
    assert.equal(data.settings.extra_field, '<script>alert("xss")</script>');
  });

  it("handles multiple blocks of the same type", async () => {
    const schema = {
      settings: [],
      blocks: [
        {
          type: "card",
          settings: [{ id: "description", type: "richtext" }],
        },
      ],
    };
    const data = {
      settings: {},
      blocks: {
        card_1: {
          type: "card",
          settings: { description: "<p>One</p><script>bad1()</script>" },
        },
        card_2: {
          type: "card",
          settings: { description: "<p>Two</p><script>bad2()</script>" },
        },
        card_3: {
          type: "card",
          settings: { description: "<p>Three</p>" },
        },
      },
    };
    await sanitizeWidgetData(data, schema);
    assert.doesNotMatch(data.blocks.card_1.settings.description, /<script/i);
    assert.doesNotMatch(data.blocks.card_2.settings.description, /<script/i);
    assert.match(data.blocks.card_3.settings.description, /<p>Three<\/p>/);
  });
});

// ============================================================================
// sanitizeCollectionItemData — collection item settings (mirrors widget rules)
// ============================================================================

describe("sanitizeCollectionItemData", () => {
  const schema = {
    settings: [
      { id: "title", type: "text" },
      { id: "description", type: "richtext" },
      { id: "summary", type: "textarea" },
      { id: "book_link", type: "link" },
      { id: "embed", type: "code" },
    ],
  };

  it("sanitizes richtext fields (strips <script>, keeps safe tags)", async () => {
    const item = {
      settings: { description: '<p>Stay with us</p><script>steal()</script>' },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.doesNotMatch(item.settings.description, /<script/i);
    assert.match(item.settings.description, /<p>Stay with us<\/p>/);
  });

  it("strips event-handler attributes from richtext", async () => {
    const item = {
      settings: { description: '<p>Hi</p><img src=x onerror="alert(1)">' },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.doesNotMatch(item.settings.description, /<img/i);
    assert.doesNotMatch(item.settings.description, /onerror/i);
  });

  it("blocks javascript: protocol in link hrefs", async () => {
    const item = {
      settings: { book_link: { text: "Book", href: "javascript:alert(1)" } },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.equal(item.settings.book_link.href, "");
  });

  it("blocks data: and vbscript: protocols in link hrefs", async () => {
    const item1 = { settings: { book_link: { href: "data:text/html,<script>x</script>" } } };
    const item2 = { settings: { book_link: { href: "vbscript:msgbox(1)" } } };
    await sanitizeCollectionItemData(item1, schema);
    await sanitizeCollectionItemData(item2, schema);
    assert.equal(item1.settings.book_link.href, "");
    assert.equal(item2.settings.book_link.href, "");
  });

  it("blocks tab/newline/CR-obfuscated protocols in link hrefs", async () => {
    const hrefs = ["java\tscript:alert(1)", "java\nscript:alert(1)", "vb\rscript:msgbox(1)"];
    for (const href of hrefs) {
      const item = { settings: { book_link: { href } } };
      await sanitizeCollectionItemData(item, schema);
      assert.equal(item.settings.book_link.href, "", `expected blocked for ${JSON.stringify(href)}`);
    }
  });

  it("blocks leading C0-control / null obfuscated protocols in link hrefs", async () => {
    const hrefs = ["\x01javascript:alert(1)", "\x00javascript:alert(1)"];
    for (const href of hrefs) {
      const item = { settings: { book_link: { href } } };
      await sanitizeCollectionItemData(item, schema);
      assert.equal(item.settings.book_link.href, "", `expected blocked for ${JSON.stringify(href)}`);
    }
  });

  it("passes through safe http/mailto/tel link hrefs", async () => {
    const item = { settings: { book_link: { href: "https://example.com/book" } } };
    await sanitizeCollectionItemData(item, schema);
    assert.equal(item.settings.book_link.href, "https://example.com/book");
  });

  it("leaves text and textarea fields untouched (LiquidJS autoescape handles them)", async () => {
    const item = {
      settings: {
        title: "<img src=x onerror=alert(1)>",
        summary: '<script>alert("xss")</script>',
      },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.equal(item.settings.title, "<img src=x onerror=alert(1)>");
    assert.equal(item.settings.summary, '<script>alert("xss")</script>');
  });

  it("leaves code fields untouched (intentionally raw)", async () => {
    const item = {
      settings: { embed: '<iframe src="https://maps.example/embed"></iframe>' },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.equal(item.settings.embed, '<iframe src="https://maps.example/embed"></iframe>');
  });

  it("leaves settings not declared in the schema untouched", async () => {
    const item = { settings: { stray: '<script>alert(1)</script>' } };
    await sanitizeCollectionItemData(item, schema);
    assert.equal(item.settings.stray, '<script>alert(1)</script>');
  });

  it("handles null/missing item, settings, schema, and values gracefully", async () => {
    // none of these should throw
    await sanitizeCollectionItemData(null, schema);
    await sanitizeCollectionItemData({}, schema);
    await sanitizeCollectionItemData({ settings: { description: null } }, schema);
    await sanitizeCollectionItemData({ settings: { description: "<p>x</p>" } }, null);
    assert.ok(true);
  });
});

// ============================================================================
// sanitizeImagePath — reusable upload-image-path guard (shared by gallery)
// ============================================================================

describe("sanitizeImagePath", () => {
  it("keeps a valid /uploads/images/ path", () => {
    assert.equal(sanitizeImagePath("/uploads/images/photo.jpg"), "/uploads/images/photo.jpg");
  });

  it("trims surrounding whitespace", () => {
    assert.equal(sanitizeImagePath("  /uploads/images/photo.jpg  "), "/uploads/images/photo.jpg");
  });

  it("blanks dangerous, external, or non-upload strings", () => {
    assert.equal(sanitizeImagePath("javascript:alert(1)"), "");
    assert.equal(sanitizeImagePath("https://evil.example/x.jpg"), "");
    assert.equal(sanitizeImagePath("/uploads/images/../../etc/passwd"), "");
    assert.equal(sanitizeImagePath("/uploads/files/doc.pdf"), ""); // files aren't images
    assert.equal(sanitizeImagePath("/default-logo.png"), ""); // theme asset, not an upload
  });

  it("blanks non-string input", () => {
    assert.equal(sanitizeImagePath(null), "");
    assert.equal(sanitizeImagePath(undefined), "");
    assert.equal(sanitizeImagePath(42), "");
    assert.equal(sanitizeImagePath({ src: "x" }), "");
  });
});

// ============================================================================
// sanitizeImageSettingValue — plain `image` setting guard (broader than gallery's)
// ============================================================================

describe("sanitizeImageSettingValue", () => {
  it("keeps a library upload path", () => {
    assert.equal(sanitizeImageSettingValue("/uploads/images/photo.jpg"), "/uploads/images/photo.jpg");
  });

  it("keeps a non-upload in-project theme asset path (unlike the strict gallery guard)", () => {
    assert.equal(sanitizeImageSettingValue("/default-logo.png"), "/default-logo.png");
    assert.equal(sanitizeImageSettingValue("/assets/logo.svg"), "/assets/logo.svg");
    assert.equal(sanitizeImagePath("/default-logo.png"), ""); // contrast: strict guard blanks it
  });

  it("trims surrounding whitespace", () => {
    assert.equal(sanitizeImageSettingValue("  /uploads/images/photo.jpg  "), "/uploads/images/photo.jpg");
  });

  it("blanks schemes, external / protocol-relative URLs, traversal, and relative paths", () => {
    assert.equal(sanitizeImageSettingValue("javascript:alert(1)"), "");
    assert.equal(sanitizeImageSettingValue("data:text/html,<script>x</script>"), "");
    assert.equal(sanitizeImageSettingValue("https://evil.example/x.jpg"), "");
    assert.equal(sanitizeImageSettingValue("//evil.example/x.jpg"), "");
    assert.equal(sanitizeImageSettingValue("/uploads/images/../../etc/passwd"), "");
    assert.equal(sanitizeImageSettingValue("uploads/images/x.jpg"), ""); // relative, no leading slash
  });

  it("blanks HTML attribute-breakout payloads — the {% image %} fallback src is unescaped", () => {
    // basename of these reaches a raw <img src="..."> (imageTag.js); a surviving quote/space/<>
    // would break out of the attribute → XSS. The allowlist rejects them.
    assert.equal(sanitizeImageSettingValue('/uploads/images/x" onerror="alert(1).jpg'), "");
    assert.equal(sanitizeImageSettingValue("/uploads/images/x<svg onload=alert(1)>.jpg"), "");
    assert.equal(sanitizeImageSettingValue("/uploads/images/a b.jpg"), ""); // whitespace
    assert.equal(sanitizeImageSettingValue("/uploads/images/back\\slash.jpg"), "");
    assert.equal(sanitizeImageSettingValue("/uploads/images/x'.jpg"), ""); // single quote
  });

  it("blanks non-strings and keeps an empty value as \"\"", () => {
    assert.equal(sanitizeImageSettingValue(""), "");
    assert.equal(sanitizeImageSettingValue(null), "");
    assert.equal(sanitizeImageSettingValue(42), "");
    assert.equal(sanitizeImageSettingValue({ src: "x" }), "");
  });
});

// ============================================================================
// image setting sanitization via the exported entry points (widget + theme)
// ============================================================================

describe("image setting sanitization (entry points)", () => {
  it("blanks a dangerous image value in a widget setting, keeps a valid upload", async () => {
    const schema = { settings: [{ id: "img", type: "image" }, { id: "bg", type: "image" }], blocks: [] };
    const data = { settings: { img: "javascript:alert(1)", bg: "/uploads/images/ok.jpg" } };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.img, "");
    assert.equal(data.settings.bg, "/uploads/images/ok.jpg");
  });

  it("normalizes a widget/collection image null to \"\" (uniform invariant, handled before the null guard)", async () => {
    const wData = { settings: { img: null } };
    await sanitizeWidgetData(wData, { settings: [{ id: "img", type: "image" }], blocks: [] });
    assert.equal(wData.settings.img, "");

    const item = { settings: { featured: null } };
    await sanitizeCollectionItemData(item, { settings: [{ id: "featured", type: "image" }] });
    assert.equal(item.settings.featured, "");
  });

  it("blanks a dangerous theme image value, keeps uploads and theme-asset paths", () => {
    const themeData = {
      settings: {
        global: {
          branding: [
            { type: "image", id: "evil", value: "https://evil.example/x.jpg", default: "" },
            { type: "image", id: "logo", value: "/uploads/images/logo.png", default: "" },
            { type: "image", id: "fallback", value: "/default-logo.png", default: "" },
          ],
        },
      },
    };
    const { data } = sanitizeThemeSettings(themeData);
    const byId = Object.fromEntries(data.settings.global.branding.map((s) => [s.id, s.value]));
    assert.equal(byId.evil, "");
    assert.equal(byId.logo, "/uploads/images/logo.png");
    assert.equal(byId.fallback, "/default-logo.png");
  });

  it("blanks a dangerous image value in a collection-item setting (third entry point)", async () => {
    const item = {
      settings: { featured: '/uploads/images/x" onerror="alert(1).jpg', ok: "/uploads/images/ok.jpg" },
    };
    await sanitizeCollectionItemData(item, {
      settings: [{ id: "featured", type: "image" }, { id: "ok", type: "image" }],
    });
    assert.equal(item.settings.featured, "");
    assert.equal(item.settings.ok, "/uploads/images/ok.jpg");
  });

  it("reverts an invalid or null theme image to the default, but preserves an explicit clear", () => {
    const themeData = {
      settings: {
        global: {
          branding: [
            { type: "image", id: "bad", value: "javascript:alert(1)", default: "/default-logo.png" },
            { type: "image", id: "cleared", value: "", default: "/default-logo.png" },
            // null must NOT win over the default (it bypasses the switch via the null guard);
            // handled before the guard so it reverts like any other invalid value.
            { type: "image", id: "nulled", value: null, default: "/default-logo.png" },
          ],
        },
      },
    };
    const { data } = sanitizeThemeSettings(themeData);
    const byId = Object.fromEntries(data.settings.global.branding.map((s) => [s.id, s.value]));
    assert.equal(byId.bad, "/default-logo.png"); // reverted to default, not erased
    assert.equal(byId.cleared, ""); // explicit clear preserved
    assert.equal(byId.nulled, "/default-logo.png"); // null reverts, doesn't wipe the default
  });
});

describe("video setting sanitization", () => {
  it("keeps only an MP4 in the project's file uploads", () => {
    assert.equal(sanitizeVideoPath("/uploads/files/tour.mp4"), "/uploads/files/tour.mp4");
    assert.equal(sanitizeVideoPath("  /uploads/files/Legacy.MP4 "), "/uploads/files/Legacy.MP4");
    for (const bad of [
      "",
      null,
      undefined,
      42,
      { path: "/uploads/files/tour.mp4" },
      "/uploads/files/song.mp3",
      "/uploads/files/brochure.pdf",
      "/uploads/images/tour.mp4",
      "/uploads/videos/tour.mp4",
      "uploads/files/tour.mp4",
      "https://cdn.example/tour.mp4",
      "//cdn.example/uploads/files/tour.mp4",
      "/api/media/projects/p1/uploads/files/tour.mp4",
      "/uploads/files/../secret.mp4",
      "/uploads/files/sub/tour.mp4",
      '/uploads/files/x" onerror="alert(1).mp4',
      "/uploads/files/a b.mp4",
      "javascript:alert(1)//.mp4",
    ]) {
      assert.equal(sanitizeVideoPath(bad), "", JSON.stringify(bad));
    }
  });

  it("applies the same rule to widget, block and collection values, null included", async () => {
    const schema = {
      settings: [{ id: "video", type: "video" }, { id: "other", type: "video" }, { id: "gone", type: "video" }],
      blocks: [{ type: "clip", settings: [{ id: "video", type: "video" }] }],
    };
    const data = {
      settings: { video: "/uploads/files/tour.mp4", other: "https://youtube.com/watch?v=x", gone: null },
      blocks: { b1: { type: "clip", settings: { video: "/uploads/files/song.mp3" } } },
    };
    await sanitizeWidgetData(data, schema);
    assert.equal(data.settings.video, "/uploads/files/tour.mp4");
    assert.equal(data.settings.other, "");
    assert.equal(data.settings.gone, "");
    assert.equal(data.blocks.b1.settings.video, "");

    const item = { settings: { clip: { src: "/uploads/files/tour.mp4" }, ok: "/uploads/files/ok.mp4" } };
    await sanitizeCollectionItemData(item, { settings: [{ id: "clip", type: "video" }, { id: "ok", type: "video" }] });
    assert.equal(item.settings.clip, "");
    assert.equal(item.settings.ok, "/uploads/files/ok.mp4");
  });

  it("keeps a valid theme video or an explicit clear, and reverts anything else to a valid default", () => {
    const themeData = {
      settings: {
        global: {
          media: [
            { type: "video", id: "ok", value: "/uploads/files/intro.mp4", default: "" },
            { type: "video", id: "cleared", value: "", default: "/uploads/files/default.mp4" },
            { type: "video", id: "bad", value: "/uploads/files/intro.mov", default: "/uploads/files/default.mp4" },
            { type: "video", id: "nulled", value: null, default: "/uploads/files/default.mp4" },
            { type: "video", id: "object", value: { url: "x" }, default: "" },
            { type: "video", id: "badDefault", value: 7, default: "https://cdn.example/x.mp4" },
          ],
        },
      },
    };
    const { data, warnings } = sanitizeThemeSettings(themeData);
    const byId = Object.fromEntries(data.settings.global.media.map((s) => [s.id, s.value]));
    assert.equal(byId.ok, "/uploads/files/intro.mp4");
    assert.equal(byId.cleared, "");
    assert.equal(byId.bad, "/uploads/files/default.mp4");
    assert.equal(byId.nulled, "/uploads/files/default.mp4");
    assert.equal(byId.object, "");
    assert.equal(byId.badDefault, "");
    assert.equal(warnings.length, 4);
  });
});

// ============================================================================
// gallery sanitization — via the exported entry points (the switch helpers are
// private). The value is a string[] of upload paths. Same rule everywhere: drop
// blank/invalid (or non-string) entries; normalize non-array (incl. null/undefined) to [].
// ============================================================================

describe("gallery sanitization", () => {
  const widgetSchema = { settings: [{ id: "gallery", type: "gallery" }], blocks: [] };

  it("keeps valid upload paths, drops blank/invalid entries (widget)", async () => {
    const data = {
      settings: {
        gallery: [
          "/uploads/images/a.jpg",
          "javascript:alert(1)",
          "../../etc/passwd",
          "https://evil.example/x.jpg",
          "",
        ],
      },
    };
    await sanitizeWidgetData(data, widgetSchema);
    assert.deepEqual(data.settings.gallery, ["/uploads/images/a.jpg"]);
  });

  it("drops an object-shaped gallery entry instead of coercing it to its src", async () => {
    // Object-shaped entries are removed, never converted to strings.
    const data = {
      settings: {
        gallery: [{ src: "/uploads/images/legacy.jpg", caption: "old" }, "/uploads/images/new.jpg"],
      },
    };
    await sanitizeWidgetData(data, widgetSchema);
    assert.deepEqual(data.settings.gallery, ["/uploads/images/new.jpg"]);
  });

  it("normalizes a non-array gallery to [] (widget)", async () => {
    const data = { settings: { gallery: "not-an-array" } };
    await sanitizeWidgetData(data, widgetSchema);
    assert.deepEqual(data.settings.gallery, []);
  });

  it("normalizes a null/undefined gallery to [] — handled before the null guard (widget)", async () => {
    const d1 = { settings: { gallery: null } };
    const d2 = { settings: { gallery: undefined } };
    await sanitizeWidgetData(d1, widgetSchema);
    await sanitizeWidgetData(d2, widgetSchema);
    assert.deepEqual(d1.settings.gallery, []);
    assert.deepEqual(d2.settings.gallery, []);
  });

  it("sanitizes a gallery in a collection item", async () => {
    const item = {
      settings: {
        gallery: ["/uploads/images/room.jpg", "data:text/html,<script>x</script>"],
      },
    };
    await sanitizeCollectionItemData(item, { settings: [{ id: "gallery", type: "gallery" }] });
    assert.deepEqual(item.settings.gallery, ["/uploads/images/room.jpg"]);
  });

  it("sanitizes a gallery value in theme settings (and does not mutate the input)", () => {
    const themeData = {
      settings: {
        global: {
          media: [
            {
              type: "gallery",
              id: "showcase",
              value: ["/uploads/images/t.jpg", "javascript:alert(1)"],
            },
          ],
        },
      },
    };
    const { data } = sanitizeThemeSettings(themeData);
    assert.deepEqual(data.settings.global.media[0].value, ["/uploads/images/t.jpg"]);
    // input untouched (sanitizeThemeSettings clones)
    assert.equal(themeData.settings.global.media[0].value.length, 2);
  });
});

// ============================================================================
// table sanitization (collection items) — via sanitizeCollectionItemData
// ============================================================================

describe("table sanitization", () => {
  const schema = {
    settings: [
      {
        id: "rates",
        type: "table",
        columns: [
          { id: "label", type: "text" },
          { id: "price", type: "text" },
        ],
      },
    ],
  };

  it("keeps declared cells, drops unknown keys, blanks non-strings, drops empty/whitespace rows", async () => {
    const item = {
      settings: {
        rates: [
          { label: "Low", price: "€10", bogus: "x" }, // unknown key dropped
          { label: "  ", price: "  " }, // whitespace-only → dropped
          { label: "", price: "" }, // empty → dropped
          { label: "High", price: 99 }, // non-string cell → ""
        ],
      },
    };
    await sanitizeCollectionItemData(item, schema);
    assert.deepEqual(item.settings.rates, [
      { label: "Low", price: "€10" },
      { label: "High", price: "" },
    ]);
  });

  it("normalizes a non-array table to []", async () => {
    const item = { settings: { rates: "not-an-array" } };
    await sanitizeCollectionItemData(item, schema);
    assert.deepEqual(item.settings.rates, []);
  });

  it("drops a number-only row — non-string cells sanitize to '' → all-blank → dropped", async () => {
    const item = { settings: { rates: [{ price: 99 }] } };
    await sanitizeCollectionItemData(item, schema);
    assert.deepEqual(item.settings.rates, []);
  });

  it("ignores a __proto__ key smuggled into a row (no prototype pollution)", async () => {
    const row = JSON.parse('{ "label": "L", "price": "P", "__proto__": { "polluted": true } }');
    const item = { settings: { rates: [row] } };
    await sanitizeCollectionItemData(item, schema);
    assert.deepEqual(item.settings.rates, [{ label: "L", price: "P" }]);
    assert.equal({}.polluted, undefined, "Object.prototype must not be polluted");
  });
});

// ============================================================================
// stripHtmlToText
// ============================================================================

describe("stripHtmlToText", () => {
  it("strips <script> tags completely", () => {
    assert.equal(stripHtmlToText('<script>alert("xss")</script>'), "");
  });

  it("strips <script> tags but keeps surrounding text", () => {
    assert.equal(stripHtmlToText('Hello <script>alert("xss")</script> World'), "Hello  World");
  });

  it("preserves ampersands without encoding", () => {
    assert.equal(stripHtmlToText("Tom & Jerry"), "Tom & Jerry");
  });

  it("preserves double quotes without encoding", () => {
    assert.equal(stripHtmlToText('Say "Hello"'), 'Say "Hello"');
  });

  it("preserves single quotes without encoding", () => {
    assert.equal(stripHtmlToText("O'Brien"), "O'Brien");
  });

  it("preserves special unicode characters", () => {
    const input = "Test & Site #1 — \"Quotes\"";
    assert.equal(stripHtmlToText(input), input);
  });

  it("strips all HTML tags but keeps text content", () => {
    assert.equal(stripHtmlToText("Tom <b>Bold</b> Name"), "Tom Bold Name");
  });

  it("strips <img> tags including event handlers", () => {
    assert.equal(stripHtmlToText('<img src=x onerror=alert("xss")>'), "");
  });

  it("strips nested HTML", () => {
    assert.equal(stripHtmlToText("<div><p>Hello</p></div>"), "Hello");
  });

  it("returns non-string values as-is", () => {
    assert.equal(stripHtmlToText(42), 42);
    assert.equal(stripHtmlToText(null), null);
    assert.equal(stripHtmlToText(undefined), undefined);
  });

  it("handles empty string", () => {
    assert.equal(stripHtmlToText(""), "");
  });

  it("handles plain text without HTML", () => {
    assert.equal(stripHtmlToText("Just plain text"), "Just plain text");
  });

  // A query string is not markup: `&copy=2` must not become `©=2`. These fields hold
  // canonical URLs and menu links, and validation downstream cannot recover the original.
  it("leaves URLs byte-for-byte, including query keys that look like entities", () => {
    const urls = [
      "https://example.com/?a=1&copy=2",
      "https://example.com/?a=1&notin=2",
      "https://example.com/path?utm_source=x&utm_medium=y#frag",
      "/about.html?ref=a&b=c",
    ];
    for (const url of urls) assert.equal(stripHtmlToText(url), url);
  });

  // Route sanitizer AND controller both run on the same field, and a value is re-saved
  // every time the user edits the row — so the conversion has to be stable.
  it("is idempotent: a second pass changes nothing", () => {
    const inputs = [
      "Use &lt;b&gt; for bold",
      "https://example.com/?a=1&copy=2",
      "Bed & Breakfast <b>now</b>",
      "Tom & Jerry <script>x</script>",
      "5 > 3 & 2 < 4",
      "AT&T &amp; Co",
      "plain text",
    ];
    for (const input of inputs) {
      const once = stripHtmlToText(input);
      assert.equal(stripHtmlToText(once), once, `not stable for ${input}`);
      assert.equal(stripHtmlToText(stripHtmlToText(once)), once, `not stable for ${input}`);
    }
  });

  // Removing a tag can splice its neighbours into new markup, so a single pass is not
  // stable: `Use <<b>name</b>> here` -> `Use <name> here` -> `Use  here`. The helper
  // settles to a fixed point instead, so both layers and every later save agree.
  it("settles markup assembled by tag removal", () => {
    const assembled = [
      "Use <<b>name</b>> here",
      "Use <span><</span>name<span>></span> here",
      "<<<<<<b>x</b>>>>>>",
      `${"<".repeat(30)}b>x</b>${">".repeat(30)}`,
    ];
    for (const input of assembled) {
      const once = stripHtmlToText(input);
      assert.equal(stripHtmlToText(once), once, `not settled for ${input}`);
      assert.ok(!/<[a-zA-Z/]/.test(once), `tag-like text survived for ${input}: ${once}`);
    }
    assert.equal(stripHtmlToText("Use <<b>name</b>> here"), "Use  here");
  });

  it("keeps literal entity text the user typed", () => {
    assert.equal(stripHtmlToText("Use &lt;b&gt; for bold"), "Use &lt;b&gt; for bold");
    assert.equal(stripHtmlToText("AT&T &amp; Co"), "AT&T &amp; Co");
  });

  // The reason this helper exists: DOMPurify's string return re-serialises, so a value
  // holding BOTH an ampersand and a tag used to be stored as `Bed &amp; Breakfast`.
  it("keeps & < > as typed even when the value also contains a tag", () => {
    assert.equal(stripHtmlToText("Bed & Breakfast <b>now</b>"), "Bed & Breakfast now");
    assert.equal(stripHtmlToText("Tom & Jerry <script>x</script>"), "Tom & Jerry ");
    assert.equal(stripHtmlToText("5 > 3 & 2 < 4"), "5 > 3 & 2 < 4");
    assert.equal(stripHtmlToText('Sales & Support <em>"today"</em>'), 'Sales & Support "today"');
  });
});

// ============================================================================
// Markup that would take the parser seconds or minutes
// ============================================================================

describe("markup too complex to clean", () => {
  const { sanitizeSvg, MarkupTooComplexError } = sanitizers;
  const boldTags = (count) => Array.from({ length: count }, (_, i) => `<b a${i}>`).join("");
  // Each is a few KB, or a shape whose cost grows much faster than its size.
  const COSTLY = {
    "formatting reopened in every paragraph": `<p>${boldTags(150)}${"<p>x".repeat(150)}`,
    "few formatting tags, many paragraphs": `<p>${boldTags(40)}${"<p>x".repeat(3000)}`,
    "deep nesting": "<div>x".repeat(700),
    "deep nesting inside a template": `<template>${"<div>x".repeat(700)}</template>`,
    "deep nesting inside noscript": `<body><noscript>${"<div>x".repeat(700)}</noscript>`,
    "formatting left open by tables": Array.from({ length: 200 }, (_, i) => `<b a${i}><table><td></b></table>x`).join(""),
    "thousands of table rows": `<table>${"<tr>x".repeat(6000)}</table>`,
    "thousands of slots": "<slot>x</slot>".repeat(4000),
    "many tags with hundreds of attributes": `<p ${Array.from({ length: 900 }, (_, i) => `a${i}`).join(" ")}>x</p>`.repeat(300),
    // Removing a tag that holds very many children takes time that grows with their square.
    "a removed tag with thousands of children": `<main>${"x<br>".repeat(12000)}</main>`,
    "a removed tag with thousands of comments": `<main>x${"<!--c-->".repeat(12000)}</main>`,
    "removed tags with thousands of children each": `<main>${"x<br>".repeat(1500)}</main>`.repeat(12),
    "one tag with thousands of attributes": `<p ${Array.from({ length: 12000 }, (_, i) => `a${i}`).join(" ")}>x</p>`,
  };
  // Far above what a refusal takes, far below what cleaning these takes.
  const LIMIT_MS = 400;
  const timed = (run) => {
    const start = performance.now();
    const result = run();
    const ms = performance.now() - start;
    assert.ok(ms < LIMIT_MS, `took ${Math.round(ms)}ms`);
    return result;
  };

  for (const [name, markup] of Object.entries(COSTLY)) {
    it(`plain text: ${name}`, () => {
      const text = timed(() => stripHtmlToText(markup));
      assert.ok(!/[<>]/.test(text), "no tag may survive");
      assert.equal(stripHtmlToText(text), text, "a second pass changes nothing");
    });

    it(`rich text: ${name}`, () => {
      const html = timed(() => sanitizeRichText(markup));
      assert.ok(!/[<>]/.test(html), "shown as plain text");
      assert.match(html, /x/, "the words are kept");
    });

    it(`SVG: ${name}`, () => {
      timed(() => assert.throws(() => sanitizeSvg(markup), MarkupTooComplexError));
    });
  }

  it("plain text: a second pass changes nothing, whatever the characters", () => {
    for (const words of ["a\r\nb", "a\rb", "a\0b", "\n  a", "  a  ", "a\fb", "&lt;b&gt; & c", "\0\fa", "\t\0\fa"]) {
      for (const markup of ["<div>".repeat(60) + words, words + "<div>".repeat(5000)]) {
        const once = stripHtmlToText(markup);
        assert.equal(stripHtmlToText(once), once, `not stable for ${JSON.stringify(words)}`);
      }
    }
  });

  it("rich text shown as plain text cannot carry markup", () => {
    const deep = "<div>".repeat(700);
    const html = sanitizeRichText(
      `${deep}Fish &amp; chips <<b>img src=x onerror=alert(1)</b>> <img src=x onerror="a>b"> &lt;script&gt;`,
    );
    assert.ok(!/[<>"]/.test(html));
    assert.match(html, /Fish &amp; chips/, "an entity still shows as the character it stands for");
    assert.match(html, /&lt;script&gt;/);
  });

  it("rich text shown as plain text keeps words of separate paragraphs apart", () => {
    const html = sanitizeRichText(`<p>One</p><p>two<br>three <strong>fo</strong>ur</p>${"<div>".repeat(700)}`);
    assert.equal(html.trim(), "One two three four");
  });

  it("shows rich text of any size quickly once it is over the limit", () => {
    timed(() => sanitizeRichText("<".repeat(2_000_000)));
    timed(() => sanitizeRichText(`<p>${"word ".repeat(400_000)}</p>`));
  });

  it("formats rich text up to 200,000 characters and shows longer text as plain words", () => {
    const wrap = (length) => `<p>${"a".repeat(length - 7)}</p>`;
    assert.equal(sanitizeRichText(wrap(200_000)), wrap(200_000));
    assert.equal(sanitizeRichText(wrap(200_001)).trim(), "a".repeat(199_994));
  });

  it("keeps a paragraph with thousands of line breaks", () => {
    const poem = `<p>${"line<br>".repeat(5000)}</p>`;
    assert.equal(sanitizeRichText(poem), poem);
  });

  it("keeps the text formatting of imported content with many unusual tags", () => {
    const imported = "<p><strong>a</strong> <s>b</s> <code>c</code> x<sup>2</sup></p><blockquote><p>d</p></blockquote><hr>".repeat(400);
    assert.equal((sanitizeRichText(`<div>${imported}</div>`).match(/<strong>/g) || []).length, 400);
  });

  it("keeps a drawing with thousands of shapes in one group", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><g>${'<path d="M0 0L1 1"></path>'.repeat(20000)}</g></svg>`;
    assert.equal((sanitizeSvg(svg).match(/<path/g) || []).length, 20000);
  });

  // Inside <svg>, <html> is an unknown drawing tag, not the page's own.
  it("refuses an SVG that hides thousands of children in an <html> tag", () => {
    const svg = `<svg><html>${"<path/>".repeat(10000)}</html></svg>`;
    timed(() => assert.throws(() => sanitizeSvg(svg), MarkupTooComplexError));
  });

  it("keeps thousands of shapes inside a link, a switch or a marker", () => {
    for (const tag of ["a", "switch", "marker"]) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg"><${tag}>${"<path></path>".repeat(10000)}</${tag}></svg>`;
      assert.equal((sanitizeSvg(svg).match(/<path/g) || []).length, 10000, tag);
    }
  });

  it("strips a value whose only content is a frameset", () => {
    assert.equal(stripHtmlToText("<frameset>"), "");
    assert.equal(stripHtmlToText("<frameset><frame></frameset>x"), "");
  });

  it("keeps the formatting of a very long ordinary article", () => {
    const article = '<h2>Title</h2><p>Some <strong>bold</strong> and <a href="/about">link</a> text</p><ul><li><p>One</p></li></ul>'.repeat(1500);
    assert.ok(article.length > 150_000 && article.length < 200_000);
    assert.equal(sanitizeRichText(article, { allowHeadings: true }), article);
  });

  it("keeps lists nested ten levels deep", () => {
    const list = `${"<ul><li><p>Item</p>".repeat(10)}${"</li></ul>".repeat(10)}`;
    assert.equal(sanitizeRichText(list), list);
  });

  it("keeps a large, layered drawing", () => {
    const shape = '<path d="M0 0L10 10" fill="#123456" stroke="#000000" stroke-width="2"></path>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${"<g>".repeat(25)}${"</g>".repeat(25)}${`<g>${shape}</g>`.repeat(8000)}</svg>`;
    assert.equal((sanitizeSvg(svg).match(/<path/g) || []).length, 8000);
  });
});

// ============================================================================
// Many large texts in one widget
// ============================================================================

describe("many large rich texts in one widget", () => {
  const article = '<p>Some <strong>bold</strong> and <a href="/about">link</a> text</p>'.repeat(700);
  const schema = {
    settings: [{ id: "intro", type: "richtext" }],
    blocks: [{ type: "item", settings: [{ id: "text", type: "richtext" }] }],
  };
  const widget = (texts) => ({
    settings: { intro: "<p>Intro</p>" },
    blocks: Object.fromEntries(texts.map((text, i) => [`b${i}`, { type: "item", settings: { text } }])),
  });

  // jsdom's documents are only freed once the event loop turns, so without a pause
  // they pile up until the process runs out of memory, and nobody else is served.
  it("lets other work run between them", async () => {
    let turns = 0;
    let running = true;
    const count = () => {
      turns++;
      if (running) setImmediate(count);
    };
    setImmediate(count);
    try {
      await sanitizeWidgetData(widget(Array(20).fill(article)), schema);
    } finally {
      running = false;
    }
    assert.ok(turns >= 3, `the event loop turned ${turns} times`);
  });

  it("cleans every one of them", async () => {
    const data = widget(Array.from({ length: 12 }, (_, i) => `<p>${i}</p>${article}<script>x</script>`));
    await sanitizeWidgetData(data, schema);
    Object.values(data.blocks).forEach((block, i) => {
      assert.equal(block.settings.text, `<p>${i}</p>${article}`);
    });
  });
});

// ============================================================================
// plain-text sanitizing is applied twice (route validator + controller)
// ============================================================================

describe("plain-text sanitizing — one helper on both layers", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

  // Every plain-text field is sanitized by the express-validator chain on the route AND
  // again in the controller. That is only safe while both use the same idempotent helper,
  // so a re-serialising one must not come back.
  const sources = [
    "../routes/media.js",
    "../routes/menus.js",
    "../routes/pages.js",
    "../routes/projects.js",
    "../controllers/mediaController.js",
    "../controllers/menuController.js",
    "../controllers/pageController.js",
    "../controllers/projectController.js",
    "../services/collectionService.js",
    "../services/sanitizationService.js",
  ];

  it("uses stripHtmlToText everywhere and never a re-serialising sanitizer", () => {
    for (const source of sources) {
      const code = read(source);
      assert.ok(!code.includes("stripHtmlTags"), `${source} still references stripHtmlTags`);
    }
  });

  it("route and controller passes together leave a value untouched", () => {
    // What the media metadata path does: customSanitizer on the route, then the controller.
    const throughBothLayers = (value) => stripHtmlToText(stripHtmlToText(value));
    for (const value of ["Use &lt;b&gt; for bold", "https://example.com/?a=1&copy=2", "Salt & pepper"]) {
      assert.equal(throughBothLayers(value), stripHtmlToText(value));
    }
    assert.equal(throughBothLayers("Use &lt;b&gt; for bold"), "Use &lt;b&gt; for bold");
  });
});

// ============================================================================
// What a CSS variable may hold (@widgetizer/core/cssVariables)
// ============================================================================

describe("cssVariableValue", () => {
  it("strips what could close the <style> tag or the rule", () => {
    assert.equal(cssVariableValue("</style><script>alert(1)</script>"), "/stylescriptalert(1)/script");
    assert.equal(cssVariableValue("} .evil { display: none"), " .evil  display: none");
  });

  it("strips the semicolon that would start another declaration", () => {
    assert.equal(
      cssVariableValue("Inter; background:url(https://example.com/seen.png)"),
      "Inter background:url(https://example.com/seen.png)",
    );
  });

  it("strips control characters, a newline included", () => {
    assert.equal(cssVariableValue("red\n\u0000\tblue\u007f"), "redblue");
  });

  it("leaves real values as they are", () => {
    assert.equal(cssVariableValue("#DE1877"), "#DE1877");
    assert.equal(cssVariableValue('"Inter", sans-serif'), '"Inter", sans-serif');
    assert.equal(cssVariableValue("16px"), "16px");
    assert.equal(cssVariableValue(600), "600");
  });

  // CSS reads on past the `;` while one of these is open, so the value would
  // take the declarations written after it.
  it("is undefined for a value that leaves a comment, string or bracket open", () => {
    for (const value of ["hello /*", 'it"s', "it's", "calc(1px", "[x", "a ) b", "a ] b", "(a]", "hello\\", 'a "b\\"']) {
      assert.equal(cssVariableValue(value), undefined, JSON.stringify(value));
    }
  });

  it("judges what is left once the breaking characters are stripped", () => {
    assert.equal(cssVariableValue("calc(1px;)"), "calc(1px)");
    assert.equal(cssVariableValue("a { b"), "a  b");
    assert.equal(cssVariableValue("calc(1px {"), undefined);
  });

  // Up to its `)`, an unquoted `url(` is one address to CSS: a quote or `/*` in it
  // opens nothing, and one holding a quote, a `(`, a space or a backslash is broken
  // and reads on to the next `)` wherever it is.
  it("reads an unquoted url( the way CSS does", () => {
    for (const value of ["url(/img/a.png)", "url(/img/*/a.png)", "url(  /a.png  )", "url()", 'url("a(b.png")', "url( 'a.png' )"]) {
      assert.equal(cssVariableValue(value), value, JSON.stringify(value));
    }
    for (const value of ["url(x') ')", "URL(x') ')", "url( x\"y) \")", "url(x/*) ' */)", "url(x/*) (( */)", 'url(a" ) /* ")', "url(a b)", "url(a(b)", "url(x\\)", "url(/a.png"]) {
      assert.equal(cssVariableValue(value), undefined, JSON.stringify(value));
    }
  });

  it("stays fast on a url( with a very long run of spaces", () => {
    const start = performance.now();
    assert.equal(cssVariableValue(`url(a${" ".repeat(100_000)}b)`), undefined);
    assert.equal(cssVariableValue(`url(${" ".repeat(100_000)})`), `url(${" ".repeat(100_000)})`);
    assert.ok(performance.now() - start < 1000);
  });

  it("tells url( from a longer name that ends in url", () => {
    assert.equal(cssVariableValue("xurl(x') ')"), "xurl(x') ')");
    assert.equal(cssVariableValue("-url(a)"), "-url(a)");
  });

  // `#url` and `@url` are names of their own, so the `(` after them is a bracket
  // and a `/*` inside it opens a comment.
  it("reads the ( after #url or @url as a bracket", () => {
    for (const value of ["#url(/*)", "@url(/*)", "1url(/*)"]) {
      assert.equal(cssVariableValue(value), undefined, JSON.stringify(value));
    }
    assert.equal(cssVariableValue("#url(/a.png)"), "#url(/a.png)");
  });

  // Browsers disagree on whether a non-ASCII character continues a name, so
  // `url(` straight after one is the function to some and a bracket to others.
  it("is undefined for url( straight after a non-ASCII character", () => {
    for (const value of ["\u00a0url(x') ')", "\u00e9url(/a.png)"]) {
      assert.equal(cssVariableValue(value), undefined, JSON.stringify(value));
    }
    assert.equal(cssVariableValue("caf\u00e9 url(/a.png)"), "caf\u00e9 url(/a.png)");
    assert.equal(cssVariableValue('"Noto Sans \u00e9", sans-serif'), '"Noto Sans \u00e9", sans-serif');
  });

  // A no-break space is an ordinary character to CSS, though JavaScript's `\s` takes it.
  it("takes only the space as whitespace in a url(", () => {
    assert.equal(cssVariableValue('url(\u00a0"x) /*")'), undefined);
    assert.equal(cssVariableValue("url(/images/a\u00a0b.png)"), "url(/images/a\u00a0b.png)");
    assert.equal(cssVariableValue("URL(/a.png)"), "URL(/a.png)");
    assert.equal(cssVariableValue("a url("), undefined);
  });

  // An escape there could spell `url(` another way (`u\72l(`), or hide a bracket.
  it("is undefined for a backslash outside a quoted string, and keeps one inside", () => {
    for (const value of ["u\\72l(x') ')", "a\\(b", "\\31 px"]) {
      assert.equal(cssVariableValue(value), undefined, JSON.stringify(value));
    }
    assert.equal(cssVariableValue('"a\\"b"'), '"a\\"b"');
    assert.equal(cssVariableValue('"x\\\\"'), '"x\\\\"');
  });

  it("keeps a value that closes everything it opens", () => {
    for (const value of [
      "calc(100% - (2rem + 1px))",
      'url("a(b.png")',
      "'single' \"double\"",
      '"a /* not a comment"',
      "/* a ( note ' */ 12px",
      '"a\\"b"',
      "[x] (y)",
      "a */ b",
    ]) {
      assert.equal(cssVariableValue(value), value, JSON.stringify(value));
    }
  });
});

describe("hasCssValueBreaker", () => {
  it("finds each character that could end a declaration, every time it is asked", () => {
    for (const text of ["a;b", "a{b", "a}b", "a<b", "a>b", "a\nb", "a\u0000b"]) {
      assert.equal(hasCssValueBreaker(text), true, JSON.stringify(text));
      assert.equal(hasCssValueBreaker(text), true, `${JSON.stringify(text)} asked again`);
    }
  });

  it("finds a value that leaves a comment, string or bracket open, or ends in a backslash", () => {
    for (const text of ["hello /*", 'it"s', "it's", "calc(1px", "[x", "a ) b", "a ] b", "hello\\", "url(x') ')", "a\\(b"]) {
      assert.equal(hasCssValueBreaker(text), true, JSON.stringify(text));
    }
  });

  it("passes real values and non-strings", () => {
    for (const value of ["#DE1877", '"Inter", sans-serif', "16px", "calc(100% - 2rem)", 42, null]) {
      assert.equal(hasCssValueBreaker(value), false, JSON.stringify(value));
    }
  });
});

describe("isCssVariableName", () => {
  it("takes a group and an id made of letters, digits, _ and -", () => {
    assert.equal(isCssVariableName("typography", "heading_font"), true);
    assert.equal(isCssVariableName("colors", "accent-2"), true);
  });

  it("refuses anything that could leave the name", () => {
    assert.equal(isCssVariableName("colors", "x: red; background"), false);
    assert.equal(isCssVariableName("colors}", "x"), false);
    assert.equal(isCssVariableName("colors", ""), false);
    assert.equal(isCssVariableName("colors", undefined), false);
  });
});

// ============================================================================
// sanitizeThemeSettings
// ============================================================================

describe("sanitizeThemeSettings", () => {
  // Helper to build a minimal theme data structure
  function makeTheme(category, items) {
    return { settings: { global: { [category]: items } } };
  }

  // --- Color validation ---

  describe("color validation", () => {
    it("passes valid 6-digit hex color", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: "#DE1877" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.colors[0].value, "#DE1877");
    });

    it("passes valid 8-digit hex color (with alpha)", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: "#DE1877FF" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.colors[0].value, "#DE1877FF");
    });

    it("rejects non-hex string — falls back to default", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: "red" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.colors[0].value, "#ffffff");
    });

    it("rejects HTML injection — falls back to default", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: '#<script>alert(1)</script>' },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.colors[0].value, "#ffffff");
    });

    it("rejects non-string value — falls back to default", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: 12345 },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.colors[0].value, "#ffffff");
    });
  });

  // --- Number / Range validation ---

  describe("number and range validation", () => {
    it("passes valid number", () => {
      const theme = makeTheme("layout", [
        { type: "range", id: "spacing", min: 0, max: 100, default: 16, value: 24 },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, 24);
    });

    it("clamps to min", () => {
      const theme = makeTheme("layout", [
        { type: "range", id: "spacing", min: 0, max: 100, default: 16, value: -5 },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, 0);
    });

    it("clamps to max", () => {
      const theme = makeTheme("layout", [
        { type: "range", id: "spacing", min: 0, max: 100, default: 16, value: 999 },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, 100);
    });

    it("rejects non-numeric string — falls back to default", () => {
      const theme = makeTheme("layout", [
        { type: "number", id: "cols", min: 1, max: 12, default: 3, value: "abc" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, 3);
    });

    it("coerces numeric string to number", () => {
      const theme = makeTheme("layout", [
        { type: "range", id: "spacing", min: 0, max: 100, default: 16, value: "50" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, 50);
    });
  });

  // --- Checkbox validation ---

  describe("checkbox validation", () => {
    it("passes true", () => {
      const theme = makeTheme("privacy", [
        { type: "checkbox", id: "bunny", default: false, value: true },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.privacy[0].value, true);
    });

    it("passes false", () => {
      const theme = makeTheme("privacy", [
        { type: "checkbox", id: "bunny", default: true, value: false },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.privacy[0].value, false);
    });

    it("rejects non-boolean — falls back to default", () => {
      const theme = makeTheme("privacy", [
        { type: "checkbox", id: "bunny", default: false, value: "yes" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.privacy[0].value, false);
    });
  });

  // --- Select / Radio validation ---

  describe("select and radio validation", () => {
    it("passes valid option", () => {
      const theme = makeTheme("layout", [
        {
          type: "select",
          id: "style",
          default: "rounded",
          options: [{ label: "Rounded", value: "rounded" }, { label: "Sharp", value: "sharp" }],
          value: "sharp",
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, "sharp");
    });

    it("rejects value not in options — falls back to default", () => {
      const theme = makeTheme("layout", [
        {
          type: "select",
          id: "style",
          default: "rounded",
          options: [{ label: "Rounded", value: "rounded" }, { label: "Sharp", value: "sharp" }],
          value: '<script>alert(1)</script>',
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, "rounded");
    });

    it("radio: rejects invalid value — falls back to default", () => {
      const theme = makeTheme("layout", [
        {
          type: "radio",
          id: "alignment",
          default: "left",
          options: [{ label: "Left", value: "left" }, { label: "Center", value: "center" }],
          value: "hacked",
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.layout[0].value, "left");
    });
  });

  // --- Font picker validation ---

  describe("font_picker validation", () => {
    it("passes valid font picker value", () => {
      const theme = makeTheme("typography", [
        {
          type: "font_picker",
          id: "heading_font",
          default: { stack: '"Inter", sans-serif', weight: 400 },
          value: { stack: '"Fraunces", serif', weight: 600 },
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.deepEqual(result.data.settings.global.typography[0].value, {
        stack: '"Fraunces", serif',
        weight: 600,
      });
    });

    // A font setting holds a font from the list, with a weight that font has.
    // Anything else is not cleaned up into one: it falls back to the default.
    const fontDefault = { stack: '"Inter", sans-serif', weight: 400 };
    const fontValue = (value) =>
      sanitizeThemeSettings(
        makeTheme("typography", [{ type: "font_picker", id: "heading_font", label: "Heading font", default: fontDefault, value }]),
      );

    it("resets a stack that carries extra CSS after a real font", () => {
      const result = fontValue({ stack: "Inter; background:url(https://example.com/seen.png)", weight: 600 });
      assert.deepEqual(result.data.settings.global.typography[0].value, fontDefault);
      assert.equal(result.warnings.length, 1);
    });

    it("resets a stack that is not in the font list, markup included", () => {
      for (const stack of ['</style><script>alert(1)</script>', '"My Own Font", serif', '"Inter",sans-serif']) {
        const result = fontValue({ stack, weight: 400 });
        assert.deepEqual(result.data.settings.global.typography[0].value, fontDefault, stack);
      }
    });

    it("resets a weight the font does not offer", () => {
      const result = fontValue({ stack: '"Abel", sans-serif', weight: 700 });
      assert.deepEqual(result.data.settings.global.typography[0].value, fontDefault);
    });

    it("keeps every font in the list at each of its weights", async () => {
      const fonts = JSON.parse(readFileSync(new URL("../../../core/src/config/fonts.json", import.meta.url), "utf8"));
      for (const font of [...fonts.system, ...fonts.google]) {
        for (const weight of font.availableWeights) {
          const value = { stack: font.stack, weight };
          assert.deepEqual(fontValue(value).data.settings.global.typography[0].value, value, font.name);
        }
      }
    });

    it("rejects missing stack — falls back to default", () => {
      const theme = makeTheme("typography", [
        {
          type: "font_picker",
          id: "heading_font",
          default: { stack: '"Inter", sans-serif', weight: 400 },
          value: { weight: 600 },
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.deepEqual(result.data.settings.global.typography[0].value, {
        stack: '"Inter", sans-serif',
        weight: 400,
      });
    });

    it("rejects non-numeric weight — falls back to default", () => {
      const theme = makeTheme("typography", [
        {
          type: "font_picker",
          id: "heading_font",
          default: { stack: '"Inter", sans-serif', weight: 400 },
          value: { stack: '"Fraunces", serif', weight: "bold" },
        },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.deepEqual(result.data.settings.global.typography[0].value, {
        stack: '"Inter", sans-serif',
        weight: 400,
      });
    });
  });

  // --- Text/textarea with outputAsCssVar ---

  describe("text with outputAsCssVar", () => {
    it("passes plain text through", () => {
      const theme = makeTheme("custom", [
        { type: "text", id: "val", default: "", outputAsCssVar: true, value: "16px" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.data.settings.global.custom[0].value, "16px");
    });

    // As a CSS variable the text is one declaration's value. Text that could end
    // the declaration is refused whole, not trimmed into something else.
    for (const [what, value] of [
      ["a semicolon", "16px; background: url(https://example.com/seen.png)"],
      ["a style tag breakout", "</style><script>alert(1)</script>"],
      ["braces", "red } body { display: none"],
      ["a newline", "16px\ncolor: red"],
    ]) {
      it(`resets CSS variable text holding ${what} to the default`, () => {
        for (const type of ["text", "textarea"]) {
          const theme = makeTheme("custom", [{ type, id: "val", label: "Val", default: "12px", outputAsCssVar: true, value }]);
          const result = sanitizeThemeSettings(theme);
          assert.equal(result.data.settings.global.custom[0].value, "12px", type);
          assert.equal(result.warnings.length, 1, type);
        }
      });
    }

    it("text without outputAsCssVar is left as-is", () => {
      const theme = makeTheme("custom", [
        { type: "text", id: "val", default: "", value: '<script>alert(1)</script>' },
      ]);
      const result = sanitizeThemeSettings(theme);
      // Left for LiquidJS autoescape to handle at render time
      assert.equal(result.data.settings.global.custom[0].value, '<script>alert(1)</script>');
    });
  });

  // --- Full theme data walkthrough ---

  describe("full theme data", () => {
    it("sanitizes a realistic theme structure without mutating input", () => {
      const original = {
        name: "Test Theme",
        version: "1.0.0",
        settings: {
          global: {
            colors: [
              { type: "header", id: "h1", label: "Colors" },
              { type: "color", id: "bg", default: "#ffffff", outputAsCssVar: true, value: "#DE1877" },
              { type: "color", id: "bad", default: "#000000", outputAsCssVar: true, value: "not-a-color" },
            ],
            typography: [
              {
                type: "font_picker",
                id: "body_font",
                default: { stack: '"Inter", sans-serif', weight: 400 },
                value: { stack: '"Fraunces", serif', weight: 600 },
              },
            ],
            advanced: [
              { type: "code", id: "custom_css", default: "", value: "body { color: red; }" },
            ],
          },
        },
      };

      const result = sanitizeThemeSettings(original);

      // Does not mutate original
      assert.equal(original.settings.global.colors[2].value, "not-a-color");

      // Preserves valid color
      assert.equal(result.data.settings.global.colors[1].value, "#DE1877");
      // Invalid color falls back to default
      assert.equal(result.data.settings.global.colors[2].value, "#000000");
      // Font picker preserved
      assert.deepEqual(result.data.settings.global.typography[0].value, {
        stack: '"Fraunces", serif',
        weight: 600,
      });
      // Code left raw
      assert.equal(result.data.settings.global.advanced[0].value, "body { color: red; }");
      // Non-settings fields preserved
      assert.equal(result.data.name, "Test Theme");
      assert.equal(result.data.version, "1.0.0");
      // Warnings reported for invalid color
      assert.ok(result.warnings.length > 0);
    });

    it("handles missing settings.global gracefully", () => {
      const theme = { name: "Empty" };
      const result = sanitizeThemeSettings(theme);
      assert.deepEqual(result.data, { name: "Empty" });
      assert.deepEqual(result.warnings, []);
    });

    it("handles null input", () => {
      const result = sanitizeThemeSettings(null);
      assert.equal(result.data, null);
      assert.deepEqual(result.warnings, []);
    });

    it("skips header type items", () => {
      const theme = makeTheme("colors", [
        { type: "header", id: "h1", label: "Colors" },
      ]);
      const result = sanitizeThemeSettings(theme);
      // Header items don't have value, should not throw
      assert.equal(result.data.settings.global.colors[0].type, "header");
    });

    it("skips items without value", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff" },
      ]);
      const result = sanitizeThemeSettings(theme);
      // No value set — should remain undefined
      assert.equal(result.data.settings.global.colors[0].value, undefined);
    });

    it("returns warnings for corrected values", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", label: "Background", default: "#ffffff", value: "<script>alert(1)</script>" },
        { type: "color", id: "fg", label: "Text", default: "#000000", value: "#DE1877" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /Background/);
    });

    it("returns empty warnings when all values are valid", () => {
      const theme = makeTheme("colors", [
        { type: "color", id: "bg", default: "#ffffff", value: "#DE1877" },
      ]);
      const result = sanitizeThemeSettings(theme);
      assert.deepEqual(result.warnings, []);
    });
  });
});
