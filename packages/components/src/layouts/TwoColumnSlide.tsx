import { motion } from "motion/react";
import type { ReactNode } from "react";
import { plainText, type Parts, type TwoColumnSlidePart } from "../markup";
import { editMarks, partAll, partLook, partPlace, RichText, richMark } from "./edit";
import { withLayer, type LayerItem, type LayerLooks } from "../layer";
import { Kicker, SlideHeading, headingSize, layoutEase, KICKER_SIZE, KICKER_LOOK, headingLook } from "./primitives";
import type { Bullet } from "./BulletsSlide";

export interface Column {
  heading?: string;
  text?: string;
  /** @part bullets @min 0 @max 8 @newItem "New point" @role items */
  bullets?: (string | Bullet)[];
  /** Free-form content for hand-authored slides; wins over the structured fields. */
  children?: ReactNode;
}

function ColumnBody({ column, side, parts, delay, marks }: { column: Column; side: "left" | "right"; parts: Parts<TwoColumnSlidePart> | undefined; delay: number; marks: boolean }) {
  if (column.children) return <>{column.children}</>;
  const items = (column.bullets ?? []).map((b) => (typeof b === "string" ? { text: b } : b));
  return (
    <>
      {column.text && (
        <p className="break-words font-body text-xl leading-relaxed text-muted" {...richMark(marks)}>
          <RichText text={column.text} />
        </p>
      )}
      {items.length > 0 && (
        <ul className={`${column.text ? "mt-6" : ""} space-y-3.5`}>
          {items.map((b, i) => {
            // A bullet's place goes on its item, its text styles on its text.
            const look = partLook(parts, `${side}.bullets.${i}`, marks, "text-lg");
            return (
              <motion.li
                key={i}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.45, ease: layoutEase, delay: delay + i * 0.08 }}
                className="flex min-w-0 gap-3"
                {...look.place}
              >
                <span className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <div className="min-w-0">
                  <p className="break-words font-body text-lg leading-snug text-text" style={look.text} {...richMark(marks)}>
                    <RichText text={b.text} />
                  </p>
                  {b.detail && (
                    <p className="mt-0.5 break-words font-body text-base leading-snug text-muted" {...partAll(parts, `${side}.bullets.${i}.detail`, marks, "text-base")} {...richMark(marks)}>
                      <RichText text={b.detail} />
                    </p>
                  )}
                </div>
              </motion.li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/**
 * TwoColumnSlide: a heading over two balanced columns, each a small heading
 * plus text and/or bullets. Made for comparisons ("today / tomorrow") and
 * pairings ("problem / approach"). Text props take the inline markup; `parts`
 * moves, sizes and styles a part by hand: a column as a whole (`left`, `right`)
 * or one of its bullets (`left.bullets.0` is the left column's first bullet).
 *
 * @name Two columns
 * @summary Two sides next to each other: before and after, problem and approach.
 */
export function TwoColumnSlide({
  kicker,
  title,
  left,
  right,
  parts,
  layer,
}: {
  /** @part kicker @role kicker */
  kicker?: string;
  /** @part title @role title @placeholder "Title" */
  title: string;
  /** @part left @placeholder {"heading": "One side", "bullets": ["A point", "Another point"]} */
  left: Column;
  /** @part right @placeholder {"heading": "The other side", "bullets": ["A point", "Another point"]} */
  right: Column;
  parts?: Parts<TwoColumnSlidePart>;
  /** Text boxes, pictures and shapes placed freely on the slide, in front of its content or behind it (see `Layer`). */
  layer?: LayerItem[];
}) {
  const m = editMarks();
  // The type of its texts, for a text box taken out of the layout to be placed freely.
  const looks: LayerLooks = { kicker: KICKER_LOOK, title: headingLook(headingSize(plainText(title), "medium")) };
  return withLayer(layer, (
    <div className="flex h-full w-full flex-col justify-center">
      {kicker && (
        <Kicker {...partAll(parts, "kicker", m, KICKER_SIZE)} text={richMark(m)}>
          <RichText text={kicker} />
        </Kicker>
      )}
      <SlideHeading sizeClass={headingSize(plainText(title), "medium")} {...partAll(parts, "title", m, headingSize(plainText(title), "medium"))} {...richMark(m)}>
        <RichText text={title} />
      </SlideHeading>
      <div className="mt-12 grid grid-cols-2 gap-12">
        {[left, right].map((col, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: layoutEase, delay: 0.25 + i * 0.12 }}
            className="border-t border-border pt-6"
            {...partPlace(parts, i === 0 ? "left" : "right", m)}
          >
            {col.heading && (
              <h3 className="mb-4 font-mono text-sm uppercase tracking-[0.25em] text-accent" {...richMark(m)}>
                <RichText text={col.heading} />
              </h3>
            )}
            <ColumnBody column={col} side={i === 0 ? "left" : "right"} parts={parts} delay={0.4 + i * 0.12} marks={m} />
          </motion.div>
        ))}
      </div>
    </div>
  ), looks, parts);
}
