import { motion } from "motion/react";
import { plainText, type Parts, type QuoteSlidePart } from "../markup";
import { editMarks, partAll, partLook, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { layoutEase, quoteLook } from "./primitives";

/** Size ramp for the quote body so short punches go big and long quotes stay set. */
function quoteSize(text: string): string {
  const n = text.length;
  if (n <= 60) return "text-[64px]";
  if (n <= 140) return "text-[48px]";
  if (n <= 240) return "text-[38px]";
  return "text-[30px]";
}

/**
 * QuoteSlide: an oversized accent quotation mark, the quote in the display
 * face, and an attribution row. Type scale adapts to the quote length. Text
 * props take the inline markup; `parts` moves, sizes and styles a part by hand.
 *
 * @name Quote
 * @summary One quote in large type, with who said it.
 */
export function QuoteSlide({
  quote,
  attribution,
  role,
  parts,
  layer,
}: {
  /** @part quote @role title @placeholder "The words you quote" */
  quote: string;
  /** @part attribution @placeholder "Who said it" */
  attribution?: string;
  role?: string;
  parts?: Parts<QuoteSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  // The attribution row's place on the row, its text styles on both names (a step
  // from each name's own size).
  const by = partLook(parts, "attribution", m, "text-xl");
  const byRole = partLook(parts, "attribution", m, "text-lg").text;
  const row = by.text?.justifyContent ? { ...by.place, style: { ...by.place.style, justifyContent: by.text.justifyContent } } : by.place;
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { quote: quoteLook(quoteSize(plainText(quote))) };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col justify-center">
      <motion.span
        aria-hidden
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: layoutEase }}
        className="font-heading text-[120px] leading-[0.5] text-accent"
      >
        &ldquo;
      </motion.span>
      <motion.blockquote
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: layoutEase, delay: 0.12 }}
        className={`mt-10 max-w-4xl ${quoteLook(quoteSize(plainText(quote)))}`}
        {...partAll(parts, "quote", m, quoteSize(plainText(quote)))}
        {...richMark(m)}
      >
        <RichText text={quote} />
      </motion.blockquote>
      {(attribution || role) && (
        <motion.footer
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.6, delay: 0.5 }}
          className="mt-10 flex items-center gap-4"
          {...row}
        >
          <span className="h-px w-8 bg-accent" />
          <span className="font-body text-xl text-text" style={by.text} {...richMark(m)}>
            <RichText text={attribution} />
          </span>
          {role && (
            <span className="font-body text-lg text-muted" style={byRole} {...richMark(m)}>
              <RichText text={role} />
            </span>
          )}
        </motion.footer>
      )}
    </div>
  ), looks, parts);
}
