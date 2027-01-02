import { effectiveMaxBlocks } from "@widgetizer/core/blockLimits";

/**
 * How many blocks a widget has out of how many it may. A widget whose schema
 * sets no limit shows it only once it reaches the one for every widget, to say
 * why no more can be added.
 */
export default function BlockCounter({ count, widgetSchema, atMaxBlocks }) {
  if (count === 0 || !(widgetSchema.maxBlocks > 0 || atMaxBlocks)) return null;
  return (
    <div className="text-center pt-1">
      <span className={`text-xs ${atMaxBlocks ? "text-amber-600" : "text-slate-400"}`}>
        {count}/{effectiveMaxBlocks(widgetSchema)}
      </span>
    </div>
  );
}
