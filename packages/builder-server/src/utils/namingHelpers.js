/**
 * Split a name into what comes before a "(Copy)" or "(Copy N)" at its end and the
 * copy's number (1 for a plain "(Copy)"), or null when it has no such ending. The
 * spaces between the two stay in `before`: a pattern that starts with them is tried
 * again from every space of a long run.
 */
function splitCopyEnding(name, flags = "") {
  const ending = new RegExp("\\(Copy(?: (\\d+))?\\)$", flags).exec(name);
  if (!ending) return null;
  return { before: name.slice(0, ending.index), number: ending[1] ? parseInt(ending[1], 10) : 1 };
}

/** A name without its copy ending, which counts only after a space. */
function withoutCopyEnding(name) {
  const before = splitCopyEnding(name)?.before;
  const base = before?.trimEnd();
  return base === before ? name : base;
}

/**
 * Generate an "X (Copy)" or "X (Copy N)" name for duplicates.
 * @param {string} originalName - The original item name
 * @param {string[]} existingNames - Array of existing names to check against
 * @param {object} [options]
 * @param {boolean} [options.caseInsensitive=false] - Compare existing names case-insensitively
 * @returns {string} The new copy name
 */
export function generateCopyName(originalName, existingNames, options = {}) {
  const { caseInsensitive = false } = options;
  const baseName = withoutCopyEnding(originalName);
  const flags = caseInsensitive ? "i" : "";
  const copyStart = `${baseName} `;
  // Same length first: upper case writes "ß" as "SS".
  const isSame = (text) =>
    text === copyStart ||
    (caseInsensitive && text.length === copyStart.length && text.toUpperCase() === copyStart.toUpperCase());

  let copyNumber = 0;
  existingNames.forEach((name) => {
    const copy = splitCopyEnding(name, flags);
    if (copy && isSame(copy.before)) copyNumber = Math.max(copyNumber, copy.number);
  });

  return copyNumber === 0 ? `${baseName} (Copy)` : `${baseName} (Copy ${copyNumber + 1})`;
}
