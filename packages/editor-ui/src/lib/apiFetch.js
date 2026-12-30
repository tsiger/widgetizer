import { API_URL } from "./config";
import { getActiveProjectId } from "./activeProjectId";
import { getApiBase } from "./apiBase";
import { notifyMutationSuccess } from "./mutationEvents";
import { getSiteGeneration, SITE_GENERATION_HEADER } from "./siteGeneration";
import { hookHeaders, observeHookResponse } from "./requestHooks";

const NON_MUTATING_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class ApiError extends Error {
  constructor(message, { status = 0, statusText = "", code, data } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.statusText = statusText;
    this.code = code;
    this.data = data ?? null;
    this.response = {
      status,
      data: this.data,
    };
  }
}

export async function apiFetch(path, options = {}) {
  const url = API_URL(path);
  // Taken before anything is awaited: it belongs to the content this call was made with.
  const generation = getSiteGeneration();
  const headers = { ...(await hookHeaders()), ...options.headers };

  const projectId = getActiveProjectId();
  if (projectId) {
    headers["X-Project-Id"] = projectId;
  }
  if (generation != null) headers[SITE_GENERATION_HEADER] = generation;

  const response = await fetch(url, { ...options, headers });

  const method = (options.method || "GET").toUpperCase();
  observeHookResponse({ status: response.status, getHeader: (name) => response.headers.get(name), method, path });
  // A followed redirect (e.g. an intermediary bouncing to a login page) lands
  // on a 200 response that is not the mutation endpoint succeeding, so it must
  // not be announced as one.
  if (response.ok && !response.redirected && !NON_MUTATING_METHODS.has(method)) {
    // Announced as passed in (apiBase included for editor calls). Filtering is
    // the subscriber's job — read-shaped POSTs (preview render, export,
    // media refresh-usage) are still announced here.
    notifyMutationSuccess({ method, path });
  }

  return response;
}

export function isApiError(error) {
  return error instanceof ApiError || error?.name === "ApiError";
}

/**
 * The message the server's reply carried (`message` or `error`), or null when
 * the failure had none (a network error, an empty or non-JSON body). Lets a
 * caller show the route's own wording and fall back to its generic text.
 */
export function serverErrorMessage(error) {
  if (!isApiError(error)) return null;
  const message = error.data?.message || error.data?.error;
  return typeof message === "string" && message.trim() ? message : null;
}

export function rethrowQueryError(error, fallbackMessage) {
  if (isApiError(error)) {
    throw error;
  }

  throw new Error(fallbackMessage);
}

async function readResponseBody(response) {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function getErrorMessage(data, fallbackMessage) {
  if (Array.isArray(data?.errors) && data.errors.length > 0) {
    return data.errors.map((entry) => entry?.msg || entry?.message || fallbackMessage).join("; ");
  }

  if (typeof data === "string" && data.trim()) {
    return data;
  }

  if (data?.message) {
    return data.message;
  }

  if (data?.error) {
    return data.error;
  }

  return fallbackMessage;
}

export async function throwApiError(response, fallbackMessage = "Request failed") {
  const data = await readResponseBody(response);
  throw new ApiError(getErrorMessage(data, fallbackMessage), {
    status: response.status,
    statusText: response.statusText,
    code: data?.code,
    data,
  });
}

const REPLY_SHAPES = {
  array: (data) => Array.isArray(data),
  object: (data) => data !== null && typeof data === "object" && !Array.isArray(data),
};

/**
 * `expect` ("array" or "object") names the shape a successful reply must have.
 * A reply of any other shape (an empty body, an HTML page from something in
 * front of the server, a list where an object belongs) fails like a failed
 * request, with code `UNEXPECTED_REPLY`, so the caller's load-error path shows
 * it instead of a screen treating it as empty content.
 */
export async function parseJsonResponse(
  response,
  { fallbackMessage = "Request failed", emptyValue = null, expect } = {},
) {
  if (!response.ok) {
    await throwApiError(response, fallbackMessage);
  }

  const data = await readResponseBody(response);
  if (expect && !REPLY_SHAPES[expect](data)) {
    throw new ApiError(fallbackMessage, {
      status: response.status,
      statusText: response.statusText,
      code: "UNEXPECTED_REPLY",
      data,
    });
  }
  return data ?? emptyValue;
}

export async function apiFetchJson(path, options = {}, config = {}) {
  const response = await apiFetch(path, options);
  return parseJsonResponse(response, config);
}

// --- Project-scoped editor calls -------------------------------------------
// `editorFetch`/`editorFetchJson` prepend the configurable apiBase (see
// apiBase.js): OSS `/api`, hosted `/api/projects/${projectId}`. Editor query
// managers pass project-relative paths (e.g. `/pages`, `/menus`, `/preview`),
// so the same code serves both shells. Actor-scoped / shell calls keep using
// `apiFetch` with absolute paths.

export function editorFetch(path, options = {}) {
  return apiFetch(`${getApiBase()}${path}`, options);
}

export function editorFetchJson(path, options = {}, config = {}) {
  return apiFetchJson(`${getApiBase()}${path}`, options, config);
}
