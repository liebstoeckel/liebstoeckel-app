import type { CSSProperties } from "react";

/** A picture a layout shows: the value an import of the file gives, what it shows,
 *  and how it fills its place (`focus` is the point a crop keeps, as CSS
 *  `object-position`: `"50% 30%"`; `zoom` enlarges the picture in its frame around
 *  that point). */
export interface SlideImage {
  src: string;
  /** What the picture shows, read out by screen readers. `""` marks it decorative. */
  alt: string;
  /** `"cover"` (default) fills the place and crops around `focus`; `"contain"` shows all of it. */
  fit?: "cover" | "contain";
  focus?: string;
  /** How far the picture is enlarged in its frame, from 1 (it just fills the frame) to 4,
   *  around `focus`. Only with `fit: "cover"`. */
  zoom?: number;
}

/** Whether a layout was given a picture it can show. */
export const hasImage = (image: SlideImage | undefined): image is SlideImage => !!image && typeof image.src === "string" && image.src.length > 0;

/** The most a picture is enlarged in its frame. */
export const MAX_ZOOM = 4;

/** A zoom as a picture is drawn with it: a number from 1 to 4 (clamped, two decimals);
 *  1 for anything else. */
export function zoomOf(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 1;
  return Math.round(Math.min(MAX_ZOOM, Math.max(1, v)) * 100) / 100;
}

const FOCUS_WORDS: Record<string, number> = { left: 0, top: 0, center: 50, right: 100, bottom: 100 };

/** The point a `focus` value names, in percent of the frame (keywords and percents, as
 *  CSS `object-position` reads them); the middle for anything else. */
export function focusPercent(focus: string | undefined): { x: number; y: number } {
  const parts = typeof focus === "string" ? focus.trim().toLowerCase().split(/\s+/) : [];
  const read = (s: string | undefined) => (s === undefined ? 50 : Object.hasOwn(FOCUS_WORDS, s) ? FOCUS_WORDS[s]! : /^-?\d+(\.\d+)?%$/.test(s) ? Math.min(100, Math.max(0, Number(s.slice(0, -1)))) : 50);
  if (parts.length === 1 && (parts[0] === "top" || parts[0] === "bottom")) return { x: 50, y: read(parts[0]) };
  if (parts.length === 2 && (parts[0] === "top" || parts[0] === "bottom" || parts[1] === "left" || parts[1] === "right")) return { x: read(parts[1]), y: read(parts[0]) };
  return { x: read(parts[0]), y: read(parts[1]) };
}

const pc = (n: number) => `${Math.round(n * 1000) / 1000}%`;

/**
 * How a picture fills its frame, as the styles of its one `<img>`: `object-fit` and
 * `object-position`, and for a zoom above 1 the picture scaled around its focus point
 * and clipped back to its frame. Scaling about the focus keeps the rule `object-position`
 * follows (the focus point of the picture sits at the same point of the frame), so a
 * zoom only enlarges what the frame shows around that point. The element keeps its box
 * (a transform does not move what is around it), and `radius` (px) keeps the frame's
 * visible corners round once the element is scaled.
 */
export function pictureFill(fit: "cover" | "contain", focus: string, zoom: unknown, radius?: number): CSSProperties {
  const style: CSSProperties = { objectFit: fit, objectPosition: focus };
  const z = fit === "cover" ? zoomOf(zoom) : 1;
  if (z <= 1) return style;
  const f = focusPercent(focus);
  const k = 1 - 1 / z;
  // The part of the scaled element that lands on its own box, in its own coordinates.
  const round = radius ? ` round ${Math.round((radius / z) * 100) / 100}px` : "";
  style.objectPosition = `${pc(f.x)} ${pc(f.y)}`;
  style.transform = `scale(${z})`;
  style.transformOrigin = `${pc(f.x)} ${pc(f.y)}`;
  style.clipPath = `inset(${pc(f.y * k)} ${pc((100 - f.x) * k)} ${pc((100 - f.y) * k)} ${pc(f.x * k)}${round})`;
  return style;
}

const FOCUS = /^[\w\s.%-]{1,40}$/;

/** The picture filling its box, cropped around its focus and enlarged by its zoom. */
export function PlacedImage({ image, className, style, place, radius }: { image: SlideImage; className?: string; style?: CSSProperties; place?: Record<string, unknown>; /** The frame's corner radius in px, where `className` rounds it. */ radius?: number }) {
  const fit = image.fit === "contain" ? "contain" : "cover";
  const focus = typeof image.focus === "string" && FOCUS.test(image.focus) ? image.focus : "50% 50%";
  return (
    <img
      {...place}
      src={image.src}
      alt={typeof image.alt === "string" ? image.alt : ""}
      className={className}
      style={{ display: "block", width: "100%", height: "100%", ...pictureFill(fit, focus, image.zoom, radius), ...style, ...((place?.style as CSSProperties | undefined) ?? {}) }}
    />
  );
}
