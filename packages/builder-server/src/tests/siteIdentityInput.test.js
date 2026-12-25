/**
 * Reading the business details a request sends: what is cleaned, and what is
 * refused before any cleaning.
 *
 * Run with: node --test packages/builder-server/src/tests/siteIdentityInput.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import DOMPurify from "isomorphic-dompurify";
import { readSiteIdentity } from "../services/siteIdentityInput.js";

/** Run fn and count the pieces of text and markup DOMPurify goes through meanwhile. */
function countCleaned(fn) {
  let cleaned = 0;
  const count = () => {
    cleaned++;
  };
  DOMPurify.addHook("beforeSanitizeElements", count);
  try {
    return { result: fn(), cleaned };
  } finally {
    DOMPurify.removeHook("beforeSanitizeElements");
  }
}

describe("readSiteIdentity", () => {
  it("strips tags from the text a person typed", () => {
    const { result, cleaned } = countCleaned(() =>
      readSiteIdentity({
        priceRange: "<b>€€</b>",
        text: { publicName: "Crumbs & <i>Co</i>" },
        locations: [{ streetAddress: "<b>1 High St</b>", text: { label: "<u>Main</u>" } }],
      }),
    );
    assert.deepEqual(result, {
      value: {
        priceRange: "€€",
        text: { publicName: "Crumbs & Co" },
        locations: [{ streetAddress: "1 High St", text: { label: "Main" } }],
      },
      errors: [],
    });
    assert.ok(cleaned > 0);
  });

  it("refuses too many locations without cleaning them", () => {
    const locations = Array.from({ length: 21 }, () => ({ streetAddress: "<b>1 High St</b>" }));
    const { result, cleaned } = countCleaned(() => readSiteIdentity({ locations }));
    assert.deepEqual(result, { value: {}, errors: [{ field: "locations", code: "tooMany" }] });
    assert.equal(cleaned, 0);
  });

  it("refuses text far over its limit without cleaning it", () => {
    const long = `P${"<p>".repeat(5000)}`;
    const { result, cleaned } = countCleaned(() =>
      readSiteIdentity({
        priceRange: long,
        text: { publicName: long, description: long },
        locations: [{ streetAddress: long, text: { label: long } }],
      }),
    );
    assert.deepEqual(result.value, {});
    assert.deepEqual(
      result.errors.map((e) => `${e.field} ${e.code}`).sort(),
      [
        "locations.0.streetAddress tooLong",
        "locations.0.text.label tooLong",
        "priceRange tooLong",
        "text.description tooLong",
        "text.publicName tooLong",
      ],
    );
    assert.equal(cleaned, 0);
  });
});
