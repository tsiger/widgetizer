import { editorFetchJson, rethrowQueryError } from "../lib/apiFetch";
import { getApiBase } from "../lib/apiBase";
import { uploadFormData } from "../lib/uploadRequest";

/**
 * @typedef {Object} MediaFile
 * @property {string} id - Unique file identifier
 * @property {string} filename - Original filename
 * @property {string} mimeType - MIME type of the file
 * @property {number} size - File size in bytes
 * @property {number} [width] - Image width (for images)
 * @property {number} [height] - Image height (for images)
 * @property {string} [thumbnailUrl] - URL to thumbnail version
 * @property {string} originalUrl - URL to original file
 * @property {string[]} [usedIn] - Array of page/content IDs using this file
 * @property {string} createdAt - ISO timestamp of upload
 */

/**
 * @typedef {Object} MediaCollection
 * @property {MediaFile[]} files - Array of media files
 * @property {number} totalSize - Total size of all files in bytes
 * @property {number} count - Total number of files
 */

/**
 * @typedef {Object} UploadResult
 * @property {boolean} success - Whether upload completed successfully
 * @property {MediaFile[]} processedFiles - Array of successfully uploaded files
 * @property {Array<{filename: string, error: string}>} [errors] - Any upload errors
 * @property {number} status - HTTP status code
 */

// Per-project cache for media data to prevent redundant API calls
const mediaCache = new Map(); // projectId -> { data, timestamp, promise }
const CACHE_DURATION = 30000; // 30 seconds cache
// Numbers each full list the server returns. An entry keeps the number of the
// list it is based on (an upload adds to that list without changing it), so a
// caller can tell whether the server was read again since it began.
let fullLists = 0;

/**
 * Fetch all media files for a project with caching and request deduplication.
 * Subsequent calls within the cache duration return cached data.
 * @param {string} projectId - The ID of the project
 * @param {boolean} [forceRefresh=false] - Bypass cache and fetch fresh data
 * @returns {Promise<MediaCollection>} Collection of media files with metadata
 * @throws {Error} If the API request fails
 */
export async function getProjectMedia(projectId, forceRefresh = false) {
  const now = Date.now();
  let cached = mediaCache.get(projectId);

  // Return cached data if valid and not forcing refresh
  if (!forceRefresh && cached && cached.data && now - cached.timestamp < CACHE_DURATION) {
    return cached.data;
  }

  // If there's already a fetch in progress for this project, wait for it
  if (cached && cached.promise) {
    const listBefore = cached.list;
    try {
      return await cached.promise;
    } catch (error) {
      console.warn(`[MediaManager] Cached fetch promise failed, retrying. Reason: ${error.message}`);
      // Retry once, from the entry as it is now: while this waited, an
      // invalidation and a newer fetch may have replaced it. A list loaded since
      // this call began answers it (even a forced one); a retry another caller
      // already started is shared, success or failure; otherwise this retries.
      const current = mediaCache.get(projectId);
      if (current?.data && current.list !== listBefore) return current.data;
      if (current?.promise) {
        try {
          return await current.promise;
        } catch (retryError) {
          rethrowQueryError(retryError, "Failed to get media files");
        }
      }
      cached = current;
    }
  }

  // Create a new fetch promise
  const fetchPromise = (async () => {
    try {
      const data = await editorFetchJson("/media", {}, {
        expect: "object",
        fallbackMessage: "Failed to get media files",
      });

      // Cached only while this is still the project's current fetch: one that
      // invalidateMediaCache or a newer fetch replaced may hold older usage.
      if (mediaCache.get(projectId)?.promise === fetchPromise) {
        mediaCache.set(projectId, {
          data,
          list: ++fullLists,
          timestamp: Date.now(),
          promise: null,
        });
      }

      return data;
    } catch (error) {
      // Clear the promise on error so retry is possible
      const current = mediaCache.get(projectId);
      if (current?.promise === fetchPromise) {
        mediaCache.set(projectId, { ...current, promise: null });
      }
      throw error;
    }
  })();

  // Store the promise so concurrent requests can share it
  mediaCache.set(projectId, {
    ...(cached || {}),
    promise: fetchPromise,
  });

  try {
    return await fetchPromise;
  } catch (error) {
    rethrowQueryError(error, "Failed to get media files");
  }
}

/**
 * Invalidate the media cache for a project.
 * Call this after uploads or deletions to ensure fresh data on next fetch.
 * @param {string} projectId - The ID of the project to invalidate cache for
 * @returns {void}
 */
export function invalidateMediaCache(projectId) {
  mediaCache.delete(projectId);
}

/**
 * Optimistically update the media cache with newly uploaded files.
 * Used to immediately reflect uploads in the UI without a full refresh.
 * @param {string} projectId - The ID of the project
 * @param {MediaFile[]} newFiles - Array of newly uploaded file objects to add
 * @returns {void}
 */
function updateMediaCache(projectId, newFiles) {
  const cached = mediaCache.get(projectId);
  if (cached && cached.data) {
    const updatedData = {
      ...cached.data,
      files: [...newFiles, ...cached.data.files],
    };
    mediaCache.set(projectId, {
      data: updatedData,
      list: cached.list,
      timestamp: Date.now(),
      promise: null,
    });
  }
}

