// Indentation is for people reading the files; past this size it can be mostly spaces.
const MAX_INDENTED_LENGTH = 1024 * 1024;

/**
 * A content file's text: indented, unless that makes a very large file. Every level
 * indents each line below it further, so deeply nested content can become many times
 * its size.
 */
export function contentJson(value) {
  const compact = JSON.stringify(value);
  if (compact.length > MAX_INDENTED_LENGTH) return compact;
  const indented = JSON.stringify(value, null, 2);
  return indented.length > MAX_INDENTED_LENGTH ? compact : indented;
}
