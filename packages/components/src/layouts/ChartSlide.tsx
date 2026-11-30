import { motion } from "motion/react";
import type { ReactNode } from "react";
import type { ChartSlidePart, Parts } from "../markup";
import { editMarks, partAll, partPlace, partSized, RichText, richMark } from "./edit";
import { FitToFrame } from "./fit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { Caption, Kicker, SlideHeading, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook, ledeLook } from "./primitives";

/**
 * ChartSlide: the standard data slide, a heading column on the left and the
 * framed visual on the right. The chart (usually a vendored registry chart)
 * is passed as children; `insight` renders as the caption takeaway. Text props
 * take the inline markup; `parts` moves, sizes and styles a part by hand.
 *
 * @name Chart
 * @summary One chart with a heading and the sentence it proves.
 */
export function ChartSlide({
  kicker,
  title,
  insight,
  aside,
  parts,
  layer,
  children,
}: {
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title" */
  title: string;
  /** The one-sentence takeaway the audience should leave with.
   *  @part insight @role lede @placeholder "The one thing the chart shows" */
  insight?: string;
  /** Extra left-column content under the insight, like a legend.
   *  @part aside */
  aside?: ReactNode;
  parts?: Parts<ChartSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
  /** The chart.
   *  @part chart @role figure */
  children: ReactNode;
}) {
  const m = editMarks();
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, title: headingLook("text-[52px]"), insight: ledeLook("text-xl") };
  return withLayer(layer, (
    <div className="flex h-full w-full items-center gap-12">
      <div className="w-[33%] shrink-0">
        {kicker && (
          <Kicker {...partAll(parts, "kicker", m, KICKER_SIZE)} text={richMark(m)}>
            <RichText text={kicker} />
          </Kicker>
        )}
        <SlideHeading sizeClass="text-[52px]" {...partAll(parts, "title", m, "text-[52px]")} {...richMark(m)}>
          <RichText text={title} />
        </SlideHeading>
        {insight && (
          <Caption className="max-w-md" {...partAll(parts, "insight", m, "text-xl")} {...richMark(m)}>
            <RichText text={insight} />
          </Caption>
        )}
        {aside && (
          <div className="mt-8" {...partPlace(parts, "aside", m)}>
            {aside}
          </div>
        )}
      </div>
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.7, ease: layoutEase, delay: 0.1 }}
        className="flex flex-1 items-center justify-center overflow-hidden rounded-3xl border border-border bg-surface/30 p-6 backdrop-blur-sm"
        {...partPlace(parts, "chart", m)}
      >
        {/* A frame sized by hand fits its chart to it rather than cutting it off; an
            unsized frame draws the chart exactly as it always did. */}
        {partSized(parts, "chart") ? <FitToFrame>{children}</FitToFrame> : children}
      </motion.div>
    </div>
  ), looks, parts);
}
