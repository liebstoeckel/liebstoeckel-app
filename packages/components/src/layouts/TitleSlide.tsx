import { motion } from "motion/react";
import { plainText, type Parts, type TitleSlidePart } from "../markup";
import { editMarks, partAll, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { hasImage, PlacedImage, type SlideImage } from "./image-place";
import { Kicker, SlideHeading, headingSize, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook, ledeLook } from "./primitives";

/**
 * TitleSlide, the deck opener: kicker, oversized display title, subtitle and an
 * optional byline row. The heading size adapts to the title length so long
 * generated titles never clip. `image` adds a picture: beside the title (the
 * default) or behind it, filling the slide under a shade of the brand's
 * background so the title stays legible. Text props take the inline markup
 * (`**bold**`, `[word]{tone=accent}`); `parts` moves, sizes and styles a part by hand.
 *
 * @name Title
 * @summary The opening slide: the talk's title, a line under it, and room for a picture.
 */
export function TitleSlide({
  kicker,
  title,
  subtitle,
  byline,
  date,
  image,
  parts,
  layer,
}: {
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title of your talk" */
  title: string;
  /** @part subtitle @role lede @placeholder "What it is about, in one line" */
  subtitle?: string;
  /** @part byline */
  byline?: string;
  date?: string;
  /** A picture: `{ src: photo, alt: "...", placement: "beside" | "background", focus? }`.
   *  @part image @role picture */
  image?: SlideImage & { placement?: "beside" | "background" };
  parts?: Parts<TitleSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  const content = (
    <>
      {kicker && (
        <Kicker {...partAll(parts, "kicker", m, KICKER_SIZE)} text={richMark(m)}>
          <RichText text={kicker} />
        </Kicker>
      )}
      <SlideHeading sizeClass={headingSize(plainText(title), "hero")} delay={0.1} {...partAll(parts, "title", m, headingSize(plainText(title), "hero"))} {...richMark(m)}>
        <RichText text={title} />
      </SlideHeading>
      {subtitle && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.7, delay: 0.4 }}
          className={`mt-8 max-w-2xl break-words ${ledeLook("text-2xl")}`}
          {...partAll(parts, "subtitle", m, "text-2xl")}
          {...richMark(m)}
        >
          <RichText text={subtitle} />
        </motion.p>
      )}
      {(byline || date) && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: layoutEase, delay: 0.55 }}
          className="mt-14 flex items-center gap-4 font-mono text-sm uppercase tracking-[0.2em] text-muted"
          {...partAll(parts, "byline", m, "text-sm")}
        >
          {byline && (
            <span {...richMark(m)}>
              <RichText text={byline} />
            </span>
          )}
          {byline && date && <span className="h-1 w-1 rounded-full bg-accent" />}
          {date && (
            <span {...richMark(m)}>
              <RichText text={date} />
            </span>
          )}
        </motion.div>
      )}
    </>
  );
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, title: headingLook(headingSize(plainText(title), "hero")), subtitle: ledeLook("text-2xl") };
  // Without a picture the slide is exactly as it always was.
  if (!hasImage(image)) return withLayer(layer, <div className="flex h-full w-full flex-col justify-center">{content}</div>, looks, parts);
  const text = <div className="flex h-full min-w-0 flex-1 flex-col justify-center">{content}</div>;
  if (image.placement === "background") {
    // Behind everything, to the slide's edges (past the stage's padding), with the
    // brand's background laid over the side the text is on.
    return withLayer(layer, (
      <div className="relative flex h-full w-full flex-col justify-center">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.9 }} className="absolute -top-20 -right-24 -bottom-20 -left-24">
          <PlacedImage image={image} place={partPlace(parts, "image", m)} />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-bg via-bg/80 to-bg/20" />
        </motion.div>
        <div className="relative flex h-full flex-col justify-center">{text}</div>
      </div>
    ), looks, parts);
  }
  // A picture hidden by hand (or placed freely) takes its column with it, so the text
  // has the slide's width; an editor's preview marks the column for Edit mode.
  const pictureAway = parts?.image?.hidden === true ? { hidden: true, ...(m ? { "data-lst-hides": "image" } : {}) } : {};
  return withLayer(layer, (
    <div className="flex h-full w-full items-stretch gap-12">
      {text}
      <motion.div
        initial={{ opacity: 0, x: 16 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.7, ease: layoutEase, delay: 0.2 }}
        className="w-[42%] shrink-0"
        {...pictureAway}
      >
        <PlacedImage image={image} className="rounded-2xl" radius={16} place={partPlace(parts, "image", m)} />
      </motion.div>
    </div>
  ), looks, parts);
}
