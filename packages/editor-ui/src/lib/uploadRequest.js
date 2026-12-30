import { API_URL } from "./config";
import { getActiveProjectId } from "./activeProjectId";
import { notifyMutationSuccess } from "./mutationEvents";
import { getSiteGeneration, SITE_GENERATION_HEADER } from "./siteGeneration";
import { hookHeaders, observeHookResponse } from "./requestHooks";

function parseResponseBody(responseText) {
  if (!responseText) return null;

  try {
    return JSON.parse(responseText);
  } catch {
    return responseText;
  }
}

function getErrorMessage(data, fallbackMessage) {
  if (typeof data === "string" && data.trim()) return data;
  if (data?.message) return data.message;
  if (data?.error) return data.error;
  return fallbackMessage;
}

// Resolves a possibly-relative URL against the document location; returns it
// unchanged where there is no location (non-browser contexts).
function resolveAbsoluteUrl(url) {
  try {
    return new URL(url, globalThis.location?.href).href;
  } catch {
    return url;
  }
}

export function createUploadError(message, status, data) {
  const error = new Error(message);
  error.status = status;
  error.data = data;
  return error;
}

export async function uploadFormData(path, formData, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const projectId = getActiveProjectId();
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", handleAbort);
      }
    };

    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const resolveOnce = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const handleAbort = () => {
      xhr.abort();
    };

    if (signal?.aborted) {
      rejectOnce(Object.assign(createUploadError("Upload canceled.", 0, null), { name: "AbortError", aborted: true }));
      return;
    }

    if (signal) {
      signal.addEventListener("abort", handleAbort);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const percentComplete = Math.round((event.loaded / event.total) * 100);
        onProgress(percentComplete);
      }
    };

    xhr.onload = () => {
      observeHookResponse({ status: xhr.status, getHeader: (name) => xhr.getResponseHeader(name), method: "POST", path });
      const data = parseResponseBody(xhr.responseText);

      if (xhr.status >= 200 && xhr.status < 300) {
        // Uploads go through XMLHttpRequest rather than apiFetch, so this is
        // the seam's second announce point — mirrors apiFetch's hook so any
        // subscriber sees mutations from both paths. XHR follows redirects
        // transparently, so a followed redirect (responseURL differs from
        // the requested URL) means the upload endpoint never actually ran —
        // skip the announce in that case, same reasoning as apiFetch's
        // `!response.redirected` guard.
        // responseURL is always absolute, while API_URL(path) is relative when
        // no VITE_API_URL is set, so compare against the resolved form.
        const followedRedirect = xhr.responseURL && xhr.responseURL !== resolveAbsoluteUrl(API_URL(path));
        if (!followedRedirect) {
          notifyMutationSuccess({ method: "POST", path });
        }
        resolveOnce({ ok: true, status: xhr.status, data });
        return;
      }

      rejectOnce(createUploadError(getErrorMessage(data, "Upload failed"), xhr.status, data));
    };

    xhr.onerror = () => {
      rejectOnce(createUploadError("Upload failed due to a network error or server issue.", xhr.status || 0, null));
    };

    xhr.onabort = () => {
      rejectOnce(Object.assign(createUploadError("Upload canceled.", xhr.status || 0, null), { name: "AbortError", aborted: true }));
    };

    xhr.open("POST", API_URL(path));

    if (projectId) {
      xhr.setRequestHeader("X-Project-Id", projectId);
    }
    const generation = getSiteGeneration();
    if (generation != null) xhr.setRequestHeader(SITE_GENERATION_HEADER, generation);

    // The shell's headers may take a moment (see requestHooks.js); XHR takes
    // headers any time between open() and send(). Nothing is sent once the
    // caller has aborted.
    hookHeaders().then((extra) => {
      if (signal?.aborted) return;
      for (const [name, value] of Object.entries(extra)) {
        xhr.setRequestHeader(name, value);
      }
      xhr.send(formData);
    });
  });
}
