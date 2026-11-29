import { motion } from "motion/react";
import { plainText, type ClosingSlidePart, type Parts } from "../markup";
import { editMarks, partAll, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { SlideHeading, headingSize, layoutEase, headingLook, ledeLook } from "./primitives";

/**
 * ClosingSlide: the sign-off. A large thanks or call to action with optional
 * contact and link lines on an accent rule. Text props take the inline markup;
 * `parts` moves, sizes and styles a part by hand.
 *
 * @name Closing
 * @summary The last slide: a thank you or what to do next.
 */
export function ClosingSlide({
  title,
  subtitle,
  contact,
  url,
  parts,
  layer,
}: {
  /** @part title @role title @placeholder "Thank you" */
  title: string;
  /** @part subtitle @role lede @placeholder "Questions, and where to find us" */
  subtitle?: string;
  /** @part contact */
  contact?: string;
  url?: string;
  parts?: Parts<ClosingSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { title: headingLook(headingSize(plainText(title), "hero")), subtitle: ledeLook("text-2xl") };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col justify-center">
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
          className={`mt-8 max-w-2xl break-words ${ledeLook("text-2xl")}`}
          {...partAll(parts, "subtitle", m, "text-2xl")}
          {...richMark(m)}
        >
          <RichText text={subtitle} />
        </motion.p>
      )}
      {(contact || url) && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: layoutEase, delay: 0.5 }}
          className="mt-14 flex items-center gap-4 font-mono text-sm uppercase tracking-[0.2em] text-accent"
          {...partAll(parts, "contact", m, "text-sm")}
        >
          {contact && (
            <span {...richMark(m)}>
              <RichText text={contact} />
            </span>
          )}
          {contact && url && <span className="h-1 w-1 rounded-full bg-accent" />}
          {url && (
            <span {...richMark(m)}>
              <RichText text={url} />
            </span>
          )}
        </motion.div>
      )}
    </div>
  ), looks, parts);
}
