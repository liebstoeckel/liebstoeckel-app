import type { CSSProperties } from "react";
import { pictureFill } from "./layouts/image-place";

export interface ImageProps {
  /** The URL an import of the file gives: `import photo from "../assets/photo.webp"`. */
  src: string;
  /** What the picture shows, read out by screen readers and shown when it cannot load. `""` marks a decorative picture. */
  alt: string;
  /** Width on the slide, in canvas pixels (the slide is 1280x720). */
  width?: number;
  /** Height on the slide, in canvas pixels. */
  height?: number;
  /** `"cover"` (default) fills the frame and crops the picture around `focus`; `"contain"` shows all of it. */
  fit?: "cover" | "contain";
  /** The point the crop keeps, as CSS `object-position`: `"50% 30%"`, `"left top"`. Default `"50% 50%"`. */
  focus?: string;
  /** How far the picture is enlarged in its frame, around `focus`: from 1 (default, it
   *  just fills the frame) to 4. A crop by hand writes it with `focus`. Only with
   *  `fit="cover"`; a value outside 1 to 4 is drawn as the nearest end. */
  zoom?: number;
  /** Round the corners. */
  rounded?: boolean;
  /** Data attributes (an editor's stamps) go to the `<img>`. */
  [data: `data-${string}`]: string | undefined;
}

/**
 * A picture in a frame of a given size: `<Image src={photo} alt="Loaves on the
 * counter" width={640} height={420} focus="50% 30%" />`. One `<img>` that states its
 * width and height, so the dashboard's resize rewrites those numbers and a sized
 * `Box` around it gives it the Box's size instead. A plain `<img>` keeps working; this
 * adds the crop: with `fit="cover"` the picture fills the frame and the part outside
 * it is cut off around `focus`, and `zoom` enlarges it there (`zoom={2}` shows half of
 * what fills the frame). In MDX it needs no import (the picture still does).
 */
export function Image({ src, alt, width, height, fit = "cover", focus = "50% 50%", zoom, rounded, ...rest }: ImageProps) {
  // The size is stated twice: as attributes (what the dashboard's resize finds and
  // rewrites) and in the style, which beats the base stylesheet's `height: auto` for
  // images, so the frame keeps its shape and `cover` crops. A sized Box's rule
  // (fill the box) overrides both; fit, focus and zoom stay this element's own.
  const style: CSSProperties = { display: "block", maxWidth: "100%", width, height, ...pictureFill(fit === "contain" ? "contain" : "cover", focus, zoom, rounded ? 16 : undefined) };
  if (rounded) style.borderRadius = 16;
  const data: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(rest)) if (k.startsWith("data-") && (typeof v === "string" || v === undefined)) data[k] = v;
  return <img {...data} src={src} alt={alt} width={width} height={height} style={style} />;
}
