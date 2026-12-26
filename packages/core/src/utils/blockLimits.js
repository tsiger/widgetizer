/**
 * The most blocks any widget may have. The renderer refuses more, since some
 * templates take seconds over that many and nothing else runs meanwhile; the
 * editor stops adding there.
 */
export const MAX_BLOCKS_PER_WIDGET = 500;

/** The limit that applies to widgets of this schema: its own maxBlocks, or the one for every widget. */
export function effectiveMaxBlocks(widgetSchema) {
  const own = widgetSchema?.maxBlocks;
  return own > 0 ? Math.min(own, MAX_BLOCKS_PER_WIDGET) : MAX_BLOCKS_PER_WIDGET;
}

/**
 * How many blocks count towards {@link MAX_BLOCKS_PER_WIDGET}. Blocks the order
 * leaves out do too: a template can loop over them all.
 */
export function countBlocks(widget) {
  const ordered = Array.isArray(widget?.blocksOrder) ? widget.blocksOrder.length : 0;
  return Math.max(ordered, Object.keys(widget?.blocks ?? {}).length);
}

/**
 * Check whether a widget has reached or exceeded its schema's maxBlocks, or
 * the limit for every widget.
 * @param {Object} widget - The widget instance (from page data)
 * @param {Object} widgetSchema - The schema definition for this widget type
 * @returns {boolean} True if the widget cannot accept more blocks
 */
export function hasReachedMaxBlocks(widget, widgetSchema) {
  return (widget?.blocksOrder?.length ?? 0) >= effectiveMaxBlocks(widgetSchema) || countBlocks(widget) >= MAX_BLOCKS_PER_WIDGET;
}