/**
 * Upload one or more media files to a project.
 * Supports progress tracking via callback for upload progress UI.
 * @param {string} projectId - The ID of the project to upload to
 * @param {FileList|File[]} files - Files to upload from file input or drag-drop
 * @param {function(number): void} [onProgress] - Progress callback receiving percentage (0-100)
 * @returns {Promise<UploadResult>} Upload result with processed files and any errors
 * @throws {Error} If upload fails due to network error
 */
export async function uploadProjectMedia(projectId, files, onProgress) {
  const formData = new FormData();
  Array.from(files).forEach((file) => {
    formData.append("files", file);
  });

  try {
    const response = await uploadFormData(`${getApiBase()}/media`, formData, { onProgress });
    const responseJson = response.data || {};

    // Update the cache with newly uploaded files
    if (responseJson.processedFiles && responseJson.processedFiles.length > 0) {
      updateMediaCache(projectId, responseJson.processedFiles);
    }

    return {
      ...responseJson,
      processedFiles: responseJson.processedFiles || [],
      rejectedFiles: responseJson.rejectedFiles || [],
      error: responseJson.error || null,
      status: response.status,
    };
  } catch (error) {
    const responseJson = error.data || {};

    if (responseJson.processedFiles || responseJson.rejectedFiles) {
      return {
        ...responseJson,
        processedFiles: responseJson.processedFiles || [],
        rejectedFiles: responseJson.rejectedFiles || [],
        error: responseJson.error || error.message || null,
        status: error.status || 0,
      };
    }

    throw error;
  }
}

/**
 * Permanently delete a single media file from a project.
 * Automatically invalidates the media cache.
 * @param {string} projectId - The ID of the project
 * @param {string} fileId - The ID of the file to delete
 * @returns {Promise<{success: boolean, message: string}>} Deletion confirmation
 * @throws {Error} If the file cannot be deleted
 */
export async function deleteProjectMedia(projectId, fileId) {
  try {
    const data = await editorFetchJson(`/media/${fileId}`, {
      method: "DELETE",
    }, { fallbackMessage: "Failed to delete file" });

    // Invalidate cache since files changed
    invalidateMediaCache(projectId);

    return data;
  } catch (err) {
    rethrowQueryError(err, "Failed to delete file");
  }
}

/**
 * Save a media file's alt text, title and caption, for the default language or
 * the one given. Only these three are per language; the binary and everything
 * else about the file are shared. Invalidates the project's media cache, so
 * image inputs and the Media page see the new text on their next load.
 * @param {string} projectId - The ID of the project
 * @param {string} fileId - The ID of the file
 * @param {{alt?: string|null, title?: string|null, caption?: string|null}} metadata
 * @param {string} [language] - The language being edited; omitted for the default
 * @returns {Promise<{message: string, file: Object}>} The updated file
 * @throws {Error} If the metadata cannot be saved
 */
export async function saveMediaMetadata(projectId, fileId, metadata, language) {
  try {
    const query = language ? `?language=${encodeURIComponent(language)}` : "";
    const data = await editorFetchJson(`/media/${fileId}/metadata${query}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    }, { fallbackMessage: "Failed to update metadata" });

    invalidateMediaCache(projectId);

    return data;
  } catch (err) {
    rethrowQueryError(err, "Failed to update metadata");
  }
}

/**
 * Delete multiple media files from a project in a single operation.
 * Automatically invalidates the media cache if files were deleted.
 * @param {string} projectId - The ID of the project
 * @param {string[]} fileIds - Array of file IDs to delete
 * @returns {Promise<{success: boolean, deletedCount: number, errors?: string[]}>} Deletion result
 * @throws {Error} If the bulk delete operation fails
 */
export async function deleteMultipleMedia(projectId, fileIds) {
  try {
    const data = await editorFetchJson("/media/bulk-delete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fileIds }),
    }, { fallbackMessage: "Failed to delete files" });

    // Invalidate cache only if files were actually deleted
    if (data.deletedCount > 0) {
      invalidateMediaCache(projectId);
    }

    return data;
  } catch (error) {
    rethrowQueryError(error, "Failed to delete files");
  }
}

/**
 * Get usage information for a specific media file.
 * Shows which pages and content blocks reference this file.
 * @param {string} fileId - The ID of the file to check
 * @returns {Promise<{usedIn: Array<{type: string, id: string, title: string}>, usageCount: number}>} Usage details
 * @throws {Error} If the usage check fails
 */
export async function getMediaFileUsage(fileId) {
  try {
    return await editorFetchJson(`/media/${fileId}/usage`, {}, {
      expect: "object",
      fallbackMessage: "Failed to get media usage",
    });
  } catch (error) {
    rethrowQueryError(error, "Failed to get media usage");
  }
}

/**
 * Refresh media usage tracking for the active project.
 * Scans all pages and content to rebuild the usage index.
 * @returns {Promise<{success: boolean, filesUpdated: number}>} Refresh result
 * @throws {Error} If the refresh operation fails
 */
export async function refreshMediaUsage() {
  try {
    return await editorFetchJson("/media/refresh-usage", {
      method: "POST",
    }, { fallbackMessage: "Failed to refresh media usage" });
  } catch (error) {
    rethrowQueryError(error, "Failed to refresh media usage");
  }
}


