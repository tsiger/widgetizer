import express from "express";
import { body, param } from "express-validator";
import * as projectController from "../controllers/projectController.js";
import { stripHtmlToText } from "../services/sanitizationService.js";
import { validateRequest } from "../middleware/validateRequest.js";

import { standardJsonParser } from "../middleware/jsonParser.js";
import { oneZipAtATime } from "../utils/zipSafety.js";

const router = express.Router();
router.use(standardJsonParser);

const booleanField = (field) =>
  body(field)
    .custom((value) => typeof value === "boolean")
    .withMessage(`${field} must be a boolean.`);

const optionalBooleanField = (field) =>
  body(field)
    .optional()
    .custom((value) => typeof value === "boolean")
    .withMessage(`${field} must be a boolean.`);

// GET /api/projects - Get all projects
router.get("/", projectController.getAllProjects);

// GET /api/projects/active - Get the active project
router.get("/active", projectController.getActiveProject);

// POST /api/projects - Create a new project
router.post(
  "/",
  [
    body("name").trim().customSanitizer(stripHtmlToText).notEmpty().withMessage("Project name is required.").isLength({ max: 200 }).withMessage(`Project name must be at most ${200} characters.`),
    body("description").trim().customSanitizer(stripHtmlToText).isLength({ max: 1000 }).withMessage(`Description must be at most ${1000} characters.`),
    body("siteUrl").optional().trim().customSanitizer(stripHtmlToText),
    body("theme").notEmpty().withMessage("A theme is required to create a project."),
    body("preset").optional().isString().trim(),
    optionalBooleanField("receiveThemeUpdates"),
  ],
  validateRequest,
  projectController.createProject,
);

// PUT /api/projects/active/:id - Set the active project
router.put(
  "/active/:id",
  [param("id").notEmpty().withMessage("Project ID is required.")],
  validateRequest,
  projectController.setActiveProject,
);

// PUT /api/projects/:id - Update a project
router.put(
  "/:id",
  [
    param("id").notEmpty().withMessage("Project ID is required."),
    body("name").trim().customSanitizer(stripHtmlToText).notEmpty().withMessage("Project name is required.").isLength({ max: 200 }).withMessage(`Project name must be at most ${200} characters.`),
    // Optional: an update that leaves the field out keeps the stored value.
    body("description").optional().trim().customSanitizer(stripHtmlToText).isLength({ max: 1000 }).withMessage(`Description must be at most ${1000} characters.`),
    body("siteUrl").optional().trim().customSanitizer(stripHtmlToText),
    optionalBooleanField("receiveThemeUpdates"),
  ],
  validateRequest,
  projectController.updateProject,
);

// DELETE /api/projects/:id - Delete a project
router.delete("/:id", [param("id").notEmpty().withMessage("Project ID is required.")], validateRequest, projectController.deleteProject);

// POST /api/projects/:id/duplicate - Duplicate a project
router.post(
  "/:id/duplicate",
  [param("id").notEmpty().withMessage("Project ID is required.")],
  validateRequest,
  projectController.duplicateProject,
);

// POST /api/projects/:projectId/export - Export project as ZIP
router.post(
  "/:projectId/export",
  [param("projectId").notEmpty().withMessage("Project ID is required.")],
  validateRequest,
  projectController.exportProject,
);

// POST /api/projects/import - Import project from ZIP
router.post("/import", projectController.handleImportUpload, oneZipAtATime(projectController.importProject));

// ============================================================================
// Theme Update Routes
// ============================================================================

// GET /api/projects/:id/theme-updates/status - Check for theme updates
router.get(
  "/:id/theme-updates/status",
  [param("id").notEmpty().withMessage("Project ID is required.")],
  validateRequest,
  projectController.getThemeUpdateStatus,
);

// PUT /api/projects/:id/theme-updates - Toggle theme updates preference
router.put(
  "/:id/theme-updates",
  [
    param("id").notEmpty().withMessage("Project ID is required."),
    booleanField("enabled"),
  ],
  validateRequest,
  projectController.toggleProjectThemeUpdates,
);

// POST /api/projects/:id/theme-updates/apply - Apply theme update
router.post(
  "/:id/theme-updates/apply",
  [param("id").notEmpty().withMessage("Project ID is required.")],
  validateRequest,
  projectController.applyProjectThemeUpdate,
);

export default router;
