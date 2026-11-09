// Promoting a picture into a deck: what `liebstoeckel image add` does to a file before
// it goes into `assets/`. A camera photo is often 4 to 8 MB, carries where and when it
// was taken and with which camera, and may be stored on its side with an orientation
// tag; the built deck carries every image inside one file, so each byte counts and
// nothing personal should travel with it.
//
// - The type comes from the bytes, never from the name: JPEG, PNG, WebP and GIF (its
//   first frame). SVG, HEIC, AVIF and anything else are refused in plain words.
// - The pixel count is read from the header and checked before a pixel is decoded.
// - The EXIF orientation is applied, the long edge capped, and the picture encoded
//   again: photos as WebP, pictures with transparency as PNG. Encoding again drops
//   EXIF (location, time, camera), XMP and comments; the colour profile stays.
// - The result fits a byte cap: the quality steps down first, then the edge.
//
// Bun only (`Bun.Image`, no native module).

import { createHash } from "node:crypto";

/** The caps a promoted image keeps to. */
export interface PromoteOptions {
  /** Longest edge after resizing, in pixels. Default 2560. */
  maxEdge?: number;
  /** Refuse a picture with more pixels than this, read from its header. Default 50 million. */
  maxPixels?: number;
  /** Largest encoded result, in bytes. Default 1.5 MB. */
  maxBytes?: number;
  /** WebP quality for photos, 1 to 100. Default 80. */
  quality?: number;
}

/** A picture ready to be a deck file. */
export interface PromotedImage {
  ok: true;
  bytes: Uint8Array;
  type: "image/webp" | "image/png";
  ext: ".webp" | ".png";
  width: number;
  height: number;
  /** The content hash of `bytes`: sha256, base64url, 22 characters. */
  hash: string;
  /** What came in. */
  from: { type: "jpeg" | "png" | "webp" | "gif"; bytes: number; width: number; height: number };
}

/** Why a file cannot become a deck image. */
export interface RefusedImage {
  ok: false;
  /** `svg`, `heic`, `unsupported` (another image format), `not_an_image`, `too_many_pixels`, `unreadable` or `too_large`. */
  code: "svg" | "heic" | "unsupported" | "not_an_image" | "too_many_pixels" | "unreadable" | "too_large";
  /** One plain sentence, with what to do instead. */
  error: string;
}

const DEFAULTS: Required<PromoteOptions> = { maxEdge: 2560, maxPixels: 50_000_000, maxBytes: 1_500_000, quality: 80 };

type Sniffed = "jpeg" | "png" | "webp" | "gif" | "heic" | "avif" | "svg";

/** The type the bytes say they are, or null. */
function sniff(b: Uint8Array): Sniffed | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "gif";
  if (ascii(4, "ftyp")) {
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "avif";
    if (["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return "heic";
  }
  const head = new TextDecoder().decode(b.subarray(0, 2048)).replace(/^﻿/, "").trimStart().toLowerCase();
  if (head.startsWith("<svg") || ((head.startsWith("<?xml") || head.startsWith("<!--") || head.startsWith("<!doctype svg")) && head.includes("<svg"))) return "svg";
  return null;
}

/** Whether a PNG has an alpha channel or a transparency chunk. */
function pngHasAlpha(b: Uint8Array): boolean {
  const colourType = b[25];
  if (colourType === 4 || colourType === 6) return true;
  // A tRNS chunk before the image data: transparency on a palette, grey or RGB image.
  for (let off = 8; off + 8 <= b.length; ) {
    const len = ((b[off]! << 24) | (b[off + 1]! << 16) | (b[off + 2]! << 8) | b[off + 3]!) >>> 0;
    const type = String.fromCharCode(b[off + 4]!, b[off + 5]!, b[off + 6]!, b[off + 7]!);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    off += 12 + len;
  }
  return false;
}

/** Whether a WebP declares alpha (VP8L or an ALPH chunk, or the VP8X alpha flag). */
function webpHasAlpha(b: Uint8Array): boolean {
  const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
  if (chunk === "VP8L") return ((b[24]! >> 4) & 1) === 1;
  if (chunk === "VP8X") return (b[20]! & 0x10) !== 0;
  return false;
}

const refuse = (code: RefusedImage["code"], error: string): RefusedImage => ({ ok: false, code, error });

/** The content hash a deck image is known by: sha256, base64url, the first 22 characters. */
export const imageHash = (b: Uint8Array) => createHash("sha256").update(b).digest("base64url").slice(0, 22);

/** Turn a file's bytes into a deck image within the caps, or say why it cannot be one. */
export async function promoteImage(input: Uint8Array, options: PromoteOptions = {}): Promise<PromotedImage | RefusedImage> {
  const opt = { ...DEFAULTS, ...options };
  const kind = sniff(input);
  if (kind === "svg") return refuse("svg", "SVG is used as it is: put the file in assets/ and import it, no conversion needed.");
  if (kind === "heic") return refuse("heic", "HEIC photos (the iPhone's format) cannot be read here. Export it as JPEG first, for example on a Mac: sips -s format jpeg photo.heic --out photo.jpg");
  if (kind === "avif") return refuse("unsupported", "AVIF cannot be read here. Use a JPEG, PNG or WebP.");
  if (!kind) return refuse("not_an_image", "This is not an image a deck can use. Use a JPEG, PNG, WebP or GIF.");

  // The header only: a small file that claims a huge canvas is refused before decoding.
  let meta: { width: number; height: number };
  try {
    meta = await new Bun.Image(input, { maxPixels: opt.maxPixels }).metadata();
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ERR_IMAGE_TOO_MANY_PIXELS") return refuse("too_many_pixels", `The image has more than ${Math.round(opt.maxPixels / 1e6)} megapixels. Make it smaller first.`);
    return refuse("unreadable", `The ${kind.toUpperCase()} file could not be read; it may be damaged.`);
  }

  const alpha = kind === "png" ? pngHasAlpha(input) : kind === "webp" ? webpHasAlpha(input) : false;
  const png = kind === "png" && alpha;
  let edge = opt.maxEdge;
  let quality = opt.quality;
  for (let attempt = 0; attempt < 8; attempt++) {
    let bytes: Uint8Array;
    try {
      let img = new Bun.Image(input, { maxPixels: opt.maxPixels });
      if (Math.max(meta.width, meta.height) > edge) img = img.resize(edge, edge, { fit: "inside", withoutEnlargement: true });
      bytes = await (png ? img.png({ compressionLevel: 9 }) : img.webp({ quality })).bytes();
    } catch {
      return refuse("unreadable", `The ${kind.toUpperCase()} file could not be read; it may be damaged.`);
    }
    if (bytes.length <= opt.maxBytes) {
      const out = await new Bun.Image(bytes).metadata();
      return {
        ok: true,
        bytes,
        type: png ? "image/png" : "image/webp",
        ext: png ? ".png" : ".webp",
        width: out.width,
        height: out.height,
        hash: imageHash(bytes),
        from: { type: kind, bytes: input.length, width: meta.width, height: meta.height },
      };
    }
    // A PNG has no quality to lower: shrink it. A photo: lower the quality first, then shrink.
    if (!png && quality > 60) quality -= 10;
    else edge = Math.round(edge * 0.8);
  }
  return refuse("too_large", `The image stays over ${(opt.maxBytes / 1e6).toFixed(1)} MB even when made smaller.`);
}
