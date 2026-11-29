import type { CSSProperties } from "react";
import { motion } from "motion/react";
import { plainText, type ImageSlidePart, type Parts } from "../markup";
import { editMarks, partAll, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { hasImage, PlacedImage, type SlideImage } from "./image-place";
import { Kicker, SlideHeading, headingSize, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook, CAPTION_LOOK } from "./primitives";

/** The picture's place, never taller than the room the heading and the caption leave
 *  it: a height set by hand is the most it takes, and it shrinks to the room, so the
 *  caption stays on the slide (an editor's resize stops there). */
function roomFor(place: Record<string, unknown>): Record<string, unknown> {
  const style = place.style as CSSProperties | undefined;
  // Without a height by hand the picture fills the room as it always did.
  if (style?.height === undefined) return place;
  return { ...place, style: { ...style, minHeight: 0 } };
}

/**
 * ImageSlide: one picture as the slide, with an optional heading above it and a
 * caption below. Made for a photo that says it better than words (the team, the
 * shop, the product). The picture fills the room the text leaves and is cropped
 * around `image.focus`. Text props take the inline markup; `parts` moves, sizes and
 * styles a part by hand.
 *
 * @name Picture
 * @summary One picture as the slide, with a heading and a caption.
 */
export function ImageSlide({
  image,
  kicker,
  title,
  caption,
  parts,
  layer,
}: {
  /** @part image @role picture */
  image: SlideImage;
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title" */
  title?: string;
  /** @part caption @role lede @placeholder "A caption for the picture" */
  caption?: string;
  parts?: Parts<ImageSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, ...(title ? { title: headingLook(headingSize(plainText(title), "medium")) } : {}), caption: CAPTION_LOOK };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col">
      {kicker && (
        <Kicker {...partAll(parts, "kicker", m, KICKER_SIZE)} text={richMark(m)}>
          <RichText text={kicker} />
        </Kicker>
      )}
      {title && (
        <SlideHeading sizeClass={headingSize(plainText(title), "medium")} {...partAll(parts, "title", m, headingSize(plainText(title), "medium"))} {...richMark(m)}>
          <RichText text={title} />
        </SlideHeading>
      )}
      <motion.figure
        initial={{ opacity: 0, scale: 0.985 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.7, ease: layoutEase, delay: title ? 0.2 : 0 }}
        className={`${title || kicker ? "mt-8" : ""} flex min-h-0 flex-1 flex-col`}
      >
        {hasImage(image) ? (
          <PlacedImage image={image} className="min-h-0 flex-1 rounded-2xl" radius={16} place={roomFor(partPlace(parts, "image", m))} />
        ) : (
          // No picture yet: its place shows as an empty frame, so the slide says where one goes.
          <div data-empty-picture="" aria-hidden className="flex min-h-0 flex-1 items-center justify-center rounded-2xl border-2 border-dashed border-border text-muted">
            <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="9" cy="9" r="2" />
              <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
            </svg>
          </div>
        )}
        {caption && (
          <figcaption className={`mt-4 break-words ${CAPTION_LOOK}`} {...partAll(parts, "caption", m, "text-lg")} {...richMark(m)}>
            <RichText text={caption} />
          </figcaption>
        )}
      </motion.figure>
    </div>
  ), looks, parts);
}
