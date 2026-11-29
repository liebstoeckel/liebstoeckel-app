import { motion } from "motion/react";
import { plainText, type Parts, type SectionSlidePart } from "../markup";
import { editMarks, partAll, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { SlideHeading, headingSize, layoutEase, headingLook, ledeLook } from "./primitives";

/**
 * SectionSlide, a chapter divider: an oversized index numeral ghosted behind a
 * large title. `index` is 1-based and optional; without it the divider is just
 * the title on the accent rule. Text props take the inline markup; `parts`
 * moves, sizes and styles a part by hand.
 *
 * @name Section
 * @summary Opens a new part of the talk with a large title.
 */
export function SectionSlide({
  index,
  title,
  subtitle,
  parts,
  layer,
}: {
  /** @part index */
  index?: number;
  /** @part title @role title @placeholder "Section title" */
  title: string;
  /** @part subtitle @role lede @placeholder "What this part covers" */
  subtitle?: string;
  parts?: Parts<SectionSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { title: headingLook(headingSize(plainText(title), "hero")), subtitle: ledeLook("text-xl") };
  return withLayer(layer, (
    <div className="relative flex h-full w-full flex-col justify-center">
      {typeof index === "number" && (
        <motion.span
          aria-hidden
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 0.08, x: 0 }}
          transition={{ duration: 0.9, ease: layoutEase }}
          className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 font-heading text-[340px] font-semibold leading-none text-text"
          {...partPlace(parts, "index", m)}
        >
          {String(index).padStart(2, "0")}
        </motion.span>
      )}
      <motion.div
        initial={{ scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: 0.7, ease: layoutEase }}
        className="mb-8 h-px w-24 origin-left bg-accent"
      />
      <SlideHeading sizeClass={headingSize(plainText(title), "hero")} {...partAll(parts, "title", m, headingSize(plainText(title), "hero"))} {...richMark(m)}>
        <RichText text={title} />
      </SlideHeading>
      {subtitle && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.6, delay: 0.3 }}
          className={`mt-6 max-w-xl break-words ${ledeLook("text-xl")}`}
          {...partAll(parts, "subtitle", m, "text-xl")}
          {...richMark(m)}
        >
          <RichText text={subtitle} />
        </motion.p>
      )}
    </div>
  ), looks, parts);
}
