import { body, param } from "express-validator";
import { isSafePathSegment } from "../utils/pathSecurity.js";

// Slugs and ids from a request become storage keys or folders (`pages/<slug>.json`,
// `themes/<id>`). Express decodes `%2F` in route params, which would otherwise let
// `..%2Ftheme` reach the project's own theme.json.

const SLUG_PATTERN = /^[a-z0-9-]+$/;

const slugMessage = (name) => `${name} must contain lowercase letters, numbers, and hyphens only.`;
const segmentMessage = (name) => `${name} must be a single name, without slashes.`;

/** Collection slugs and types: the strict form the app generates. */
export const slugParam = (name) => param(name).matches(SLUG_PATTERN).withMessage(slugMessage(name));

/**
 * Page and menu slugs and theme ids: any single name. Pages and menus a theme
 * ships keep their file names (a third-party `About_Us.json` included), and
 * uploaded themes install under their zip's folder name, so the strict form would
 * lock those out. Containment is what matters: no separator, `.` or `..`.
 */
export const segmentParam = (name) => param(name).custom(isSafePathSegment).withMessage(segmentMessage(name));

/** The most entries one request may delete: each is looked up on its own. */
const MAX_DELETED = 10_000;

/**
 * A list in the body whose every entry passes `test`. Checked here in one go:
 * express-validator's `field.*` compares every entry's path with all the others, and
 * its errors send the whole list back.
 */
const listBody =
  (name, { test, message, min = 0, max = Infinity }) =>
  (req, res, next) => {
    const list = req.body?.[name];
    const problem =
      !Array.isArray(list) || list.length < min
        ? `${name} must be a list${min ? " with at least one entry" : ""}.`
        : list.length > max
          ? `${name} must have at most ${max.toLocaleString("en")} entries.`
          : !list.every(test) && message;
    if (!problem) return next();
    res.status(400).json({ errors: [{ type: "field", msg: problem, path: name, location: "body" }] });
  };

const isSlug = (value) => typeof value === "string" && SLUG_PATTERN.test(value);

/** Collection items to delete. */
export const slugsToDelete = (name) =>
  listBody(name, { test: isSlug, message: slugMessage(name), min: 1, max: MAX_DELETED });

/** Every item of a collection, in order: no maximum, since the whole order is sent. */
export const slugList = (name) => listBody(name, { test: isSlug, message: slugMessage(name) });

/** Pages to delete. */
export const segmentsToDelete = (name) =>
  listBody(name, { test: (value) => isSafePathSegment(value), message: segmentMessage(name), min: 1, max: MAX_DELETED });

export const segmentBody = (name) => body(name).custom(isSafePathSegment).withMessage(segmentMessage(name));
