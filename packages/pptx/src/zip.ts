// Zip, the container of a .pptx: a writer for our own files, and a reader that treats every
// file as hostile. The reader trusts no size a header states: it checks the entry count and
// names before it reads anything, inflates each part with a hard cap on its output (the
// part's own limit, and what is left of the total), and refuses a part that inflates far
// beyond its compressed size. Encrypted entries, other compression methods, Zip64 and
// names that could leave a folder are refused. Written from the .ZIP application note
// (APPNOTE.TXT, PKWARE), the format every Office Open XML package uses.

import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipLimits {
  /** Entries in the file. */
  entries: number;
  /** Uncompressed bytes of one part. */
  part: number;
  /** Uncompressed bytes of all parts read. */
  total: number;
  /** How many times larger than compressed a part may inflate (above 1 MiB). */
  ratio: number;
}

export const ZIP_LIMITS: ZipLimits = { entries: 10_000, part: 256 * 2 ** 20, total: 1024 * 2 ** 20, ratio: 200 };

export class ZipError extends Error {}

// ---- writing ----

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  /** Store without compression (pictures, nested packages). */
  store?: boolean;
}

const enc = new TextEncoder();
// A fixed time (1 Jan 2026, 00:00) so the same deck writes the same bytes.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A zip of the entries, in their order. */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const names = new Set<string>();
  for (const e of entries) {
    if (names.has(e.name)) throw new ZipError(`two entries are named ${e.name}`);
    names.add(e.name);
    const name = enc.encode(e.name);
    const crc = Bun.hash.crc32(e.data) >>> 0;
    const body = e.store ? e.data : new Uint8Array(deflateRawSync(e.data, { level: 6 }));
    const method = e.store ? 0 : 8;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // names in UTF-8
    lv.setUint16(8, method, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    chunks.push(local, body);
    central.push(cd);
    offset += local.length + body.length;
    if (offset > 0xffffffff) throw new ZipError("the file is too large for a zip without Zip64");
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const c of [...chunks, ...central, end]) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ---- reading ----

interface Central {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressed: number;
  size: number;
  local: number;
}

/** A zip opened for reading: its names, and each part inflated on demand within the limits. */
export interface ZipReader {
  names: readonly string[];
  has(name: string): boolean;
  /** A part's bytes; throws ZipError past a limit. */
  read(name: string): Uint8Array;
  /** Uncompressed bytes read so far. */
  readonly total: number;
}

const dec = new TextDecoder("utf-8", { fatal: true });

/** A part name a reader may use: forward slashes, no empty, `.` or `..` segment, not absolute,
 *  no backslash or control character. */
export function safePartName(name: string): boolean {
  if (!name || name.length > 1024 || name.startsWith("/") || /[\\\0-\x1f]/.test(name) || /^[A-Za-z]:/.test(name)) return false;
  return name.split("/").every((s, i, all) => (s !== "" || i === all.length - 1) && s !== "." && s !== "..");
}

/** Open a zip; throws ZipError when the file is not one the reader will read. */
export function openZip(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS): ZipReader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a zip file (no end of central directory)");
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0 || view.getUint16(eocd + 8, true) !== count) throw new ZipError("a zip split over several files");
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError("a Zip64 file (refused)");
  if (count > limits.entries) throw new ZipError(`too many entries (${count}, at most ${limits.entries})`);
  if (cdOffset + cdSize > eocd) throw new ZipError("a central directory outside the file");
  const entries = new Map<string, Central>();
  const lower = new Set<string>();
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (p + 46 > eocd || view.getUint32(p, true) !== 0x02014b50) throw new ZipError("a broken central directory");
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    if (p + 46 + nameLen > eocd) throw new ZipError("a broken central directory");
    let name: string;
    try {
      name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    } catch {
      throw new ZipError("an entry name that is not UTF-8");
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") && size === 0) continue; // a folder entry
    if (!safePartName(name)) throw new ZipError(`an entry name that could leave its folder: ${JSON.stringify(name.slice(0, 80))}`);
    if (flags & 0x1) throw new ZipError(`an encrypted entry: ${name}`);
    if (method !== 0 && method !== 8) throw new ZipError(`an entry compressed with method ${method}: ${name}`);
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new ZipError("a Zip64 entry (refused)");
    // Part names in a package compare without regard to case.
    const key = name.toLowerCase();
    if (lower.has(key)) throw new ZipError(`two entries named ${name}`);
    lower.add(key);
    entries.set(name, { name, method, flags, crc, compressed, size, local });
  }
  let total = 0;
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    get total() {
      return total;
    },
    read(name) {
      const e = entries.get(name);
      if (!e) throw new ZipError(`no entry ${name}`);
      if (e.local + 30 > bytes.length || view.getUint32(e.local, true) !== 0x04034b50) throw new ZipError(`a broken local header: ${name}`);
      const start = e.local + 30 + view.getUint16(e.local + 26, true) + view.getUint16(e.local + 28, true);
      if (start + e.compressed > bytes.length) throw new ZipError(`an entry past the end of the file: ${name}`);
      const body = bytes.subarray(start, start + e.compressed);
      const cap = Math.min(limits.part, limits.total - total);
      if (cap <= 0) throw new ZipError(`the parts read add up to more than ${limits.total} bytes`);
      let out: Uint8Array;
      if (e.method === 0) {
        if (body.length > cap) throw new ZipError(`a part larger than the limit: ${name}`);
        out = body;
      } else {
        try {
          out = new Uint8Array(inflateRawSync(body, { maxOutputLength: cap }));
        } catch (err) {
          if (err instanceof RangeError || /larger than|maxOutputLength|buffer/i.test(String((err as Error).message))) throw new ZipError(`a part inflates past the limit: ${name}`);
          throw new ZipError(`a part that does not inflate: ${name}`);
        }
      }
      if (out.length > 1 << 20 && out.length > Math.max(1, e.compressed) * limits.ratio) throw new ZipError(`a part inflates more than ${limits.ratio} times its size: ${name}`);
      if (out.length !== e.size) throw new ZipError(`a part whose size differs from its header: ${name}`);
      if ((Bun.hash.crc32(out) >>> 0) !== e.crc) throw new ZipError(`a part whose checksum does not match: ${name}`);
      total += out.length;
      return out;
    },
  };
}
