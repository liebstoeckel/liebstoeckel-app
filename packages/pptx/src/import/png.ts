// Just enough PNG to cut a part out of a rendered slide: 8-bit truecolour or greyscale,
// with or without alpha, not interlaced (what a renderer writes), read and written again.

import { deflateSync, inflateSync } from "node:zlib";

export interface Raster {
  width: number;
  height: number;
  /** Bytes per pixel (1 grey, 2 grey and alpha, 3 RGB, 4 RGBA). */
  channels: number;
  data: Uint8Array;
}

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
const TYPE_OF: Record<number, number> = { 1: 0, 3: 2, 2: 4, 4: 6 };

/** A PNG's pixels; null for a PNG this reader does not take. */
export function readPng(bytes: Uint8Array): Raster | null {
  if (bytes.length < 33 || SIG.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  while (at + 8 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = body[8];
      const colour = body[9]!;
      const interlace = body[12];
      if (depth !== 8 || interlace !== 0 || !CHANNELS[colour]) return null;
      channels = CHANNELS[colour]!;
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  if (!width || !height || !channels || width * height > 64e6) return null;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[row + x - channels]! : 0;
      const b = y > 0 ? out[row - stride + x]! : 0;
      const c = x >= channels && y > 0 ? out[row - stride + x - channels]! : 0;
      let v = line[x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[row + x] = v & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
  return out;
}

export function writePng(r: Raster): Uint8Array {
  const stride = r.width * r.channels;
  const raw = new Uint8Array((stride + 1) * r.height);
  for (let y = 0; y < r.height; y++) raw.set(r.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, r.width);
  view.setUint32(4, r.height);
  head[8] = 8;
  head[9] = TYPE_OF[r.channels]!;
  const parts = [new Uint8Array(SIG), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  return Uint8Array.from(Buffer.concat(parts));
}

/** A rectangle of a raster (clamped to it); null when nothing of it is inside. */
export function cropRaster(r: Raster, x: number, y: number, w: number, h: number): Raster | null {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(r.width, Math.ceil(x + w));
  const y1 = Math.min(r.height, Math.ceil(y + h));
  if (x1 <= x0 || y1 <= y0) return null;
  const cw = x1 - x0;
  const out = new Uint8Array(cw * (y1 - y0) * r.channels);
  for (let row = y0; row < y1; row++) out.set(r.data.subarray((row * r.width + x0) * r.channels, (row * r.width + x1) * r.channels), (row - y0) * cw * r.channels);
  return { width: cw, height: y1 - y0, channels: r.channels, data: out };
}
