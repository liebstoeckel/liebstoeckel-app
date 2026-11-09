import type { CSSProperties } from "react";

/** A picture a layout shows: the value an import of the file gives, what it shows,
 *  and how it fills its place (`focus` is the point a crop keeps, as CSS
 *  `object-position`: `"50% 30%"`). */
export interface SlideImage {
  src: string;
  /** What the picture shows, read out by screen readers. `""` marks it decorative. */
  alt: string;
  /** `"cover"` (default) fills the place and crops around `focus`; `"contain"` shows all of it. */
  fit?: "cover" | "contain";
  focus?: string;
}

/** Whether a layout was given a picture it can show. */
export const hasImage = (image: SlideImage | undefined): image is SlideImage => !!image && typeof image.src === "string" && image.src.length > 0;

/** The picture filling its box, cropped around its focus. */
export function PlacedImage({ image, className, style, place }: { image: SlideImage; className?: string; style?: CSSProperties; place?: Record<string, unknown> }) {
  const fit = image.fit === "contain" ? "contain" : "cover";
  const focus = typeof image.focus === "string" && /^[\w\s.%-]{1,40}$/.test(image.focus) ? image.focus : "50% 50%";
  return (
    <img
      {...place}
      src={image.src}
      alt={typeof image.alt === "string" ? image.alt : ""}
      className={className}
      style={{ display: "block", width: "100%", height: "100%", objectFit: fit, objectPosition: focus, ...style, ...((place?.style as CSSProperties | undefined) ?? {}) }}
    />
  );
}
