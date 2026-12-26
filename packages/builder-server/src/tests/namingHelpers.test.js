/**
 * generateCopyName test suite: the names duplicated pages, menus, projects and
 * collection items get.
 *
 * Run with: node --test packages/builder-server/src/tests/namingHelpers.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateCopyName } from "../utils/namingHelpers.js";

describe("generateCopyName", () => {
  it("names the first copy (Copy), then counts up", () => {
    assert.equal(generateCopyName("About", ["About"]), "About (Copy)");
    assert.equal(generateCopyName("About", ["About", "About (Copy)"]), "About (Copy 2)");
    assert.equal(generateCopyName("About", ["About", "About (Copy)", "About (Copy 2)"]), "About (Copy 3)");
  });

  it("numbers a copy of a copy with the original's other copies", () => {
    assert.equal(generateCopyName("About (Copy)", ["About", "About (Copy)"]), "About (Copy 2)");
    assert.equal(generateCopyName("About (Copy 2)", ["About", "About (Copy)", "About (Copy 2)"]), "About (Copy 3)");
  });

  it("counts copies whose original is gone", () => {
    assert.equal(generateCopyName("About (Copy)", ["About (Copy)"]), "About (Copy 2)");
  });

  it("never repeats a name after a copy in the middle is deleted", () => {
    assert.equal(generateCopyName("About", ["About", "About (Copy)", "About (Copy 3)"]), "About (Copy 4)");
  });

  it("compares numbers as numbers", () => {
    assert.equal(generateCopyName("About", ["About", "About (Copy 9)", "About (Copy 10)"]), "About (Copy 11)");
  });

  it("ignores the copies of other names", () => {
    const existing = ["About", "About us (Copy 4)", "Not About (Copy 5)", "About (Copy 6) draft"];
    assert.equal(generateCopyName("About", existing), "About (Copy)");
  });

  it("reads special characters in a name as plain text", () => {
    for (const name of ["Why us?", "C++ (beginners)", "Price: $5.00", "[Draft] *new*", "Μπάνιο & χτένισμα"]) {
      assert.equal(generateCopyName(name, [name]), `${name} (Copy)`);
      assert.equal(generateCopyName(name, [name, `${name} (Copy)`]), `${name} (Copy 2)`);
    }
    assert.equal(generateCopyName("v1.0", ["v1.0", "v1x0 (Copy)"]), "v1.0 (Copy)");
  });

  it("tells upper and lower case apart unless asked not to", () => {
    const existing = ["About", "ABOUT (Copy)"];
    assert.equal(generateCopyName("About", existing), "About (Copy)");
    assert.equal(generateCopyName("About", existing, { caseInsensitive: true }), "About (Copy 2)");
    assert.equal(generateCopyName("ß", ["ss (Copy)"], { caseInsensitive: true }), "ß (Copy)");
  });

  it("takes only a whole copy ending off the name", () => {
    assert.equal(generateCopyName("About \t (Copy 2)", []), "About (Copy)");
    assert.equal(generateCopyName("About(Copy)", []), "About(Copy) (Copy)");
    assert.equal(generateCopyName("About (Copy) (Copy)", []), "About (Copy) (Copy)");
    assert.equal(generateCopyName("About (Copy x)", []), "About (Copy x) (Copy)");
  });

  it("stays fast on a name with a very long run of spaces", () => {
    const name = `a${" ".repeat(100_000)}b`;
    const start = performance.now();
    assert.equal(generateCopyName(name, [name]), `${name} (Copy)`);
    assert.ok(performance.now() - start < 1000);
  });
});
