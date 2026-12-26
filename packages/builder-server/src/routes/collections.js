import express from "express";
import { body } from "express-validator";

import * as collectionController from "../controllers/collectionController.js";
import { resolveActiveProject } from "../middleware/resolveActiveProject.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { editorJsonParser } from "../middleware/jsonParser.js";
import { slugParam, slugList, slugsToDelete } from "../middleware/slugValidators.js";

const router = express.Router();
router.use(editorJsonParser);
router.use(resolveActiveProject);

// Schema endpoints
router.get("/schemas", collectionController.getCollectionSchemas);
router.get(
  "/schema/:collectionType",
  [slugParam("collectionType")],
  validateRequest,
  collectionController.getCollectionSchema,
);

// Item CRUD endpoints
router.get("/:collectionType", [slugParam("collectionType")], validateRequest, collectionController.getAllItems);
router.get(
  "/:collectionType/:itemSlug",
  [slugParam("collectionType"), slugParam("itemSlug")],
  validateRequest,
  collectionController.getItem,
);
router.post(
  "/:collectionType",
  [slugParam("collectionType"), body("settings").isObject().withMessage("settings must be an object.")],
  validateRequest,
  collectionController.createItem,
);
router.put(
  "/:collectionType/:itemSlug",
  [
    slugParam("collectionType"),
    slugParam("itemSlug"),
    body("settings").isObject().withMessage("settings must be an object."),
  ],
  validateRequest,
  collectionController.updateItem,
);
router.delete(
  "/:collectionType/:itemSlug",
  [slugParam("collectionType"), slugParam("itemSlug")],
  validateRequest,
  collectionController.deleteItem,
);
router.post(
  "/:collectionType/bulk-delete",
  [slugParam("collectionType")],
  validateRequest,
  slugsToDelete("itemSlugs"),
  collectionController.bulkDeleteItems,
);
router.post(
  "/:collectionType/:itemSlug/duplicate",
  [slugParam("collectionType"), slugParam("itemSlug")],
  validateRequest,
  collectionController.duplicateItem,
);
router.post(
  "/:collectionType/:itemSlug/discard-archived",
  [slugParam("collectionType"), slugParam("itemSlug")],
  validateRequest,
  collectionController.discardArchivedItem,
);
router.post(
  "/:collectionType/:itemSlug/translations",
  [
    slugParam("collectionType"),
    slugParam("itemSlug"),
    body("targetLanguage").isString().withMessage("A target language is required."),
  ],
  validateRequest,
  collectionController.createItemLanguageVersion,
);
router.post(
  "/:collectionType/reorder",
  [slugParam("collectionType")],
  validateRequest,
  slugList("order"),
  collectionController.reorderItems,
);

export default router;
