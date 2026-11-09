import type { CSSProperties, ReactNode } from "react";

// Images inside a sized box fill it, keeping their proportions, so a resize by
// hand changes how large an image shows without stretching it. The size wins over
// an image's own (an `Image` states its frame inline); how it fits stays the
// image's, so an `Image` with `fit="cover"` crops to the box. One rule for every
// Box on the page: React hoists the style into the head once and drops repeats.
const SIZED_CSS =
  "[data-box][data-box-sized]>p:only-child{margin:0;height:100%}" +
  "[data-box][data-box-sized] img{display:block;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;object-fit:contain}";

/**
 * A part of a slide moved or resized by hand, in canvas pixels (the slide is
 * 1280x720). `x` and `y` shift it from the place the slide's layout gives it,
 * so nothing around it moves; `w` and `h` set its width and height. This is
 * what the dashboard's drag and resize write around a heading, a paragraph, a
 * list or an image: `<Box x={40} y={-12}>`. In MDX it needs no import. Other
 * props (`data-*`) go to the rendered element.
 */
export function Box({ x = 0, y = 0, w, h, children, ...rest }: { x?: number; y?: number; w?: number; h?: number; children?: ReactNode; [data: `data-${string}`]: string | undefined }) {
  const style: CSSProperties = {};
  if (x || y) style.translate = `${x}px ${y}px`;
  if (w !== undefined) style.width = w;
  if (h !== undefined) style.height = h;
  const sized = w !== undefined || h !== undefined;
  // Only data attributes reach the element: a Box takes no other props.
  const data: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(rest)) if (k.startsWith("data-") && (typeof v === "string" || v === undefined)) data[k] = v;
  return (
    <div {...data} data-box="" data-box-sized={sized ? "" : undefined} style={style}>
      {sized && (
        <style href="liebstoeckel-box" precedence="default">
          {SIZED_CSS}
        </style>
      )}
      {children}
    </div>
  );
}
