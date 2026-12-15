// Promotion: what `image add` does to a camera photo, and what it refuses.
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { onlyPicture, promoteImage } from "./image.ts";

const enc = (s: string) => new TextEncoder().encode(s);

describe("promoteImage", () => {
  test("a camera JPEG with EXIF, GPS and orientation 6 becomes an upright WebP without metadata, within the caps", async () => {
    const upload = await cameraJpeg(4032, 3024, 3, 6);
    expect(metadataLeft(upload)).toEqual(["EXIF", "GPS", "camera model"]);
    const p = await promoteImage(upload);
    if (!p.ok) throw new Error(p.error);
    expect(metadataLeft(p.bytes)).toEqual([]);
    // Upright: the orientation tag turned the 4032x3024 landscape buffer into a portrait picture.
    expect([p.width, p.height]).toEqual([1920, 2560]);
    expect(p.type).toBe("image/webp");
    expect(p.ext).toBe(".webp");
    expect(String.fromCharCode(...p.bytes.subarray(8, 12))).toBe("WEBP");
    expect(p.bytes.length).toBeLessThanOrEqual(1_500_000);
    expect(p.from).toEqual({ type: "jpeg", bytes: upload.length, width: 3024, height: 4032 });
    expect(p.hash).toMatch(/^[A-Za-z0-9_-]{22}$/);
  }, 30_000);

  test("a small picture keeps its size; the byte cap lowers the quality, then the edge", async () => {
    const small = await promoteImage(await cameraJpeg(800, 600, 4));
    expect(small.ok && [small.width, small.height]).toEqual([800, 600]);
    const capped = await promoteImage(await cameraJpeg(1600, 1200, 5), { maxBytes: 60_000 });
    if (!capped.ok) throw new Error(capped.error);
    expect(capped.bytes.length).toBeLessThanOrEqual(60_000);
  }, 30_000);

  test("a PNG with transparency stays a PNG; one without becomes a WebP", async () => {
    const clear = await promoteImage(rgbPng(300, 200, true));
    expect(clear.ok && clear.type).toBe("image/png");
    const opaque = await promoteImage(rgbPng(300, 200));
    expect(opaque.ok && opaque.type).toBe("image/webp");
  });

  test("the type comes from the bytes: SVG, HEIC, a renamed PDF and text are refused in plain words", async () => {
    const svg = await promoteImage(enc("<?xml version='1.0'?>\n<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"));
    expect(svg).toMatchObject({ ok: false, code: "svg" });
    expect(!svg.ok && svg.error).toContain("import it");
    const heic = new Uint8Array(32);
    heic.set(enc("ftypheic"), 4);
    expect(await promoteImage(heic)).toMatchObject({ ok: false, code: "heic" });
    expect(await promoteImage(enc("%PDF-1.7 a document, renamed to photo.jpg"))).toMatchObject({ ok: false, code: "not_an_image" });
    expect(await promoteImage(enc("just text"))).toMatchObject({ ok: false, code: "not_an_image" });
    // A BMP is refused by its bytes before any decoder sees it, so no system's BMP decoder decides.
    expect(await promoteImage(photoBmp(64, 48))).toMatchObject({ ok: false, code: "not_an_image" });
  });

  test("a header claiming too many pixels is refused before decoding", async () => {
    expect(await promoteImage(await cameraJpeg(1200, 1000, 7), { maxPixels: 1_000_000 })).toMatchObject({ ok: false, code: "too_many_pixels" });
  });

  test("a damaged JPEG is unreadable, not a crash", async () => {
    const jpeg = await cameraJpeg(400, 300, 8);
    expect(await promoteImage(jpeg.subarray(0, 300))).toMatchObject({ ok: false });
  });
});

