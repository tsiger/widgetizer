import express from "express";
import { WidgetizerError } from "@widgetizer/core/errors";

// Far above what the app writes: a menu at its deepest is about 65 levels, a page
// about 8. Code that walks content calls itself once per level, and an indented file
// grows with every level.
const MAX_NESTING = 100;

function isNestedTooDeeply(body) {
  let level = [body];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_NESTING) return true;
    const next = [];
    for (const container of level) {
      for (const value of Array.isArray(container) ? container : Object.values(container)) {
        if (value !== null && typeof value === "object") next.push(value);
      }
    }
    level = next;
  }
  return false;
}

function jsonParser(limit) {
  const parse = express.json({ limit });
  return (req, res, next) =>
    parse(req, res, (error) => {
      if (error) return next(error);
      if (req.body && typeof req.body === "object" && isNestedTooDeeply(req.body)) {
        return next(new WidgetizerError("This data is nested too deeply.", { code: "DATA_TOO_NESTED", statusCode: 400 }));
      }
      next();
    });
}

/** Standard JSON body parser for most API routes (2 MB). */
export const standardJsonParser = jsonParser("2mb");

/** Higher-limit JSON body parser for page content save (10 MB). */
export const editorJsonParser = jsonParser("10mb");
