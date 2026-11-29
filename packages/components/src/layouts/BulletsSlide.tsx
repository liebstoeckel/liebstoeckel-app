import { motion } from "motion/react";
import { plainText, type BulletsSlidePart, type Parts } from "../markup";
import { editMarks, partAll, partLook, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { Kicker, SlideHeading, headingSize, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook } from "./primitives";

export interface Bullet {
  text: string;
  /** Optional second line, rendered muted under the main text.
   *  @part detail */
  detail?: string;
}

/**
 * BulletsSlide: heading plus a staggered list. Accepts plain strings or
 * `{ text, detail }` pairs. The layout scales with content volume: long lists
 * compress their type, and genuinely heavy lists (many long bullets) flow
 * into two columns so the slide never overflows vertically. Text props take the
 * inline markup; `parts` moves, sizes and styles a part by hand (`bullets.0` is
 * the first bullet).
 *
 * @name Bullets
 * @summary A heading and a list of points.
 */
export function BulletsSlide({
  kicker,
  title,
  bullets,
  parts,
  layer,
}: {
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title" */
  title: string;
  /** @part bullets @container list @min 1 @max 12 @newItem "New point" @role items @placeholder ["First point", "Second point", "Third point"] */
  bullets: (string | Bullet)[];
  parts?: Parts<BulletsSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  const items = bullets.map((b) => (typeof b === "string" ? { text: b } : b));
  // Sizes come from the text as it shows, without its markup.
  const load = items.reduce((n, b) => n + plainText(b.text).length + plainText(b.detail).length, 0);
  const dense = items.length > 4 || items.some((b) => b.detail);
  // Past this volume a single column cannot fit 1280x720 at a legible size.
  // Character load catches few-but-long bullets; the count arm catches
  // many-short-bullet lists (agendas), which overflow on row count alone.
  const heavy = (load > 520 && items.length >= 4) || items.length > 8;

  const item = (b: Bullet, i: number) => {
    // A bullet's place goes on its item, its text styles on its text.
    const size = heavy ? "text-base" : dense ? "text-xl" : "text-2xl";
    const look = partLook(parts, `bullets.${i}`, m, size);
    return (
      <motion.li
        key={i}
        initial={{ opacity: 0, x: -12 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.5, ease: layoutEase, delay: 0.25 + i * 0.09 }}
        className="flex min-w-0 gap-4"
        {...look.place}
      >
        <span className="mt-[0.65em] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
        <div className="min-w-0">
          <p className={`font-body ${size} break-words leading-snug text-text`} style={look.text} {...richMark(m)}>
            <RichText text={b.text} />
          </p>
          {b.detail && (
            <p className={`mt-1 break-words font-body ${heavy ? "text-sm" : "text-lg"} leading-snug text-muted`} {...partAll(parts, `bullets.${i}.detail`, m, heavy ? "text-sm" : "text-lg")} {...richMark(m)}>
              <RichText text={b.detail} />
            </p>
          )}
        </div>
      </motion.li>
    );
  };

  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, title: headingLook(headingSize(plainText(title), heavy ? "medium" : "large")) };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col justify-center">
      {kicker && (
        <Kicker {...partAll(parts, "kicker", m, KICKER_SIZE)} text={richMark(m)}>
          <RichText text={kicker} />
        </Kicker>
      )}
      <SlideHeading sizeClass={headingSize(plainText(title), heavy ? "medium" : "large")} {...partAll(parts, "title", m, headingSize(plainText(title), heavy ? "medium" : "large"))} {...richMark(m)}>
        <RichText text={title} />
      </SlideHeading>
      {heavy ? (
        <ul className="mt-8 grid grid-cols-2 gap-x-14 gap-y-3" {...partPlace(parts, "list", m)}>
          {items.map(item)}
        </ul>
      ) : (
        <ul className={`${dense ? "mt-10 space-y-4" : "mt-12 space-y-6"} max-w-3xl`} {...partPlace(parts, "list", m)}>
          {items.map(item)}
        </ul>
      )}
    </div>
  ), looks, parts);
}
