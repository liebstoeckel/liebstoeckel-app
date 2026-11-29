import { motion } from "motion/react";
import type { ReactNode } from "react";
import { plainText, type BigStatSlidePart, type Parts } from "../markup";
import { editMarks, figureMark, partAll, partLook, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { AnimatedNumber, Kicker, SlideHeading, headingSize, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook } from "./primitives";

export interface Stat {
  /** Numbers count up on entry; strings (like "24/7") render as-is.
   *  @role figure */
  value: number | string;
  /** @part label */
  label: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  /** Optional footnote under the label, muted and small.
   *  @part note */
  note?: string;
}

/** Column layout by stat count: one stat is a solo hero, four wrap to a 2x2. */
function gridClass(count: number): string {
  if (count <= 1) return "grid-cols-1";
  if (count === 2) return "grid-cols-2";
  if (count === 3) return "grid-cols-3";
  return "grid-cols-2";
}

/**
 * BigStatSlide: up to four key figures with count-up entrances, an optional
 * heading above and an optional visual (like a vendored Sparkline) beside the
 * solo-stat variant. Labels, notes and the heading take the inline markup;
 * `parts` moves, sizes and styles a part by hand (`stat.0` is the first figure,
 * its text styles on its number).
 *
 * @name Big figures
 * @summary One to four key figures that count up as the slide shows.
 */
export function BigStatSlide({
  kicker,
  title,
  stats,
  aside,
  parts,
  layer,
}: {
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title" */
  title?: string;
  /** @part stat @container stats @min 1 @max 4 @newItem {"value": 0, "label": "New figure"} @role items @placeholder [{"value": 100, "label": "What the figure counts"}] */
  stats: Stat[];
  /** Rendered right of a single stat or under the grid, for a sparkline or note.
   *  @part aside */
  aside?: ReactNode;
  parts?: Parts<BigStatSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  const shown = stats.slice(0, 4);
  const solo = shown.length === 1;
  // Text volume compresses the scale: four stats with long labels/notes must
  // fit a 2x2 grid on the 720px stage, so values and copy step down together.
  const heavy = shown.length >= 3 && shown.some((s) => plainText(s.label).length + plainText(s.note).length > 60);
  const valueClass = solo
    ? "text-[160px]"
    : shown.length === 2
      ? "text-[104px]"
      : heavy
        ? "text-[56px]"
        : "text-[72px]";
  const labelClass = heavy ? "mt-3 text-lg" : "mt-4 text-xl";
  const noteClass = heavy ? "mt-1 text-sm" : "mt-1 text-base";
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, ...(title ? { title: headingLook(headingSize(plainText(title), "medium")) } : {}) };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col justify-center">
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
      <div className={`${title || kicker ? "mt-12" : ""} ${solo && aside ? "flex items-center gap-16" : ""}`}>
        <div className={`grid ${gridClass(shown.length)} gap-x-12 ${heavy ? "gap-y-8" : "gap-y-14"} ${solo && aside ? "shrink-0" : ""}`} {...partPlace(parts, "stats", m)}>
          {shown.map((s, i) => {
            // A figure's place on the figure, its text styles on its number.
            const look = partLook(parts, `stat.${i}`, m, valueClass);
            return (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, ease: layoutEase, delay: 0.2 + i * 0.12 }}
                {...look.place}
              >
                <div className={`font-heading ${valueClass} font-semibold leading-none tracking-[-0.03em] text-primary`} style={look.text} {...figureMark(m)}>
                  <AnimatedNumber value={s.value} prefix={s.prefix} suffix={s.suffix} decimals={s.decimals} />
                </div>
                <div className={`${labelClass} break-words font-body text-text`} {...partAll(parts, `stat.${i}.label`, m, labelClass)} {...richMark(m)}>
                  <RichText text={s.label} />
                </div>
                {s.note && (
                  <div className={`${noteClass} break-words font-body text-muted`} {...partAll(parts, `stat.${i}.note`, m, noteClass)} {...richMark(m)}>
                    <RichText text={s.note} />
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
        {aside && (
          <motion.div
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.7, ease: layoutEase, delay: 0.45 }}
            className={solo ? "flex-1" : "mt-12"}
            {...partPlace(parts, "aside", m)}
          >
            {aside}
          </motion.div>
        )}
      </div>
    </div>
  ), looks, parts);
}
