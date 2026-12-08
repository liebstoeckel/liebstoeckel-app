// Pictures from a deck's own files: the bytes an import of a slide names, their size, and
// how a picture placed with `fit`, `focus` and `zoom` shows in its frame, as the crop of the
// picture (`a:srcRect`, thousandths of a percent cut from each side) or, for `contain`, the
// smaller frame it fills.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Picture, Rect } from "../model";

const MAX_PICTURE = 50 * 2 ** 20;

/** The content type of picture bytes the file format holds (PNG, JPEG, GIF), by their
 *  signature; null for anything else (SVG, WebP, AVIF are not pictures it holds). */
export function pictureType(data: Uint8Array): Picture["contentType"] | null {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return "image/gif";
  return null;
}

/** A picture's size in pixels from its header; null when it cannot be read. */
export function pictureSize(p: Picture): { w: number; h: number } | null {
  const d = p.data;
  const u16 = (i: number) => (d[i]! << 8) | d[i + 1]!;
  const u32 = (i: number) => ((d[i]! << 24) | (d[i + 1]! << 16) | (d[i + 2]! << 8) | d[i + 3]!) >>> 0;
  if (p.contentType === "image/png" && d.length >= 24) return { w: u32(16), h: u32(20) };
  if (p.contentType === "image/gif" && d.length >= 10) return { w: d[6]! | (d[7]! << 8), h: d[8]! | (d[9]! << 8) };
  if (p.contentType === "image/jpeg") {
    let i = 2;
    while (i + 9 < d.length) {
      if (d[i] !== 0xff) return null;
      const marker = d[i + 1]!;
      const len = u16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { w: u16(i + 7), h: u16(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

/** The bytes of a deck file a slide imports (a deck-relative path), as a picture; null
 *  when it is outside the deck, too large or not a picture the format holds. */
export function deckPicture(deckDir: string, rel: string): Picture | { unsupported: string } | null {
  const root = realpathSync(deckDir);
  let abs: string;
  try {
    abs = realpathSync(resolve(root, rel));
  } catch {
    return null;
  }
  if (!abs.startsWith(root + sep)) return null;
  try {
    if (statSync(abs).size > MAX_PICTURE) return null;
  } catch {
    return null;
  }
  const data = new Uint8Array(readFileSync(abs));
  const type = pictureType(data);
  if (!type) return { unsupported: (/\.([a-z0-9]{1,5})$/i.exec(rel)?.[1] ?? "picture").toLowerCase() };
  return { contentType: type, data };
}

/** A `focus` (`"50% 30%"`, `"left top"`, `"center"`) as fractions across and down. */
export function focusOf(focus: string | undefined): { x: number; y: number } {
  const words = (focus ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const at = (w: string | undefined, axis: "x" | "y"): number | null => {
    if (!w) return null;
    if (w.endsWith("%")) {
      const n = Number(w.slice(0, -1));
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : null;
    }
    if (w === "center") return 0.5;
    if (axis === "x") return w === "left" ? 0 : w === "right" ? 1 : null;
    return w === "top" ? 0 : w === "bottom" ? 1 : null;
  };
  // "top"/"bottom" alone, or first, name the vertical.
  if (words[0] === "top" || words[0] === "bottom") return { x: at(words[1], "x") ?? 0.5, y: at(words[0], "y") ?? 0.5 };
  return { x: at(words[0], "x") ?? 0.5, y: at(words[1], "y") ?? 0.5 };
}

/** How a picture shows in a frame: `cover` fills it and is cut around `focus` (enlarged by
 *  `zoom`), `contain` shows all of it in the largest frame of its proportions centred in
 *  the frame. Without a size, it fills the frame. */
export function placePicture(p: Picture, frame: Rect, fit: "cover" | "contain" = "cover", focus?: string, zoom = 1): { frame: Rect; crop?: { l: number; t: number; r: number; b: number } } {
  const size = pictureSize(p);
  if (!size || !size.w || !size.h || !frame.w || !frame.h) return { frame };
  const pa = size.w / size.h;
  const fa = frame.w / frame.h;
  if (fit === "contain") {
    if (Math.abs(pa - fa) < 1e-3) return { frame };
    const w = pa > fa ? frame.w : frame.h * pa;
    const h = pa > fa ? frame.w / pa : frame.h;
    return { frame: { x: Math.round(frame.x + (frame.w - w) / 2), y: Math.round(frame.y + (frame.h - h) / 2), w: Math.round(w), h: Math.round(h) } };
  }
  // The part of the picture shown, as fractions: the frame's proportions, divided by zoom.
  let sw = pa > fa ? fa / pa : 1;
  let sh = pa > fa ? 1 : pa / fa;
  const z = Math.min(4, Math.max(1, zoom));
  sw /= z;
  sh /= z;
  const f = focusOf(focus);
  const l = (1 - sw) * f.x;
  const t = (1 - sh) * f.y;
  const crop = { l: Math.round(l * 100000), t: Math.round(t * 100000), r: Math.round((1 - sw - l) * 100000), b: Math.round((1 - sh - t) * 100000) };
  return crop.l || crop.t || crop.r || crop.b ? { frame, crop } : { frame };
}