describe("promoteImage with keep (a file pushed from a deck folder)", () => {
  test("a clean JPEG, PNG and WebP within the caps are kept byte for byte", async () => {
    const jpeg = await new Bun.Image(photoBmp(640, 480, 2)).jpeg({ quality: 80 }).bytes();
    const png = rgbPng(300, 200);
    const webp = await new Bun.Image(photoBmp(640, 480, 3)).webp({ quality: 80 }).bytes();
    for (const [bytes, type, ext] of [[jpeg, "image/jpeg", ".jpg"], [png, "image/png", ".png"], [webp, "image/webp", ".webp"]] as const) {
      const p = await promoteImage(bytes, { keep: true });
      if (!p.ok) throw new Error(p.error);
      expect(p.kept).toBe(true);
      expect([p.type, p.ext]).toEqual([type, ext]);
      expect(Buffer.from(p.bytes).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  test("a camera JPEG with EXIF and GPS is encoded again as an upright JPEG without metadata", async () => {
    const upload = await cameraJpeg(3000, 2000, 4, 6);
    const p = await promoteImage(upload, { keep: true });
    if (!p.ok) throw new Error(p.error);
    expect(p.kept).toBeUndefined();
    expect([p.type, p.ext]).toEqual(["image/jpeg", ".jpg"]);
    expect([p.width, p.height]).toEqual([1707, 2560]);
    expect(metadataLeft(p.bytes)).toEqual([]);
    expect(onlyPicture(p.bytes, "jpeg")).toBe(true);
    expect(p.bytes.length).toBeLessThanOrEqual(1_500_000);
  }, 30_000);

  test("a text chunk, an unknown chunk or bytes after the end make a PNG encode again, as a PNG", async () => {
    const png = rgbPng(120, 80);
    const iend = png.length - 12;
    const withChunk = (type: string, data: string) => {
      const body = new TextEncoder().encode(type + data);
      const c = new Uint8Array(12 + data.length);
      new DataView(c.buffer).setUint32(0, data.length);
      c.set(body, 4);
      new DataView(c.buffer).setUint32(8 + data.length, Bun.hash.crc32(body));
      return new Uint8Array([...png.subarray(0, iend), ...c, ...png.subarray(iend)]);
    };
    for (const bytes of [withChunk("tEXt", "Author\0someone"), withChunk("prVt", "private"), new Uint8Array([...png, 1, 2, 3])]) {
      expect(onlyPicture(bytes, "png")).toBe(false);
      const p = await promoteImage(bytes, { keep: true });
      if (!p.ok) throw new Error(p.error);
      expect([p.type, p.kept]).toEqual(["image/png", undefined]);
      expect(onlyPicture(p.bytes, "png")).toBe(true);
    }
  });

  test("a large clean picture is made smaller in its own format", async () => {
    const big = await new Bun.Image(photoBmp(3200, 1800, 6)).webp({ quality: 80 }).bytes();
    const p = await promoteImage(big, { keep: true });
    if (!p.ok) throw new Error(p.error);
    expect([p.type, p.width, p.height, p.kept]).toEqual(["image/webp", 2560, 1440, undefined]);
  }, 30_000);

  test("a GIF is refused with the command that turns it into a WebP or PNG", async () => {
    const gif = new Uint8Array(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    const p = await promoteImage(gif, { keep: true });
    expect(p).toMatchObject({ ok: false, code: "gif" });
    expect(!p.ok && p.error).toContain("liebstoeckel image add");
  });
});

/** An opaque RGB PNG (colour type 2), a smooth gradient. */
function rgbPng(width: number, height: number, alpha = false): Uint8Array {
  // With alpha: RGBA (colour type 6), opaque inside a centred circle and clear outside it.
  // Written by hand rather than decoded from another format, so it reads the same on every system.
  const bpp = alpha ? 4 : 3;
  const raw = new Uint8Array((width * bpp + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * bpp + 1);
    for (let x = 0; x < width; x++) {
      const px = [(x * 255) / width, (y * 255) / height, 128];
      if (alpha) px.push(Math.hypot(x - width / 2, y - height / 2) < Math.min(width, height) * 0.45 ? 255 : 0);
      raw.set(px, row + 1 + x * bpp);
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...new TextEncoder().encode(type), ...data]);
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(body, 4);
    dv.setUint32(8 + data.length, Bun.hash.crc32(body));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  return new Uint8Array(parts.flatMap((p) => [...p]));
}

// ---- EXIF: put a GPS position into a JPEG, and find metadata segments again ----------

/** A JPEG's APPn/COM segments by marker (0xE1 is EXIF or XMP), until the image data. */
function jpegSegments(b: Uint8Array): { marker: number; kind: string; length: number }[] {
  const out: { marker: number; kind: string; length: number }[] = [];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    if (marker === 0xda) break; // start of scan
    const length = (b[i + 2]! << 8) | b[i + 3]!;
    const id = String.fromCharCode(...b.subarray(i + 4, i + 4 + 28)).split("\0")[0] ?? "";
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) out.push({ marker, kind: marker === 0xfe ? "COM" : `APP${marker - 0xe0}:${id}`, length });
    i += 2 + length;
  }
  return out;
}

/** Bytes that a metadata scan should never find in a promoted image. */
function metadataLeft(b: Uint8Array): string[] {
  const found: string[] = [];
  const text = Buffer.from(b).toString("latin1");
  if (text.includes("Exif\0\0")) found.push("EXIF");
  if (text.includes("http://ns.adobe.com/xap/1.0/")) found.push("XMP");
  if (text.includes("GPSLatitude") || text.includes("spike-gps-marker")) found.push("GPS");
  if (text.includes("Bakery camera")) found.push("camera model");
  return found;
}

/** An EXIF APP1 segment with Make/Model and a GPS IFD (big-endian TIFF). */
function exifSegment(orientation = 0): Uint8Array {
  const parts: number[] = [];
  const u16 = (v: number) => parts.push((v >> 8) & 0xff, v & 0xff);
  const u32 = (v: number) => parts.push((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  // TIFF header
  parts.push(0x4d, 0x4d);
  u16(42);
  u32(8);
  const model = "Bakery camera\0";
  const ifd0Count = orientation ? 3 : 2;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const modelAt = 8 + ifd0Size;
  const gpsAt = modelAt + model.length;
  // IFD0: Model (0x0110, ASCII), GPS IFD pointer (0x8825, LONG)
  u16(ifd0Count);
  u16(0x0110), u16(2), u32(model.length), u32(modelAt);
  if (orientation) u16(0x0112), u16(3), u32(1), u16(orientation), u16(0);
  u16(0x8825), u16(4), u32(1), u32(gpsAt);
  u32(0);
  for (const c of model) parts.push(c.charCodeAt(0));
  // GPS IFD: LatitudeRef 'N', Latitude 52/1 31/1 0/1, plus a marker string we can grep for
  const gpsCount = 3;
  const gpsSize = 2 + gpsCount * 12 + 4;
  const latAt = gpsAt + gpsSize;
  const markerAt = latAt + 24;
  const marker = "spike-gps-marker\0";
  u16(gpsCount);
  u16(0x0001), u16(2), u32(2), parts.push(0x4e, 0, 0, 0);
  u16(0x0002), u16(5), u32(3), u32(latAt);
  u16(0x001b), u16(7), u32(marker.length), u32(markerAt);
  u32(0);
  for (const [n, d] of [[52, 1], [31, 1], [0, 1]] as const) u32(n), u32(d);
  for (const c of marker) parts.push(c.charCodeAt(0));
  const payload = new Uint8Array([..."Exif\0\0"].map((c) => c.charCodeAt(0)).concat(parts));
  const seg = new Uint8Array(4 + payload.length);
  seg.set([0xff, 0xe1, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff]);
  seg.set(payload, 4);
  return seg;
}

/** The JPEG with an EXIF segment (camera model, GPS) right after SOI. */
function withExif(jpeg: Uint8Array, orientation = 0): Uint8Array {
  const seg = exifSegment(orientation);
  const out = new Uint8Array(jpeg.length + seg.length);
  out.set(jpeg.subarray(0, 2));
  out.set(seg, 2);
  out.set(jpeg.subarray(2), 2 + seg.length);
  return out;
}

// ---- test pictures --------------------------------------------------------------

/** A photo-like picture (smooth light, texture, grain) as an uncompressed BMP, so
 *  it compresses like a photo and not like a flat test card. Deterministic. */
function photoBmp(width: number, height: number, seed = 1): Uint8Array {
  const bpp = 3;
  const row = Math.ceil((width * bpp) / 4) * 4;
  const header = 54;
  const size = header + row * height;
  const b = new Uint8Array(size);
  const dv = new DataView(b.buffer);
  b[0] = 0x42, b[1] = 0x4d;
  dv.setUint32(2, size, true);
  dv.setUint32(10, header, true);
  dv.setUint32(14, header - 14, true);
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, bpp * 8, true);
  dv.setUint32(30, 0, true);
  dv.setUint32(34, row * height, true);
  let s = seed * 2654435761;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 0xffffffff);
  // A few soft blobs of colour over a gradient, plus texture and grain.
  const blobs = Array.from({ length: 7 }, () => ({ x: rnd() * width, y: rnd() * height, r: (0.15 + rnd() * 0.35) * width, c: [rnd() * 255, rnd() * 200, rnd() * 160] }));
  for (let y = 0; y < height; y++) {
    const off = header + (height - 1 - y) * row;
    for (let x = 0; x < width; x++) {
      let r = 40 + (x / width) * 120, g = 30 + (y / height) * 90, bl = 60;
      for (const k of blobs) {
        const d = Math.hypot(x - k.x, y - k.y) / k.r;
        if (d < 1) {
          const w = (1 - d) * (1 - d);
          r += k.c[0]! * w * 0.6, g += k.c[1]! * w * 0.6, bl += k.c[2]! * w * 0.6;
        }
      }
      const tex = Math.sin(x * 0.07 + Math.sin(y * 0.031) * 4) * 12 + Math.sin(y * 0.11 + x * 0.013) * 9;
      const grain = (rnd() - 0.5) * 26;
      const v = (n: number) => Math.max(0, Math.min(255, n + tex + grain)) | 0;
      const p = off + x * bpp;
      b[p] = v(bl), b[p + 1] = v(g), b[p + 2] = v(r);
    }
  }
  return b;
}

/** A camera-like JPEG: 4032 x 3024 by default, quality 92, with EXIF and GPS (and an
 *  EXIF orientation when given: 6 is a phone held upright). */
async function cameraJpeg(width = 4032, height = 3024, seed = 1, orientation = 0): Promise<Uint8Array> {
  const jpeg = await new Bun.Image(photoBmp(width, height, seed)).jpeg({ quality: 92 }).bytes();
  return withExif(jpeg, orientation);
}
